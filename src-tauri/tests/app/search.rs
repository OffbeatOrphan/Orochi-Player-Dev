use std::time::Duration;

use serde_json::{Value, json};

use crate::stand_in::{Window, working};

const DUNE: &str = "/3/search/multi?query=dune&include_adult=false&api_key=secretkey";
const CHECK: &str = "/3/configuration?api_key=secretkey";
const ANSWER: &str = r#"{"results":[
    {"id":1,"media_type":"movie","title":"Dune","release_date":"2021-09-15","poster_path":"/dune.jpg"},
    {"id":2,"media_type":"person","name":"June Dune"},
    {"id":3,"media_type":"tv","name":"Dune: Prophecy","first_air_date":"2024-11-17","poster_path":null},
    {"id":4,"media_type":"movie","title":"Dune Four","release_date":""}]}"#;

fn dune(command: &str, window: &Window) -> Result<Value, Value> {
    window.call(command, json!({ "words": " Dune " }))
}

fn found() -> Value {
    json!([
        { "kind": "movie", "id": 1, "name": "Dune", "year": "2021", "poster": "https://image.tmdb.org/t/p/w342/dune.jpg" },
        { "kind": "series", "id": 3, "name": "Dune: Prophecy", "year": "2024", "poster": null },
        { "kind": "movie", "id": 4, "name": "Dune Four", "year": null, "poster": null }
    ])
}

#[test]
fn a_search_finds_movies_and_series_and_leaves_people_out() {
    let server = working();
    server.answer(DUNE, 200, ANSWER);
    let window = Window::open_ready(&server);
    assert_eq!(dune("search", &window).unwrap(), found());
}

#[test]
fn a_search_made_before_is_there_at_once_after_a_restart() {
    let server = working();
    server.answer(DUNE, 200, ANSWER);
    let window = Window::open_ready(&server);
    assert_eq!(dune("saved_search", &window).unwrap(), Value::Null);
    dune("search", &window).unwrap();
    let window = window.reopen(&server);
    assert_eq!(dune("saved_search", &window).unwrap(), found());
    assert_eq!(server.times_asked(DUNE), 1);
}

#[test]
fn the_same_search_twice_at_once_is_fetched_once() {
    let server = working();
    server.answer(DUNE, 200, ANSWER);
    let window = Window::open_ready(&server);
    server.slow_down(Duration::from_millis(300));
    let both = window.call_twice("search", json!({ "words": "dune" }));
    assert_eq!(both, [Ok(found()), Ok(found())]);
    assert_eq!(server.times_asked(DUNE), 1);
}

#[test]
fn a_set_up_app_connects_to_tmdb_before_the_first_search() {
    let server = working();
    let window = Window::open_ready(&server);
    let before = server.times_asked(CHECK);
    window.call("warm_up", json!({})).unwrap();
    assert_eq!(server.times_asked(CHECK), before + 1);

    let new = Window::open(&server);
    new.call("warm_up", json!({})).unwrap();
    assert_eq!(server.times_asked(CHECK), before + 1);
}

#[test]
fn a_search_that_fails_says_why_and_can_be_made_again() {
    let server = working();
    let window = Window::open_ready(&server);
    for (status, says) in [(401, "does not accept this key"), (500, "did not answer")] {
        server.answer(DUNE, status, "");
        let problem = dune("search", &window).unwrap_err();
        assert!(problem.as_str().unwrap().contains(says), "{problem}");
    }
    server.answer(DUNE, 200, ANSWER);
    assert_eq!(dune("search", &window).unwrap(), found());
}
