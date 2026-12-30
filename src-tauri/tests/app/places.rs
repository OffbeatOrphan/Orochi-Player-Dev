//! What is kept of what the viewer watched, through the commands and in the file beside the settings.

use serde_json::{Value, json};

use crate::play::{dune, server};
use crate::stand_in::Window;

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
