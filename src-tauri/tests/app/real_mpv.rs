//! The app with the real `mpv`, without picture or sound: what the stand-in can only suppose.

use std::cell::RefCell;
use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Write, stderr};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::os::unix::fs::symlink;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::stand_in::{KAIJU, KEY, StandIn, Window};

const EXTRAS: &str =
    "append_to_response=external_ids%2Cimages&include_image_language=en%2Cnull&api_key=secretkey";

/// No wait in these tests is longer.
const PATIENCE: Duration = Duration::from_secs(20);

/// The films are WAV files of silence, 8 bits a sample.
const BYTES_A_SECOND: usize = 8000;

fn film(seconds: usize) -> Vec<u8> {
    let size = seconds * BYTES_A_SECOND;
    let rate = BYTES_A_SECOND as u32;
    let mut film = Vec::new();
    film.extend(b"RIFF");
    film.extend((size as u32 + 36).to_le_bytes());
    film.extend(b"WAVEfmt ");
    film.extend(16u32.to_le_bytes());
    // Plain samples, one channel.
    film.extend([1, 0, 1, 0]);
    film.extend(rate.to_le_bytes());
    film.extend(rate.to_le_bytes());
    // One byte and 8 bits a sample.
    film.extend([1, 0, 8, 0]);
    film.extend(b"data");
    film.extend((size as u32).to_le_bytes());
    film.resize(film.len() + size, 128);
    film
}

/// What is wrong with a film from this second on.
#[derive(Clone, Copy)]
enum Trouble {
    /// The connection closes there, and what is asked from there on is an error.
    Breaks(usize),
    /// What comes from there on is only sent after `SILENCE`.
    Silent(usize),
}

const SILENCE: Duration = Duration::from_secs(5);

/// Stands in for Codename: Kaiju with one film for every title, and answers a `Range` as a real one does.
fn kaiju(seconds: usize, trouble: Option<Trouble>) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    thread::spawn(move || {
        let film = film(seconds);
        for stream in listener.incoming().flatten() {
            let film = film.clone();
            // `mpv` closes a connection whenever it likes.
            thread::spawn(move || answer(stream, address, &film, trouble).ok());
        }
    });
    address
}

fn answer(
    mut stream: TcpStream,
    address: SocketAddr,
    film: &[u8],
    trouble: Option<Trouble>,
) -> std::io::Result<()> {
    let mut lines = BufReader::new(stream.try_clone()?)
        .lines()
        .map_while(Result::ok);
    let path = lines.next().unwrap_or_default();
    let range = lines.take_while(|line| !line.is_empty()).find_map(|line| {
        let line = line.to_lowercase();
        let from = line.strip_prefix("range: bytes=")?.split('-').next()?;
        from.parse::<usize>().ok()
    });
    if !path.contains("/play/v") {
        let list = json!({ "streams": [{ "url": format!("http://{address}/link/play/v") }] });
        let body = if path.contains("/stream/") {
            list.to_string()
        } else {
            KAIJU.to_owned()
        };
        let size = body.len();
        return write!(
            stream,
            "HTTP/1.1 200 x\r\ncontent-length: {size}\r\nconnection: close\r\n\r\n{body}"
        );
    }
    let from = range.expect("`mpv` always asks for a range");
    let there = match trouble {
        Some(Trouble::Breaks(at)) => at * BYTES_A_SECOND,
        _ => film.len(),
    };
    if from >= there {
        let status = if there < film.len() { 503 } else { 416 };
        return write!(
            stream,
            "HTTP/1.1 {status} x\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
        );
    }
    let (all, left) = (film.len(), film.len() - from);
    write!(
        stream,
        "HTTP/1.1 206 x\r\naccept-ranges: bytes\r\ncontent-range: bytes {from}-{}/{all}\r\ncontent-length: {left}\r\nconnection: close\r\n\r\n",
        all - 1
    )?;
    let mut from = from;
    if let Some(Trouble::Silent(at)) = trouble {
        let silent = from.max(at * BYTES_A_SECOND);
        stream.write_all(&film[from..silent])?;
        thread::sleep(SILENCE);
        from = silent;
    }
    stream.write_all(&film[from..there])
}

/// The app with the real `mpv` in it. Closes both at the end, also of a test that failed.
struct Real {
    window: Window,
    folder: PathBuf,
    /// The last press of Play. It may still write in the folder when a test fails.
    pressed: RefCell<Option<JoinHandle<()>>>,
}

impl Drop for Real {
    fn drop(&mut self) {
        self.window.close_app();
        if let Some(pressed) = self.pressed.take() {
            let _ = pressed.join();
        }
    }
}

impl Real {
    /// Nothing when this computer has no `mpv`. On GitHub that is a failure.
    fn open(seconds: usize, trouble: Option<Trouble>) -> Option<Self> {
        let mut look = Command::new("mpv");
        look.arg("--version").stdout(Stdio::null());
        if !look.status().is_ok_and(|status| status.success()) {
            assert!(env::var_os("GITHUB_ACTIONS").is_none(), "mpv is missing");
            // Not `eprintln`, which only shows when a test fails.
            let _ = writeln!(
                stderr(),
                "\nSKIPPED: a test with the real mpv, as none is installed\n"
            );
            return None;
        }
        let tmdb = StandIn::start();
        tmdb.answer("/3/configuration?api_key=secretkey", 200, "{}");
        tmdb.answer(
            &format!("/3/movie/1?{EXTRAS}"),
            200,
            r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
        );
        tmdb.answer(
            &format!("/3/tv/1?{EXTRAS}"),
            200,
            r#"{"name":"Severance","seasons":[{"season_number":1,"name":"1"}],"external_ids":{"imdb_id":"tt11280740"}}"#,
        );
        tmdb.answer(
            "/3/tv/1/season/1?api_key=secretkey",
            200,
            r#"{"episodes":[{"episode_number":1},{"episode_number":2}]}"#,
        );
        let window = Window::open(&tmdb);
        let link = format!("http://{}/link/manifest.json", kaiju(seconds, trouble));
        let input = json!({ "installLink": link, "tmdbKey": KEY });
        window
            .call("save_setup", json!({ "input": input }))
            .unwrap();

        let folder = window.folder().parent().unwrap().to_owned();
        let program = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/app/real_mpv.py");
        symlink(program, folder.join("mpv")).unwrap();
        fs::create_dir(folder.join("mpv-home")).unwrap();
        let door = folder.join("door");
        let settings = format!("vo=null\nao=null\ninput-ipc-server={}\n", door.display());
        fs::write(folder.join("mpv-home/mpv.conf"), settings).unwrap();
        Some(Self {
            window,
            folder,
            pressed: RefCell::default(),
        })
    }

    fn press_play(&self, choice: &Value) -> Receiver<Result<Value, Value>> {
        for record in ["mpv.told", "mpv.heard"] {
            let _ = fs::remove_file(self.folder.join(record));
        }
        let (done, answer) = channel();
        let (caller, choice) = (self.window.caller(), choice.clone());
        self.pressed.replace(Some(thread::spawn(move || {
            let _ = done.send(caller.call("play", choice));
        })));
        answer
    }

    /// What Play answers when `mpv` has closed. It took every command until then.
    fn answer(&self, playing: &Receiver<Result<Value, Value>>) -> Result<Value, Value> {
        let answer = playing.recv_timeout(PATIENCE).expect("mpv never closed");
        assert_eq!(self.refused(), Vec::<String>::new());
        answer
    }

    fn place(&self, choice: &Value) -> Value {
        self.window.call("place", choice.clone()).unwrap()
    }

    fn lines(&self, file: &str) -> Vec<Value> {
        let text = fs::read_to_string(self.folder.join(file)).unwrap_or_default();
        text.lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect()
    }

    /// Every command that `mpv` answered with an error. It answers them in order.
    fn refused(&self) -> Vec<String> {
        let mut heard = self.lines("mpv.heard");
        heard.retain(|line| line.get("event").is_none());
        let mut told = self.lines("mpv.told");
        // It may be gone before that answer is out.
        told.retain(|line| line["command"][0] != "quit");
        assert!(heard.len() >= told.len(), "a command was never answered");
        let both = told.iter().zip(&heard);
        both.filter(|(_, answer)| answer["error"] != "success")
            // Ubuntu's `mpv` 0.41 cannot set it, and shows `--force-media-title` there. 0.42 can.
            .filter(|(told, _)| told["command"][1] != "playlist/0/title")
            .map(|(command, answer)| format!("{command} {answer}"))
            .collect()
    }

    /// The places the app heard of while the `load`th video since Play was pressed was loaded.
    fn heard_at(&self, load: usize) -> Vec<f64> {
        let mut loads = 0;
        let mut places = Vec::new();
        for line in self.lines("mpv.heard") {
            loads += usize::from(line["event"] == "start-file");
            if loads == load && line["name"] == "time-pos" {
                places.extend(line["data"].as_f64());
            }
        }
        places
    }

    fn wait_for(&self, load: usize, at: f64) {
        let start = Instant::now();
        while self.heard_at(load).last().is_none_or(|&last| last < at) {
            assert!(start.elapsed() < PATIENCE, "it never got to {at} seconds");
            thread::sleep(Duration::from_millis(20));
        }
    }

    /// Tells `mpv` something past the app, as the viewer, a media key or a script does.
    fn tell(&self, command: Value) {
        let mut door = UnixStream::connect(self.folder.join("door")).unwrap();
        door.set_read_timeout(Some(PATIENCE)).unwrap();
        writeln!(door, "{}", json!({ "command": command })).unwrap();
        let lines = BufReader::new(door).lines();
        let mut lines = lines.map(|line| line.expect("mpv never answered"));
        match lines.find(|line| line.contains("request_id")) {
            Some(answer) => assert!(answer.contains("success"), "{command} {answer}"),
            // The app may close `mpv` before the answer is out.
            None => assert_eq!(command[0], "stop", "mpv closed"),
        }
    }

    fn jump(&self, load: usize, to: f64) {
        self.wait_for(load, 0.1);
        self.tell(json!(["seek", to, "absolute"]));
        // The first spot told after a jump is not played yet.
        self.wait_for(load, to + 0.3);
    }

    /// Each `mpv` the app started.
    fn started(&self) -> Vec<String> {
        let pids = fs::read_to_string(self.folder.join("mpv.pids")).unwrap();
        pids.lines().map(str::to_owned).collect()
    }

    fn none_left(&self) -> bool {
        let mut started = self.started().into_iter();
        started.all(|pid| !Path::new("/proc").join(pid).exists())
    }
}

fn dune() -> Value {
    json!({ "choice": { "kind": "movie", "id": 1, "name": "Dune", "episode": null } })
}

fn severance(episode: u32) -> Value {
    json!({ "choice": { "kind": "series", "id": 1, "name": "Severance", "episode": { "season": 1, "number": episode } } })
}

#[test]
fn a_series_watched_to_its_end_goes_on_in_the_same_mpv() {
    // `mpv` last tells its place up to half a second before the end: a film of a few seconds would not count as watched.
    let Some(real) = Real::open(30, None) else {
        return;
    };
    // A place to forget once it is watched.
    let playing = real.press_play(&severance(1));
    real.jump(1, 10.0);
    real.tell(json!(["stop"]));
    real.answer(&playing).unwrap();
    assert_ne!(real.place(&severance(1)), Value::Null);

    let playing = real.press_play(&severance(1));
    real.jump(1, 27.0);
    real.jump(2, 27.0);
    assert!(
        real.heard_at(2)[0] < 5.0,
        "the next one starts at its start"
    );
    let last = real.answer(&playing).unwrap();
    assert_eq!(last, severance(2)["choice"]);
    assert_eq!(real.place(&severance(1)), Value::Null);
    assert_eq!(real.place(&severance(2)), Value::Null);
    assert_eq!(real.started().len(), 2, "one for each press of Play");
    assert!(real.none_left());
}

#[test]
fn stop_keeps_the_place_and_the_next_play_starts_there() {
    let Some(real) = Real::open(60, None) else {
        return;
    };
    let playing = real.press_play(&dune());
    real.wait_for(1, 3.0);
    // What a media key of the desktop sends. The key itself makes `mpv` quit.
    real.tell(json!(["stop"]));
    real.answer(&playing).unwrap();
    assert!(real.none_left());
    let place = real.place(&dune());
    let at = place["at"].as_f64().unwrap();
    assert!((3.0..10.0).contains(&at), "{place}");
    assert_eq!(place["of"], 60.0);

    let playing = real.press_play(&dune());
    real.wait_for(1, at + 0.5);
    let first = real.heard_at(1)[0];
    assert!((at - 0.1..at + 5.0).contains(&first), "{first}, not {at}");
    real.window.close_app();
    real.answer(&playing).unwrap();
}

#[test]
fn a_video_that_a_script_loads_anew_plays_on() {
    let Some(real) = Real::open(60, None) else {
        return;
    };
    let playing = real.press_play(&dune());
    real.wait_for(1, 1.0);
    let told = real.lines("mpv.told");
    let mut commands = told.iter().map(|line| &line["command"]);
    let load = commands.find(|command| command[0] == "loadfile").unwrap();
    real.tell(load.clone());
    real.wait_for(2, 2.0);
    real.tell(json!(["stop"]));
    real.answer(&playing).unwrap();
    assert!(real.place(&dune())["at"].as_f64().unwrap() >= 2.0);
}

#[test]
fn closing_the_app_keeps_the_place_and_leaves_no_mpv_behind() {
    let Some(real) = Real::open(60, None) else {
        return;
    };
    let playing = real.press_play(&dune());
    real.wait_for(1, 2.0);
    assert!(!real.none_left());
    real.window.close_app();
    assert!(real.none_left());
    // Only then has the app read all that `mpv` told.
    real.answer(&playing).unwrap();
    assert!(real.place(&dune())["at"].as_f64().unwrap() >= 2.0);
}

#[test]
fn a_connection_that_breaks_and_then_answers_an_error_ends_the_video_and_keeps_the_place() {
    let Some(real) = Real::open(60, Some(Trouble::Breaks(3))) else {
        return;
    };
    let playing = real.press_play(&dune());
    let problem = real.answer(&playing).unwrap_err()["problem"].clone();
    assert!(problem.as_str().unwrap().contains("stopped working"));
    let place = real.place(&dune());
    assert!(
        (1.0..3.1).contains(&place["at"].as_f64().unwrap()),
        "{place}"
    );
    assert_eq!(place["of"], 60.0);
    assert!(real.none_left());
}

#[test]
fn a_jump_while_paused_makes_nothing_watched() {
    let Some(real) = Real::open(60, None) else {
        return;
    };
    let playing = real.press_play(&dune());
    real.wait_for(1, 1.0);
    real.tell(json!(["set_property", "pause", true]));
    // Between two pictures: mpv tells this spot, and then that of the picture it shows.
    real.tell(json!(["seek", 58.03, "absolute+exact"]));
    real.wait_for(1, 58.0);
    thread::sleep(Duration::from_millis(300));
    real.tell(json!(["stop"]));
    real.answer(&playing).unwrap();
    let at = real.place(&dune())["at"].as_f64().unwrap();
    assert!((1.0..10.0).contains(&at), "{at}");
}

/// The one freeze in the Field Notes of a film that has nothing from its 20th second on for a while, after a jump.
fn freeze_after_a_jump_to(to: f64) -> Option<(f64, f64)> {
    let real = Real::open(60, Some(Trouble::Silent(20)))?;
    let playing = real.press_play(&dune());
    // Only once it plays on does a jump count.
    real.wait_for(1, 0.5);
    real.jump(1, to);
    real.wait_for(1, to.max(20.0) + 1.0);
    real.tell(json!(["stop"]));
    real.answer(&playing).unwrap();

    let notes = fs::read_to_string(real.window.folder().join("field-notes.jsonl")).unwrap();
    let showing: Value = serde_json::from_str(notes.lines().next().unwrap()).unwrap();
    assert!(showing["mpv"].as_str().unwrap().starts_with("mpv "));
    assert_eq!(showing["jumps"], 1, "{showing}");
    assert_eq!(showing["freezes"].as_array().unwrap().len(), 1, "{showing}");
    let freeze = &showing["freezes"][0];
    Some((freeze["at"].as_f64()?, freeze["seconds"].as_f64()?))
}

#[test]
fn a_film_that_has_nothing_left_to_show_is_a_freeze_in_the_field_notes() {
    let Some((at, seconds)) = freeze_after_a_jump_to(19.0) else {
        return;
    };
    assert!((19.5..20.5).contains(&at), "{at}");
    assert!((1.0..6.0).contains(&seconds), "{seconds}");
}

#[test]
fn a_jump_to_where_nothing_comes_from_is_a_freeze_in_the_field_notes() {
    let Some((at, seconds)) = freeze_after_a_jump_to(40.0) else {
        return;
    };
    assert!((39.5..40.5).contains(&at), "{at}");
    assert!((1.0..6.0).contains(&seconds), "{seconds}");
}
