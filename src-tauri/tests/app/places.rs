//! What is kept of what the viewer watched, through the commands and in the file beside the settings.

use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::process::Command;
use std::thread;
use std::time::Duration;

use rusqlite::Connection;
use serde_json::{Value, json};

use crate::play::{dune, first_episode, seasons, server, severance, wait_until};
use crate::stand_in::{KEY, LINK_PATH, Window};
use crate::title_page;

const CANNOT_SAVE: &str =
    "Orochi Player can't save where you stop. Check that your disk is not full.";

/// Runs SQL on the file from outside the app, and answers the rows of its last statement.
fn sql(folder: &Path, text: &str) -> Value {
    let script = "import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1], isolation_level=None)
rows = [db.execute(one).fetchall() for one in sys.argv[2].split(';') if one.strip()]
print(json.dumps(rows[-1]))";
    let output = Command::new("python3")
        .args(["-I", "-c", script])
        .arg(folder.join("places.sqlite"))
        .arg(text)
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    serde_json::from_slice(&output.stdout).unwrap()
}

fn problem(answer: Result<Value, Value>) -> String {
    answer.unwrap_err()["problem"].as_str().unwrap().to_owned()
}

#[test]
fn a_jump_near_the_end_counts_as_watched_only_when_the_video_got_there() {
    let window = Window::open_ready(&server());
    let play = |at: Value| {
        window.mpv(json!({ "length": 9000.0, "at": [4000.0], "then": "close" }));
        window.call("play", dune()).unwrap();
        window.mpv(json!({ "length": 9000.0, "at": at, "then": "eof" }));
        let answer = window.call("play", dune());
        (answer, window.call("place", dune()).unwrap())
    };
    let (answer, place) = play(json!([4100.0, { "jump": 8700.0 }]));
    assert!(problem(answer).contains("stopped working"));
    assert_eq!(place["at"], 4100.0);

    for watched in [
        json!([4100.0, { "jump": 8700.0 }, 8700.1]),
        json!([4100.0, { "jump": 9000.0 }]),
    ] {
        let (answer, place) = play(watched);
        answer.unwrap();
        assert_eq!(place, Value::Null);
    }
}

#[test]
fn a_jump_counts_once_the_video_plays_on_from_there() {
    let window = Window::open_ready(&server());
    let play = |at: Value, then: &str| {
        window.mpv(json!({ "length": 9000.0, "at": [4000.0], "then": "close" }));
        window.call("play", dune()).unwrap();
        window.mpv(json!({ "length": 9000.0, "at": at, "then": then }));
        let answer = window.call("play", dune());
        (answer, window.call("place", dune()).unwrap()["at"].clone())
    };
    let late = json!({ "jump": 8700.0, "picture": 8700.01 });
    let (answer, at) = play(json!([4100.0, "pause", late]), "close");
    answer.unwrap();
    assert_eq!(at, 4100.0);
    let (_, at) = play(json!([4100.0, "pause", late, 8700.05]), "close");
    assert_eq!(at, Value::Null);

    // The copy stops at 4500 seconds, which is the last picture there is.
    let past_what_there_is = json!({ "jump": 8000.0, "picture": 4500.0 });
    for (at, then) in [
        (json!([4100.0, "pause", past_what_there_is]), "close"),
        (json!([4100.0, "pause", past_what_there_is]), "eof"),
        (json!([4100.0, past_what_there_is]), "eof"),
    ] {
        let (answer, at) = play(at, then);
        assert_eq!(answer.is_err(), then == "eof");
        assert_eq!(at, 4100.0);
    }
}

#[test]
fn a_video_that_breaks_before_its_first_picture_changes_no_place() {
    let window = Window::open_ready(&server());
    let broken = json!({ "length": 9000.0, "at": [], "then": "error" });
    window.mpv(broken.clone());
    let answer = window.call("play", dune());
    assert!(problem(answer).contains("stopped working"));
    assert_eq!(window.call("place", dune()).unwrap(), Value::Null);

    // A script of the viewer's loads it anew.
    window.mpv(json!({ "length": 9000.0, "at": [4000.0], "then": "reload", "reload": broken }));
    let answer = window.call("play", dune());
    assert!(problem(answer).contains("stopped working"));
    assert_eq!(window.call("place", dune()).unwrap()["at"], 4000.0);
}

#[test]
fn a_place_is_kept_in_a_form_of_its_own_and_when_it_was_watched_stays() {
    let window = Window::open_ready(&seasons());
    let row = |at: f64| {
        window.mpv(json!({ "length": 3000.0, "at": [at], "then": "close" }));
        window.call("play", first_episode()).unwrap();
        let rows = sql(
            &window.folder(),
            "SELECT kind, tmdb, season, episode, place, length, changed, watched FROM places",
        );
        assert_eq!(rows.as_array().unwrap().len(), 1);
        rows[0].clone()
    };
    let started = row(600.0);
    let changed = &started[6];
    assert!(changed.as_u64().unwrap() > 1_700_000_000_000);
    assert_eq!(
        started,
        json!(["series", 1, 1, 1, 600.0, 3000.0, changed, null])
    );
    let watched = row(2999.0);
    let when = &watched[7];
    assert!(when.as_u64() > changed.as_u64());
    assert_eq!(watched, json!(["series", 1, 1, 1, null, null, when, when]));
    let again = row(700.0);
    assert_eq!(
        again,
        json!(["series", 1, 1, 1, 700.0, 3000.0, again[6], when])
    );
    assert_eq!(sql(&window.folder(), "PRAGMA user_version"), json!([[1]]));
}

/// The file as Alpha 0.0.1 made it.
const OLD: &str = "CREATE TABLE places (name TEXT PRIMARY KEY, at REAL NOT NULL, length REAL NOT NULL, saved INTEGER NOT NULL DEFAULT (unixepoch()));
    INSERT INTO places VALUES('Movie:1',4000.5,9000.0,1798639071);
    INSERT INTO places VALUES('Series:1:2:3',600.0,3000.0,1798639072)";

#[test]
fn places_saved_in_the_old_form_are_brought_over_once() {
    let home = tempfile::tempdir().unwrap();
    let folder = home.path().join("settings");
    fs::create_dir(&folder).unwrap();
    sql(&folder, OLD);
    let server = server();
    let window = Window::open_folder(folder.clone(), &server);
    assert_eq!(
        window.call("place", dune()).unwrap(),
        json!({ "at": 4000.5, "of": 9000.0 })
    );
    assert_eq!(
        window.call("place", severance()).unwrap(),
        json!({ "at": 600.0, "of": 3000.0 })
    );
    // The time each was saved comes along: the newest episode is known by it.
    let rows = sql(&folder, "SELECT changed, watched FROM places ORDER BY kind");
    assert_eq!(
        rows,
        json!([[1_798_639_071_000_u64, null], [1_798_639_072_000_u64, null]])
    );

    sql(
        &folder,
        "UPDATE places SET place = 5000 WHERE kind = 'movie'",
    );
    let window = window.reopen(&server);
    assert_eq!(window.call("place", dune()).unwrap()["at"], 5000.0);
}

#[test]
fn a_second_copy_of_the_app_waits_while_the_first_makes_the_databases_ready() {
    let home = tempfile::tempdir().unwrap();
    let folder = home.path().join("settings");
    fs::create_dir(&folder).unwrap();
    sql(&folder, OLD);
    let server = title_page::server();
    thread::scope(|scope| {
        for file in ["places.sqlite", "saved.sqlite"] {
            let first = Connection::open(folder.join(file)).unwrap();
            first.execute_batch("BEGIN IMMEDIATE").unwrap();
            scope.spawn(move || {
                thread::sleep(Duration::from_millis(300));
                drop(first);
            });
        }
        let second = Window::open_folder(folder.clone(), &server);
        assert_eq!(second.call("place", dune()).unwrap()["at"], 4000.5);
        let input = json!({ "installLink": server.url(LINK_PATH), "tmdbKey": KEY });
        second
            .call("save_setup", json!({ "input": input }))
            .unwrap();
        let movie = json!({ "kind": "movie", "id": 1 });
        second.call("title_page", movie.clone()).unwrap();
        let later = Window::open_folder(folder.clone(), &server);
        assert_ne!(later.call("saved_title_page", movie).unwrap(), Value::Null);
    });
}

#[test]
fn a_place_that_cannot_be_saved_is_said_over_the_video_once_and_playing_goes_on() {
    let server = server();
    let spoiled_before_it_opens = || {
        let window = Window::open_ready(&server);
        let file = window.folder().join("places.sqlite");
        // Links are refused.
        fs::remove_file(&file).unwrap();
        symlink("elsewhere", file).unwrap();
        window.reopen(&server)
    };
    let spoiled_while_open = || {
        let window = Window::open_ready(&server);
        sql(&window.folder(), "ALTER TABLE places RENAME TO gone");
        window
    };
    for window in [spoiled_before_it_opens(), spoiled_while_open()] {
        window
            .mpv(json!({ "length": 9000.0, "at": [10.0, "pause", 20.0, "pause"], "then": "stay" }));
        let said = || {
            window
                .told()
                .iter()
                .filter(|told| told[1] == CANNOT_SAVE)
                .count()
        };
        thread::scope(|scope| {
            let caller = window.caller();
            let playing = scope.spawn(move || caller.call("play", dune()));
            wait_until(|| said() > 0);
            // Time for the second pause to say it again.
            thread::sleep(Duration::from_millis(200));
            window.close_app();
            playing.join().unwrap().unwrap();
        });
        assert_eq!(said(), 1);
    }
}

#[test]
fn a_series_opens_where_the_viewer_left_off() {
    let server = seasons();
    let season = "/3/tv/1/season/2?api_key=secretkey";
    server.answer(season, 200, r#"{"episodes":[{"episode_number":1}]}"#);
    let window = Window::open_ready(&server);
    let left_off = || window.call("left_off", json!({ "id": 1 })).unwrap();
    let watch = |season: u32, number: u32, at: f64| {
        let mut choice = first_episode();
        choice["choice"]["episode"] = json!({ "season": season, "number": number });
        window.mpv(json!({ "length": 3000.0, "at": [at], "then": "close" }));
        window.call("play", choice).unwrap();
    };
    assert_eq!(left_off(), Value::Null);
    watch(2, 1, 600.0);
    watch(1, 2, 700.0);
    assert_eq!(left_off(), json!({ "season": 1, "number": 2 }));
    // Its season ends with it.
    watch(1, 2, 2999.0);
    assert_eq!(left_off(), json!({ "season": 2, "number": 1 }));
    // Nothing comes after it, until there is a new episode.
    watch(2, 1, 2999.0);
    assert_eq!(left_off(), json!({ "season": 2, "number": 1 }));
    let more = r#"{"episodes":[{"episode_number":1},{"episode_number":2}]}"#;
    server.answer(season, 200, more);
    assert_eq!(left_off(), json!({ "season": 2, "number": 2 }));
}

#[test]
fn where_a_series_opens_is_known_without_tmdb_and_a_season_that_failed_is_asked_for_once() {
    let server = seasons();
    let first_season = "/3/tv/1/season/1?api_key=secretkey";
    let episodes = r#"{"episodes":[{"episode_number":1},{"episode_number":2}]}"#;
    server.answer(first_season, 500, "");
    let window = Window::open_ready(&server);
    let ask = |command: &str| window.call(command, json!({ "id": 1 })).unwrap();
    assert_eq!(ask("saved_left_off"), Value::Null);
    let mut last = first_episode();
    last["choice"]["episode"]["number"] = json!(2);
    window.mpv(json!({ "length": 3000.0, "at": [2999.0], "then": "close" }));
    window.call("play", last).unwrap();
    // A later season that is known says nothing of what is left of this one.
    let second_season = json!({ "id": 1, "season": 2 });
    window.call("season", second_season).unwrap();

    let saved = |episode: Value| {
        let before = server.request_count();
        assert_eq!(ask("saved_left_off"), episode);
        assert_eq!(server.request_count(), before);
    };
    let (this, next) = (
        json!({ "season": 1, "number": 2 }),
        json!({ "season": 2, "number": 1 }),
    );
    saved(this.clone());
    let before = server.times_asked(first_season);
    assert_eq!(ask("left_off"), this);
    assert_eq!(server.times_asked(first_season), before + 1);

    server.answer(first_season, 200, episodes);
    assert_eq!(ask("left_off"), next);
    saved(next);
}
