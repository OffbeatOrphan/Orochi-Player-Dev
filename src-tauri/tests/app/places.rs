//! What is kept of what the viewer watched, through the commands and in the file beside the settings.

use std::fs;
use std::path::Path;
use std::process::Command;

use serde_json::{Value, json};

use crate::play::{dune, first_episode, seasons, server, severance};
use crate::stand_in::Window;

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
