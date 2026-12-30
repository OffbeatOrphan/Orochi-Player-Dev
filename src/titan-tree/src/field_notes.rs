//! Field Notes, the player's own log, so that weeks later one can tell why a video stopped, froze or started slowly.
//!
//! A flight recorder: the last minutes are in memory, and go to the disk only when something went wrong. Each line of
//! the file is JSON, and its first field, `note`, says which kind it is: a `showing` (a movie or an episode), the
//! `events` before that showing went wrong, or a `problem` outside one. A field that is not there was not known, and a
//! reader skips the ones it does not know. Nothing is sent anywhere, and playing never waits for the disk.

use std::collections::{HashMap, VecDeque};
use std::fs::{self, File, OpenOptions, Permissions};
use std::io::{self, ErrorKind, Write};
use std::net::{IpAddr, Ipv4Addr};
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

#[cfg(any(target_arch = "aarch64", target_arch = "arm"))]
const O_NOFOLLOW: i32 = 0o100_000;
#[cfg(not(any(target_arch = "aarch64", target_arch = "arm")))]
const O_NOFOLLOW: i32 = 0o400_000;

const FILE: &str = "field-notes.jsonl";
const OLD_FILE: &str = "field-notes.old.jsonl";
/// In bytes. The old file is as large, so together they are twice this at most.
const FULL: u64 = 1_000_000;

/// Limits on every list kept in memory or written to the file.
const EVENTS: usize = 200;
const FREEZES: usize = 20;
const PROBLEMS: usize = 20;
const PLACE_EVERY: Duration = Duration::from_secs(10);
const LONG_FREEZE: Duration = Duration::from_secs(5);
const QUIET: Duration = Duration::from_secs(60);
const LONGEST: usize = 200;

pub(crate) struct FieldNotes {
    folder: PathBuf,
    freeze: Duration,
    /// Never held while something is written: what plays notes its events here.
    memory: Mutex<Memory>,
    /// Held while something is written, and taken before `memory`.
    disk: Mutex<Disk>,
}

type Deferred = (SystemTime, &'static str, Option<String>, Problem);

#[derive(Default)]
struct Memory {
    secrets: Vec<String>,
    events: VecDeque<(SystemTime, Value)>,
    problems: Vec<Deferred>,
    showing: Option<Showing>,
    /// How the open `mpv` stands; forgotten when another opens.
    version: Option<String>,
    paused: bool,
    starved: bool,
    jumping: bool,
}

struct Showing {
    began: (SystemTime, Instant),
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
        let disk = Disk {
            sqlite,
            problems: HashMap::new(),
        };
        Self {
            folder,
            freeze,
            memory: Mutex::default(),
            disk: Mutex::new(disk),
        }
    }

    /// None of these is ever written, also when they are no longer in use.
    pub fn hide(&self, secrets: Vec<String>) {
        let mut memory = self.memory.lock().unwrap();
        for s in secrets {
            for form in [s.to_ascii_lowercase(), unpercent(&s).to_ascii_lowercase()] {
                if !form.is_empty() && !memory.secrets.contains(&form) {
                    memory.secrets.push(form);
                }
            }
        }
    }

    /// What `mpv` told about itself holds only while that `mpv` is open.
    pub fn forget_mpv(&self) {
        let mut memory = self.memory.lock().unwrap();
        (memory.version, memory.paused) = (None, false);
    }

    /// A problem outside a showing, or deferred until the showing under way ends.
    pub fn problem(&self, asked: &'static str, of: Option<&str>, problem: Problem) {
        let item = (SystemTime::now(), asked, of.map(str::to_owned), problem);
        let mut memory = self.memory.lock().unwrap();
        if memory.showing.is_some() {
            if memory.problems.len() < PROBLEMS {
                memory.problems.push(item);
            }
            return;
        }
        let secrets = memory.secrets.clone();
        drop(memory);
        let mut disk = self.disk.lock().unwrap();
        if let Some(line) = disk.problem(item) {
            self.write(&[("problem", line)], &secrets);
        }
    }

    pub fn begin(&self, choice: &Choice) {
        let (season, episode) = choice.episode.map(|e| (e.season, e.number)).unzip();
        let line = json!({ "kind": choice.kind, "tmdb": choice.id, "name": choice.name, "season": season, "episode": episode });
        self.memory.lock().unwrap().showing = Some(Showing {
            began: (SystemTime::now(), Instant::now()),
            line,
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
        let mut m = self.memory.lock().unwrap();
        let data = line.data.as_ref().filter(|v| !v.is_null());
        let event = match (line.event.as_deref(), line.name.as_deref()) {
            (Some("property-change"), Some("mpv-version")) => {
                if let Some(v) = data.and_then(Value::as_str) {
                    m.version = Some(v.to_owned());
                }
                return;
            }
            (Some("property-change"), Some(n @ ("pause" | "paused-for-cache"))) => {
                let on = data.and_then(Value::as_bool);
                if data.is_some() && on.is_none() {
                    return;
                }
                let flag = if n == "pause" {
                    &mut m.paused
                } else {
                    &mut m.starved
                };
                *flag = on == Some(true);
                json!({ "mpv": n, "data": on })
            }
            (Some("property-change"), Some(n @ ("time-pos" | "duration"))) => {
                let num = data.and_then(Value::as_f64);
                if data.is_some() && num.is_none() {
                    return;
                }
                json!({ "mpv": n, "data": num })
            }
            (Some(n @ ("seek" | "playback-restart" | "start-file")), _) => {
                if n != "start-file" {
                    m.jumping = n == "seek";
                }
                json!({ "mpv": n })
            }
            (Some("end-file"), _) => {
                json!({ "mpv": "end-file", "reason": line.reason, "error": line.file_error })
            }
            _ => return,
        };
        let what = event["mpv"].as_str().unwrap_or_default();
        let at = event["data"].as_f64().filter(|_| what == "time-pos");
        m.follow(what == "seek", at, self.freeze);
        let just_told = m.events.back().is_some_and(|(w, e)| {
            e["mpv"] == "time-pos" && w.elapsed().is_ok_and(|t| t < PLACE_EVERY)
        });
        if what != "time-pos" || !just_told {
            m.note(event);
        }
    }

    /// Writes down the showing under way, if there is one. What its end means is the verdict's to say.
    pub fn end(&self, course: Course, now: Now, problem: Option<Problem>) {
        // Taken first, so that an app that closes waits for a line that is half done.
        let mut disk = self.disk.lock().unwrap();
        let mut m = self.memory.lock().unwrap();
        (m.starved, m.jumping) = (false, false);
        m.follow(false, None, self.freeze);
        let Some(showing) = m.showing.take() else {
            return;
        };
        let (events, pending) = (
            std::mem::take(&mut m.events),
            std::mem::take(&mut m.problems),
        );
        let (version, secrets) = (m.version.clone(), m.secrets.clone());
        drop(m);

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
            .filter_map(|p| Some(("problem", disk.problem(p)?)))
            .collect();
        lines.push(("showing", line));
        if went_wrong {
            let events: Vec<_> = events
                .into_iter()
                .map(|(w, e)| json!([disk.utc(w), e]))
                .collect();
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
        let is_full = || match fs::symlink_metadata(&path) {
            Ok(meta) => Ok(meta.file_type().is_file() && meta.len() + text.len() as u64 > FULL),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e),
        };
        // Another copy of the app may find it full too. The first one puts it away, and the other finds that done.
        if is_full()? {
            let folder = File::open(&self.folder)?;
            if folder.try_lock().is_ok()
                && is_full()?
                && fs::rename(&path, self.folder.join(OLD_FILE)).is_err()
            {
                let _ = fs::remove_file(&path);
            }
        }
        // One write at the end of a file never lands in the middle of another's.
        let mut opts = OpenOptions::new();
        opts.append(true)
            .create(true)
            .mode(0o600)
            .custom_flags(O_NOFOLLOW);
        let mut file = opts.open(&path)?;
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
        showing.waited += showing.since.take().map_or(Duration::ZERO, |s| s.elapsed());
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
    fn problem(&mut self, (at, asked, of, problem): Deferred) -> Option<Value> {
        self.problems.retain(|_, last| last.elapsed() < QUIET);
        if self.problems.contains_key(&(asked, problem)) {
            return None;
        }
        self.problems.insert((asked, problem), Instant::now());
        Some(
            json!({ "when": self.utc(at), "asked": asked, "for": of, "problem": problem.name(), "status": problem.status() }),
        )
    }

    /// ISO 8601 with milliseconds, as Codename: Kaiju's log has it.
    fn utc(&self, time: SystemTime) -> String {
        let ms = time
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        let sql = "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', ?1 / 1000.0, 'unixepoch')";
        self.sqlite
            .query_row(sql, [ms], |row| row.get(0))
            .unwrap_or_default()
    }
}

fn seconds(time: Duration) -> Value {
    (time.as_millis() as f64 / 1000.0).into()
}

/// Everything that is known, with no address and no secret in any of its words, whoever they came from.
fn clean(value: &Value, secrets: &[String]) -> Value {
    match value {
        Value::Array(all) => all.iter().map(|one| clean(one, secrets)).collect(),
        Value::Object(fields) => fields
            .iter()
            .filter(|(_, v)| !v.is_null())
            .map(|(k, v)| (k.clone(), clean(v, secrets)))
            .collect(),
        Value::String(text) => {
            let words = text.split_whitespace().map(|w| clean_word(w, secrets));
            let joined = words.collect::<Vec<_>>().join(" ");
            joined.chars().take(LONGEST).collect::<String>().into()
        }
        other => other.clone(),
    }
}

fn clean_word<'a>(word: &'a str, secrets: &[String]) -> &'a str {
    let dec = unpercent(&unpercent(word)).to_ascii_lowercase();
    let at: Vec<_> = dec
        .char_indices()
        .map(|(i, _)| i)
        .chain([dec.len()])
        .collect();
    let has_secret = secrets.iter().any(|pat| {
        if pat.chars().count() >= 8 {
            at.windows(9).any(|w| pat.contains(&dec[w[0]..w[8]]))
        } else if pat.contains(['.', ':', '/']) {
            dec.contains(pat)
        } else {
            dec.split(|c: char| !c.is_ascii_alphanumeric())
                .any(|part| part == pat)
        }
    });
    if has_secret {
        "(hidden)"
    } else if is_address(&dec) || word.to_ascii_lowercase().contains("%2f") {
        "(address)"
    } else {
        word
    }
}

fn unpercent(text: &str) -> String {
    let (bytes, mut out, mut i) = (text.as_bytes(), Vec::with_capacity(text.len()), 0);
    while i < bytes.len() {
        let hex = (bytes[i] == b'%').then(|| text.get(i + 1..i + 3)).flatten();
        let byte = hex
            .filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit()))
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        out.push(byte.unwrap_or(bytes[i]));
        i += if byte.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Also one without its first part, with a login, query, IP, or a folder of the home.
fn is_address(word: &str) -> bool {
    let lower = word.replace('\\', "/");
    let bare = lower.trim_matches(['\'', '"', '(', ')', '[', ']', ',', ';']);
    let has_ip = |p: &str| {
        p.parse::<IpAddr>().is_ok()
            || p.split(':')
                .next()
                .is_some_and(|h| h.parse::<Ipv4Addr>().is_ok())
    };
    ["//", "www.", "~/", "/home/", "/users/", "/root/"]
        .iter()
        .any(|s| lower.contains(s))
        || (lower.contains('?') && lower.contains('='))
        || bare.split_once('@').is_some_and(|(_, r)| !r.is_empty())
        || (bare.starts_with('/') && bare.len() > 1)
        || bare
            .split_once('/')
            .is_some_and(|(a, b)| b.contains('/') || a.contains(':') || bare.contains('.'))
        || word
            .split(|c: char| !c.is_ascii_hexdigit() && c != ':' && c != '.')
            .any(has_ip)
}
