//! Field Notes, the player's own log, so that weeks later one can tell why a video stopped, froze or started slowly.
//!
//! A flight recorder: the last minutes are in memory, and go to the disk only when something went wrong. Each line of
//! the file is JSON, and its first field, `note`, says which kind it is: a `showing` (a movie or an episode), the
//! `events` before that showing went wrong, or a `problem` outside one. A field that is not there was not known, and a
//! reader skips the ones it does not know. Nothing is sent anywhere, and playing never waits for the disk.

use std::collections::{HashMap, VecDeque};
use std::fs::{self, File, OpenOptions, Permissions};
use std::io::{self, ErrorKind, Write};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rusqlite::Connection;
use serde_json::{Value, json};

use crate::mpv::Line;
use crate::private::ensure_private_folder;
use crate::verdict::{Course, Now, Verdict};
use crate::{Choice, Problem};

/// Linux `O_NOFOLLOW` flag, so opening the log never follows a link.
#[cfg(any(target_arch = "aarch64", target_arch = "arm"))]
const O_NOFOLLOW: i32 = 0o100_000;
#[cfg(not(any(target_arch = "aarch64", target_arch = "arm")))]
const O_NOFOLLOW: i32 = 0o400_000;

const FILE: &str = "field-notes.jsonl";
const OLD_FILE: &str = "field-notes.old.jsonl";
/// In bytes. The old file is as large, so together they are twice this at most.
const FULL: u64 = 1_000_000;

/// How many events, freezes and deferred problems are kept.
const EVENTS: usize = 200;
const FREEZES: usize = 20;
const PROBLEMS: usize = 20;
const PLACE_EVERY: Duration = Duration::from_secs(10);

/// A freeze this long is worth the events before it.
const LONG_FREEZE: Duration = Duration::from_secs(5);

/// The same problem is written once in this time, however often it comes back while someone types.
const QUIET: Duration = Duration::from_secs(60);

/// In characters, for words from outside.
const LONGEST: usize = 200;

pub(crate) struct FieldNotes {
    folder: PathBuf,
    /// Every jump takes a moment, and so does a short wait: neither is a freeze.
    freeze: Duration,
    /// Never held while something is written: what plays notes its events here.
    memory: Mutex<Memory>,
    /// Held while something is written, and taken before `memory`.
    disk: Mutex<Disk>,
}

#[derive(Default)]
struct Memory {
    secrets: Vec<String>,
    events: VecDeque<(SystemTime, Value)>,
    problems: Vec<(SystemTime, &'static str, Option<String>, Problem)>,
    showing: Option<Showing>,
    /// How `mpv` stands. It tells only what changes, so this outlives a showing.
    version: Option<String>,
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
    freeze_count: u32,
    freeze_seconds: Duration,
    long_freeze: bool,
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
    pub fn new(folder: PathBuf, freeze: Duration) -> Self {
        let sqlite = Connection::open_in_memory().expect("a database in memory always opens");
        let problems = HashMap::new();
        let notes = Self {
            folder: folder.clone(),
            freeze,
            memory: Mutex::default(),
            disk: Mutex::new(Disk { sqlite, problems }),
        };
        let mut local: Vec<_> = folder.to_str().map(str::to_owned).into_iter().collect();
        local.extend(std::env::var("HOME").ok());
        notes.hide(local);
        notes
    }

    /// None of these is ever written, also when they are no longer in use.
    pub fn hide(&self, secrets: Vec<String>) {
        let mut memory = self.memory.lock().unwrap();
        for secret in secrets {
            for form in [
                secret.to_ascii_lowercase(),
                percent_decode(&secret).to_ascii_lowercase(),
            ] {
                if !form.is_empty() && !memory.secrets.contains(&form) {
                    memory.secrets.push(form);
                }
            }
        }
        // Longest first, so that no half of one is left.
        memory.secrets.sort_by(|a, b| b.len().cmp(&a.len()));
    }

    /// What `mpv` told about itself holds only while that `mpv` is open.
    pub fn forget_mpv(&self) {
        let mut memory = self.memory.lock().unwrap();
        memory.version = None;
        memory.paused = false;
    }

    /// A problem outside a showing: what was asked for, and of what.
    /// While a video plays, it waits in memory until the showing ends.
    pub fn problem(&self, asked: &'static str, of: Option<&str>, problem: Problem) {
        let mut memory = self.memory.lock().unwrap();
        if memory.showing.is_some() {
            if memory.problems.len() < PROBLEMS {
                memory
                    .problems
                    .push((SystemTime::now(), asked, of.map(str::to_owned), problem));
            }
            return;
        }
        let secrets = memory.secrets.clone();
        drop(memory);
        let mut disk = self.disk.lock().unwrap();
        if let Some(line) = disk.problem(SystemTime::now(), asked, of, problem) {
            self.write(&[("problem", line)], &secrets);
        }
    }

    pub fn begin(&self, choice: &Choice) {
        let (season, episode) = choice.episode.map(|e| (e.season, e.number)).unzip();
        self.memory.lock().unwrap().showing = Some(Showing {
            began: (SystemTime::now(), Instant::now()),
            line: json!({ "kind": choice.kind, "tmdb": choice.id, "name": choice.name, "season": season, "episode": episode }),
            at: 0.0,
            jumps: 0,
            freezes: Vec::new(),
            freeze_count: 0,
            freeze_seconds: Duration::ZERO,
            long_freeze: false,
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

    /// What `mpv` reports. Only numbers, true/false, version, and end details are kept.
    pub fn heard(&self, line: &Line) {
        let mut memory = self.memory.lock().unwrap();
        let (what, event, at) = match (line.event.as_deref(), line.name.as_deref()) {
            (Some("property-change"), Some("mpv-version")) => {
                if let Some(version) = line.data.as_ref().and_then(Value::as_str) {
                    memory.version = Some(version.to_owned());
                }
                return;
            }
            (Some("property-change"), Some(name @ ("pause" | "paused-for-cache"))) => {
                let Some(data) = bool_or_null(line.data.as_ref()) else {
                    return;
                };
                if name == "pause" {
                    memory.paused = data.unwrap_or(false);
                } else {
                    memory.starved = data.unwrap_or(false);
                }
                (name, json!({ "mpv": name, "data": data }), None)
            }
            (Some("property-change"), Some(name @ ("time-pos" | "duration"))) => {
                let Some(data) = number_or_null(line.data.as_ref()) else {
                    return;
                };
                let at = data.filter(|_| name == "time-pos");
                (name, json!({ "mpv": name, "data": data }), at)
            }
            (Some(name @ ("seek" | "playback-restart" | "start-file")), _) => {
                if name == "seek" {
                    memory.jumping = true;
                } else if name == "playback-restart" {
                    memory.jumping = false;
                }
                (name, json!({ "mpv": name }), None)
            }
            (Some("end-file"), _) => (
                "end-file",
                json!({ "mpv": "end-file", "reason": line.reason, "error": line.file_error }),
                None,
            ),
            _ => return,
        };
        memory.follow(what == "seek", at, self.freeze);
        let last = memory.events.back();
        let just_told = last.is_some_and(|(when, last)| {
            last["mpv"] == "time-pos" && when.elapsed().is_ok_and(|time| time < PLACE_EVERY)
        });
        if what != "time-pos" || !just_told {
            memory.note(event);
        }
    }

    /// Writes down the showing under way, if there is one. What its end means is the verdict's to say.
    pub fn end(&self, course: Course, now: Now, problem: Option<Problem>) {
        // Taken first, so that an app that closes waits for a line that is half done.
        let mut disk = self.disk.lock().unwrap();
        let mut memory = self.memory.lock().unwrap();
        // A wait ends with the video.
        (memory.starved, memory.jumping) = (false, false);
        memory.follow(false, None, self.freeze);
        let Some(showing) = memory.showing.take() else {
            return;
        };
        let events = std::mem::take(&mut memory.events);
        let pending = std::mem::take(&mut memory.problems);
        let version = memory.version.clone();
        let secrets = memory.secrets.clone();
        drop(memory);

        let ended = match course.verdict(now) {
            Verdict::Nothing | Verdict::Place(_) => "closed",
            Verdict::Watched => "watched",
            Verdict::Flatline(_) => "flatline",
            Verdict::Fail => "fail",
        };
        let when = disk.utc(showing.began.0);
        let mut line = showing.line;
        if let Some(problem) = problem {
            line["problem"] = problem.name().into();
        }
        line["when"] = when.clone().into();
        line["mpv"] = version.into();
        line["app"] = env!("CARGO_PKG_VERSION").into();
        line["started_at"] = course.before.map(|place| place.at).into();
        line["stopped_at"] = course.shown.into();
        line["length"] = course.length.into();
        line["jumps"] = showing.jumps.into();
        line["freezes"] = showing.freezes.into();
        line["freeze_count"] = showing.freeze_count.into();
        line["freeze_seconds"] = seconds(showing.freeze_seconds);
        line["ended"] = ended.into();
        let went_wrong = showing.long_freeze
            || line.get("problem").is_some()
            || matches!(ended, "flatline" | "fail");
        let mut lines: Vec<_> = pending
            .into_iter()
            .filter_map(|(at, asked, of, problem)| {
                Some(("problem", disk.problem(at, asked, of.as_deref(), problem)?))
            })
            .collect();
        lines.push(("showing", line));
        if went_wrong {
            let told = |(when, event)| json!([disk.utc(when), event]);
            let events: Vec<_> = events.into_iter().map(told).collect();
            lines.push(("events", json!({ "when": when, "events": events })));
        }
        self.write(&lines, &secrets);
    }

    /// The one way into the file. A disk that can't be written only means that the notes are not there.
    fn write(&self, lines: &[(&str, Value)], secrets: &[String]) {
        let line = |(note, line): &(&str, Value)| {
            // By hand, as the other fields are in the order of the alphabet.
            let fields = clean(line, secrets).to_string();
            let comma = if fields.len() > 2 { "," } else { "" };
            format!("{{\"note\":\"{note}\"{comma}{}\n", &fields[1..])
        };
        let text: String = lines.iter().map(line).collect();
        let _ = self.append(text.as_bytes());
    }

    fn append(&self, text: &[u8]) -> io::Result<()> {
        ensure_private_folder(&self.folder)?;
        let path = self.folder.join(FILE);
        let is_full = || -> io::Result<bool> {
            match fs::symlink_metadata(&path) {
                Ok(meta) => Ok(meta.file_type().is_file() && meta.len() + text.len() as u64 > FULL),
                Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
                Err(e) => Err(e),
            }
        };
        // Another copy of the app may find it full too. The first one puts it away, and the other finds that done.
        if is_full()? {
            let folder = File::open(&self.folder)?;
            if folder.try_lock().is_ok() && is_full()? {
                let old = self.folder.join(OLD_FILE);
                if fs::rename(&path, &old).is_err() {
                    let _ = fs::remove_file(&path);
                }
            }
        }
        // One write at the end of a file never lands in the middle of another's.
        let mut file = OpenOptions::new()
            .append(true)
            .create(true)
            .mode(0o600)
            .custom_flags(O_NOFOLLOW)
            .open(&path)?;
        if !file.metadata()?.file_type().is_file() {
            return Ok(());
        }
        file.set_permissions(Permissions::from_mode(0o600))?;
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
    fn follow(&mut self, jumped: bool, at: Option<f64>, freeze: Duration) {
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
        if waited >= freeze {
            showing.freeze_count += 1;
            showing.freeze_seconds += waited;
            showing.long_freeze |= waited >= LONG_FREEZE;
            if showing.freezes.len() < FREEZES {
                showing
                    .freezes
                    .push(json!({ "at": showing.at, "seconds": seconds(waited) }));
            }
        }
    }
}

impl Disk {
    fn problem(
        &mut self,
        at: SystemTime,
        asked: &'static str,
        of: Option<&str>,
        problem: Problem,
    ) -> Option<Value> {
        self.problems.retain(|_, last| last.elapsed() < QUIET);
        if self.problems.contains_key(&(asked, problem)) {
            return None;
        }
        self.problems.insert((asked, problem), Instant::now());
        let (when, name) = (self.utc(at), problem.name());
        Some(
            json!({ "when": when, "asked": asked, "for": of, "problem": name, "status": problem.status() }),
        )
    }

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

fn bool_or_null(value: Option<&Value>) -> Option<Option<bool>> {
    match value {
        None | Some(Value::Null) => Some(None),
        Some(Value::Bool(on)) => Some(Some(*on)),
        _ => None,
    }
}

fn number_or_null(value: Option<&Value>) -> Option<Option<f64>> {
    match value {
        None | Some(Value::Null) => Some(None),
        Some(value) => value.as_f64().map(Some),
    }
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
        Value::String(text) => clean_text(text, secrets).into(),
        other => other.clone(),
    }
}

fn clean_text(text: &str, secrets: &[String]) -> String {
    let one_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let hidden = hide_secrets(&one_line, secrets);
    let words = hidden
        .split_whitespace()
        .map(|word| clean_word(word, secrets));
    words
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(LONGEST)
        .collect()
}

fn clean_word(word: &str, secrets: &[String]) -> String {
    let decoded = percent_decode(&percent_decode(word));
    let hidden = hide_secrets(&decoded, secrets);
    if is_address(word) || is_address(&decoded) || is_address(&hidden) {
        return "(address)".to_owned();
    }
    if hidden != decoded {
        return hidden.split_whitespace().collect::<Vec<_>>().join(" ");
    }
    word.to_owned()
}

fn hide_secrets(text: &str, secrets: &[String]) -> String {
    secrets.iter().fold(text.to_owned(), |text, secret| {
        let bounded = secret.len() < 8 && !secret.contains(['.', ':', '/']);
        replace_ci(&text, secret, bounded)
    })
}

fn replace_ci(text: &str, pat: &str, bounded: bool) -> String {
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut from = 0;
    while let Some(pos) = lower[from..].find(pat) {
        let start = from + pos;
        let end = start + pat.len();
        let ok = !bounded
            || (lower[..start]
                .chars()
                .next_back()
                .is_none_or(|c| !c.is_ascii_alphanumeric())
                && lower[end..]
                    .chars()
                    .next()
                    .is_none_or(|c| !c.is_ascii_alphanumeric()));
        if ok {
            out.push_str(&text[from..start]);
            out.push_str("(hidden)");
            from = end;
        } else {
            let step = text[start..].chars().next().map_or(1, char::len_utf8);
            out.push_str(&text[from..start + step]);
            from = start + step;
        }
    }
    out.push_str(&text[from..]);
    out
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && let Some(hex) = text.get(i + 1..i + 3)
            && hex.bytes().all(|b| b.is_ascii_hexdigit())
            && let Ok(byte) = u8::from_str_radix(hex, 16)
        {
            out.push(byte);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Also one without its first part, with a login, query, IP, or a folder of the home.
fn is_address(word: &str) -> bool {
    let lower = word.to_ascii_lowercase();
    let trimmed = word.trim_matches(|c: char| {
        matches!(
            c,
            '\'' | '"' | '`' | '(' | ')' | '[' | ']' | '<' | '>' | ',' | ';' | ':' | '.'
        )
    });
    let dot_word = |s: &str| {
        s.split('.')
            .nth(1)
            .is_some_and(|t| t.chars().any(|c| c.is_ascii_alphabetic()))
    };
    [
        "//",
        "\\/",
        "%2f",
        "www.",
        "~/",
        "~\\",
        "/home/",
        "/users/",
        "/root/",
        "\\users\\",
    ]
    .iter()
    .any(|sign| lower.contains(sign))
        || (lower.contains('?') && lower.contains('='))
        || trimmed.split_once('@').is_some_and(|(_, r)| !r.is_empty())
        || (trimmed.starts_with('/') && trimmed.len() > 1)
        || trimmed.matches('/').count() >= 2
        || trimmed.split_once('/').is_some_and(|(a, b)| {
            !a.is_empty() && !b.is_empty() && (dot_word(a) || dot_word(b) || a.contains(':'))
        })
        || word
            .split(|c: char| !c.is_ascii_digit() && c != '.')
            .any(|p| p.parse::<Ipv4Addr>().is_ok())
        || word
            .split(|c: char| !c.is_ascii_hexdigit() && c != ':' && c != '.')
            .any(|p| p.contains(':') && p.parse::<Ipv6Addr>().is_ok())
}
