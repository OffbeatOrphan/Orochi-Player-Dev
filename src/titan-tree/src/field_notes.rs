//! Field Notes, the player's own log, so that weeks later one can tell why a video stopped, froze or started slowly.
//!
//! A flight recorder: the last minutes are in memory, and go to the disk only when something went wrong. Each line of
//! the file is JSON, and its first field, `note`, says which kind it is: a `showing` (a movie or an episode), the
//! `events` before that showing went wrong, or a `problem` outside one. A field that is not there was not known, and a
//! reader skips the ones it does not know. Nothing is sent anywhere, and playing never waits for the disk.

use std::collections::{HashMap, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::net::Ipv4Addr;
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rusqlite::Connection;
use serde_json::{Value, json};

use crate::mpv::Line;
use crate::private::{ensure_private_folder, harden_existing_file};
use crate::verdict::{Course, Now, Verdict};
use crate::{Choice, Problem};

const FILE: &str = "field-notes.jsonl";
const OLD_FILE: &str = "field-notes.old.jsonl";
/// In bytes. The old file is as large, so together they are twice this at most.
const FULL: u64 = 1_000_000;

/// How many events are remembered, and how far apart the places among them are: together over half an hour.
const EVENTS: usize = 200;
const PLACE_EVERY: Duration = Duration::from_secs(10);

/// Every jump takes a moment, and so does a short wait: neither is a freeze.
const FREEZE: Duration = Duration::from_secs(1);
/// In seconds. A freeze this long is worth the events before it.
const LONG_FREEZE: f64 = 5.0;

/// The same problem is written once in this time, however often it comes back while someone types.
const QUIET: Duration = Duration::from_secs(60);

/// In characters, for words from outside.
const LONGEST: usize = 200;

pub(crate) struct FieldNotes {
    folder: PathBuf,
    /// Never held while something is written: what plays notes its events here.
    memory: Mutex<Memory>,
    /// Held while something is written, and taken before `memory`.
    disk: Mutex<Disk>,
}

#[derive(Default)]
struct Memory {
    secrets: Vec<String>,
    events: VecDeque<(SystemTime, Value)>,
    showing: Option<Showing>,
    /// How `mpv` stands. It tells only what changes, so this outlives a showing.
    version: Value,
    paused: bool,
    starved: bool,
    jumping: bool,
}

struct Showing {
    began: (SystemTime, Instant),
    /// What its line says so far.
    line: Value,
    at: f64,
    jumps: u32,
    freezes: Vec<Value>,
    /// How long the wait under way took so far, without the time the viewer paused, and since when it goes on.
    waited: Duration,
    since: Option<Instant>,
}

struct Disk {
    /// An empty one, for its calendar.
    sqlite: Connection,
    /// When each problem was last written.
    problems: HashMap<(&'static str, Problem), Instant>,
}

impl FieldNotes {
    pub fn new(folder: PathBuf) -> Self {
        let sqlite = Connection::open_in_memory().expect("a database in memory always opens");
        let problems = HashMap::new();
        Self {
            folder,
            memory: Mutex::default(),
            disk: Mutex::new(Disk { sqlite, problems }),
        }
    }

    /// None of these is ever written, also when they are no longer in use.
    pub fn hide(&self, mut secrets: Vec<String>) {
        // What is this short can be an everyday word, unless it is part of an address.
        secrets.retain(|secret| secret.len() >= 8 || secret.contains(['.', ':', '/']));
        self.memory.lock().unwrap().secrets.extend(secrets);
    }

    /// A problem outside a showing: what was asked for, and of what.
    pub fn problem(&self, asked: &'static str, of: &str, problem: Problem) {
        let mut disk = self.disk.lock().unwrap();
        let last = disk.problems.get(&(asked, problem));
        if last.is_some_and(|last| last.elapsed() < QUIET) {
            return;
        }
        disk.problems.insert((asked, problem), Instant::now());
        let (when, name) = (disk.utc(SystemTime::now()), problem.name());
        let line = json!({ "when": when, "asked": asked, "for": of, "problem": name, "status": problem.status() });
        self.write(&[("problem", line)]);
    }

    pub fn begin(&self, choice: &Choice) {
        let (season, episode) = choice.episode.map(|e| (e.season, e.number)).unzip();
        self.memory.lock().unwrap().showing = Some(Showing {
            began: (SystemTime::now(), Instant::now()),
            line: json!({ "kind": choice.kind, "tmdb": choice.id, "name": choice.name, "season": season, "episode": episode }),
            at: 0.0,
            jumps: 0,
            freezes: Vec::new(),
            waited: Duration::ZERO,
            since: None,
        });
    }

    /// Something more is known of the showing.
    pub fn learn(&self, field: &str, value: impl Into<Value>) {
        if let Some(showing) = &mut self.memory.lock().unwrap().showing {
            showing.line[field] = value.into();
        }
    }

    /// How long the showing took to get this far, the first time it does.
    pub fn reached(&self, field: &str) {
        if let Some(showing) = &mut self.memory.lock().unwrap().showing
            && showing.line.get(field).is_none()
        {
            showing.line[field] = seconds(showing.began.1.elapsed());
        }
    }

    /// Codename: Kaiju answered this step, or did not, after this time.
    pub fn kaiju(&self, step: &str, status: Option<u16>, time: Duration) {
        let event = json!({ "kaiju": step, "status": status, "seconds": seconds(time) });
        self.memory.lock().unwrap().note(event);
    }

    /// What `mpv` reports. Most of it is of no use here.
    pub fn heard(&self, line: &Line) {
        let mut memory = self.memory.lock().unwrap();
        let on = line.data == Some(true.into());
        let at = line.data.as_ref().and_then(Value::as_f64);
        let what = line.name.as_deref().or(line.event.as_deref());
        match what.unwrap_or_default() {
            "pause" => memory.paused = on,
            "paused-for-cache" => memory.starved = on,
            "seek" => memory.jumping = true,
            "playback-restart" => memory.jumping = false,
            "mpv-version" => memory.version = line.data.clone().unwrap_or_default(),
            "time-pos" | "duration" | "start-file" | "end-file" => {}
            _ => return,
        }
        memory.follow(
            what == Some("seek"),
            at.filter(|_| what == Some("time-pos")),
        );
        let last = memory.events.back();
        let just_told = last.is_some_and(|(when, last)| {
            last["mpv"] == "time-pos" && when.elapsed().is_ok_and(|time| time < PLACE_EVERY)
        });
        if what != Some("time-pos") || !just_told {
            memory.note(json!({ "mpv": what, "data": line.data, "reason": line.reason, "error": line.file_error }));
        }
    }

    /// Writes down the showing under way, if there is one. What its end means is the verdict's to say.
    pub fn end(&self, course: Course, now: Now, problem: Option<Problem>) {
        // Taken first, so that an app that closes waits for a line that is half done.
        let disk = self.disk.lock().unwrap();
        let mut memory = self.memory.lock().unwrap();
        // A wait ends with the video.
        (memory.starved, memory.jumping) = (false, false);
        memory.follow(false, None);
        let Some(showing) = memory.showing.take() else {
            return;
        };
        let events = std::mem::take(&mut memory.events);
        let version = memory.version.clone();
        drop(memory);

        let ended = match course.verdict(now) {
            Verdict::Nothing | Verdict::Place(_) => "closed",
            Verdict::Watched => "watched",
            Verdict::Flatline(_) => "flatline",
            Verdict::Fail => "fail",
        };
        let long = |freeze: &Value| freeze["seconds"].as_f64() >= Some(LONG_FREEZE);
        let long_freeze = showing.freezes.iter().any(long);
        let when = disk.utc(showing.began.0);
        let mut line = showing.line;
        if let Some(problem) = problem {
            line["problem"] = problem.name().into();
        }
        line["when"] = when.clone().into();
        line["mpv"] = version;
        line["app"] = env!("CARGO_PKG_VERSION").into();
        line["started_at"] = course.before.map(|place| place.at).into();
        line["stopped_at"] = course.shown.into();
        line["length"] = course.length.into();
        line["jumps"] = showing.jumps.into();
        line["freezes"] = showing.freezes.into();
        line["ended"] = ended.into();
        let went_wrong =
            long_freeze || line.get("problem").is_some() || matches!(ended, "flatline" | "fail");
        let mut lines = vec![("showing", line)];
        if went_wrong {
            let told = |(when, event)| json!([disk.utc(when), event]);
            let events: Vec<_> = events.into_iter().map(told).collect();
            lines.push(("events", json!({ "when": when, "events": events })));
        }
        self.write(&lines);
    }

    /// The one way into the file. A disk that can't be written only means that the notes are not there.
    fn write(&self, lines: &[(&str, Value)]) {
        let secrets = self.memory.lock().unwrap().secrets.clone();
        let line = |(note, line): &(&str, Value)| {
            // By hand, as the other fields are in the order of the alphabet.
            let fields = clean(line, &secrets).to_string();
            format!("{{\"note\":\"{note}\",{}\n", &fields[1..])
        };
        let text: String = lines.iter().map(line).collect();
        let _ = self.append(text.as_bytes());
    }

    fn append(&self, text: &[u8]) -> io::Result<()> {
        ensure_private_folder(&self.folder)?;
        let path = self.folder.join(FILE);
        let is_full = || -> io::Result<bool> {
            let there = harden_existing_file(&path)?;
            Ok(there && fs::metadata(&path)?.len() + text.len() as u64 > FULL)
        };
        // Another copy of the app may find it full too. The first one puts it away, and the other finds that done.
        if is_full()? {
            let folder = File::open(&self.folder)?;
            if folder.try_lock().is_ok() && is_full()? {
                fs::rename(&path, self.folder.join(OLD_FILE))?;
            }
        }
        // One write at the end of a file never lands in the middle of another's.
        let mut options = OpenOptions::new();
        let mut file = options.append(true).create(true).mode(0o600).open(&path)?;
        file.write_all(text)
    }
}

impl Memory {
    fn note(&mut self, event: Value) {
        if self.events.len() == EVENTS {
            self.events.pop_front();
        }
        self.events.push_back((SystemTime::now(), event));
    }

    /// Keeps count of jumps and freezes, from when it first played on. When nothing comes after a jump, `mpv` does not
    /// call that waiting: there is only no picture yet.
    fn follow(&mut self, jumped: bool, at: Option<f64>) {
        let Some(showing) = &mut self.showing else {
            return;
        };
        showing.at = at.unwrap_or(showing.at);
        if showing.line.get("playing_seconds").is_none() {
            return;
        }
        showing.jumps += u32::from(jumped);
        showing.waited += showing
            .since
            .take()
            .map_or(Duration::ZERO, |since| since.elapsed());
        if self.starved || self.jumping {
            showing.since = (!self.paused).then(Instant::now);
            return;
        }
        let waited = std::mem::take(&mut showing.waited);
        if waited >= FREEZE {
            showing
                .freezes
                .push(json!({ "at": showing.at, "seconds": seconds(waited) }));
        }
    }
}

impl Disk {
    /// ISO 8601 with milliseconds, as Codename: Kaiju's log has it.
    fn utc(&self, time: SystemTime) -> String {
        let time = time.duration_since(UNIX_EPOCH).unwrap_or_default();
        let words = "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', ?1 / 1000.0, 'unixepoch')";
        let utc = self
            .sqlite
            .query_row(words, [time.as_millis() as i64], |row| row.get(0));
        utc.unwrap_or_default()
    }
}

fn seconds(time: Duration) -> Value {
    (time.as_millis() as f64 / 1000.0).into()
}

/// Everything that is known, with no address and no secret in any of its words, whoever they came from.
fn clean(value: &Value, secrets: &[String]) -> Value {
    match value {
        Value::Array(all) => all.iter().map(|one| clean(one, secrets)).collect(),
        Value::Object(fields) => {
            let known = fields.iter().filter(|(_, value)| !value.is_null());
            known
                .map(|(name, value)| (name.clone(), clean(value, secrets)))
                .collect()
        }
        Value::String(text) => {
            let hide = |text: String, secret: &String| text.replace(secret, "(hidden)");
            let text = secrets.iter().fold(text.clone(), hide);
            let words = text.split_whitespace();
            let words = words.map(|word| if is_address(word) { "(address)" } else { word });
            let text = words.collect::<Vec<_>>().join(" ");
            text.chars().take(LONGEST).collect::<String>().into()
        }
        other => other.clone(),
    }
}

/// Also one without its first part, or as JSON or another address holds it.
fn is_address(word: &str) -> bool {
    let mut numbers = word.split(|c: char| !c.is_ascii_digit() && c != '.');
    ["//", "\\/", "%2F", "www."]
        .iter()
        .any(|sign| word.contains(sign))
        || numbers.any(|number| number.parse::<Ipv4Addr>().is_ok())
}
