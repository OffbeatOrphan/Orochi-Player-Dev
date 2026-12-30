use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::stand_in::{StandIn, Window, working};

const EXTRAS: &str =
    "append_to_response=external_ids%2Cimages&include_image_language=en%2Cnull&api_key=secretkey";
const LIST: &str = "/stremio/secret-link/stream/movie/tt1160419.json";
const ENTRY: &str = "/stremio/secret-link/play/stream/play-entry?t=a";
const LATER: &str = "/stremio/secret-link/play/stream/play-entry?t=b";
const VIDEO: &str = "/stremio/secret-link/play/v?path=x";

/// Codename: Kaiju finds a copy after sending the asker round once.
fn server() -> StandIn {
    let server = working();
    server.answer(
        &format!("/3/movie/1?{EXTRAS}"),
        200,
        r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
    );
    server.answer(
        &format!("/3/tv/1?{EXTRAS}"),
        200,
        r#"{"name":"Severance","external_ids":{"imdb_id":null}}"#,
    );
    let list =
        json!({ "streams": [{ "url": server.url(ENTRY) }, { "url": server.url("/another") }] });
    server.answer(LIST, 200, &list.to_string());
    server.answer(
        "/stremio/secret-link/stream/series/tmdb:1:2:3.json",
        200,
        &list.to_string(),
    );
    server.redirect(ENTRY, 302, &server.url(LATER));
    server.redirect(LATER, 302, &server.url(VIDEO));
    server
}

fn dune() -> Value {
    json!({ "choice": { "kind": "movie", "id": 1, "name": "Dune", "episode": null } })
}

fn severance() -> Value {
    json!({ "choice": { "kind": "series", "id": 1, "name": "Severance", "episode": { "season": 2, "number": 3 } } })
}

#[test]
fn play_waits_for_a_video_and_the_place_is_there_after_a_restart() {
    let server = server();
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0, 4000.5], "then": "close" }));
    assert_eq!(window.call("place", dune()).unwrap(), Value::Null);
    window.call("play", dune()).unwrap();
    assert!(
        window
            .told()
            .contains(&json!(["loadfile", server.url(VIDEO)]))
    );

    let window = window.reopen(&server);
    assert_eq!(
        window.call("place", dune()).unwrap(),
        json!({ "at": 4000.5, "of": 9000.0 })
    );
    window.call("play", dune()).unwrap();
    assert!(
        window
            .told()
            .contains(&json!(["set_property", "start", "4000.500"]))
    );
}

#[test]
fn an_episode_is_asked_for_by_season_and_number_and_has_its_own_place() {
    let window = Window::open_ready(&server());
    window.mpv(json!({ "length": 3000.0, "at": [600.0], "then": "close" }));
    window.call("play", severance()).unwrap();
    assert_eq!(window.call("place", severance()).unwrap()["at"], 600.0);
    let mut next = severance();
    next["choice"]["episode"]["number"] = json!(4);
    assert_eq!(window.call("place", next).unwrap(), Value::Null);
}

#[test]
fn a_title_watched_to_the_end_or_into_its_credits_starts_over() {
    let window = Window::open_ready(&server());
    for end in [
        json!({ "at": [60.0], "then": "eof" }),
        json!({ "at": [8700.0], "then": "close" }),
    ] {
        window.mpv(json!({ "length": 9000.0, "at": [4000.0], "then": "close" }));
        window.call("play", dune()).unwrap();
        assert_ne!(window.call("place", dune()).unwrap(), Value::Null);
        window.mpv(json!({ "length": 9000.0, "at": end["at"], "then": end["then"] }));
        window.call("play", dune()).unwrap();
        assert_eq!(window.call("place", dune()).unwrap(), Value::Null);
    }
}

#[test]
fn only_one_mpv_opens_however_fast_play_is_pressed() {
    let server = server();
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    server.slow_down(Duration::from_millis(100));
    let mut both = window.call_twice("play", dune());
    both.sort_by_key(|answer| answer.is_err());
    assert_eq!(both[0], Ok(Value::Null));
    assert!(
        both[1]
            .as_ref()
            .unwrap_err()
            .as_str()
            .unwrap()
            .contains("already playing")
    );
    assert_eq!(
        window
            .told()
            .iter()
            .filter(|line| line.get("started").is_some())
            .count(),
        1
    );
}

#[test]
fn closing_the_app_saves_the_place_and_closes_mpv() {
    let server = server();
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0, 700.0], "then": "pause" }));
    thread::scope(|scope| {
        let caller = window.caller();
        let playing = scope.spawn(move || caller.call("play", dune()));
        let start = Instant::now();
        while window.call("place", dune()).unwrap() == Value::Null {
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "a pause saves the place"
            );
            thread::sleep(Duration::from_millis(20));
        }
        window.close_app();
        playing.join().unwrap().unwrap();
    });
    assert!(window.told().contains(&json!(["quit"])));
    assert_eq!(window.call("place", dune()).unwrap()["at"], 700.0);
}

#[test]
fn closing_mpv_while_it_still_looks_is_no_problem() {
    let server = server();
    let window = Window::open_ready(&server);
    window.mpv(json!({ "closed_while_waiting": true }));
    server.slow_down(Duration::from_millis(500));
    assert_eq!(window.call("play", dune()), Ok(Value::Null));
}

#[test]
fn what_goes_wrong_is_said_without_the_link_and_mpv_closes() {
    let server = server();
    let window = Window::open_ready(&server);
    let plan = json!({ "length": 9000.0, "at": [], "then": "error" });
    let says = |words: &str| {
        let problem = window.call("play", dune()).unwrap_err();
        assert!(problem.as_str().unwrap().contains(words), "{problem}");
        assert!(!problem.to_string().contains("secret"), "{problem}");
    };
    says("mpv is not installed");
    window.mpv(plan);
    says("The video stopped working");
    // What the entry serves itself is the video that says why nothing plays.
    server.answer(LATER, 200, "a video of three hours");
    says("no copy that plays");
    server.redirect(LATER, 302, "http://127.0.0.1:1/play/v");
    says("no copy that plays");
    server.answer(LIST, 200, r#"{"streams":[]}"#);
    says("found nothing to play");
    server.answer(LIST, 404, "");
    says("does not know this link");
    server.answer(LIST, 500, "");
    says("did not answer");
    assert_eq!(window.told().last(), Some(&json!(["quit"])));
    assert_eq!(window.call("place", dune()).unwrap(), Value::Null);
}

#[test]
fn the_link_is_never_among_the_words_mpv_is_started_with() {
    let window = Window::open_ready(&server());
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    window.call("play", dune()).unwrap();
    let started = window.told()[0].to_string();
    assert!(started.contains("--force-media-title=Dune"), "{started}");
    assert!(!started.contains("secret"), "{started}");
}

#[test]
fn a_source_chosen_from_the_list_plays_and_keeps_the_same_place() {
    let server = server();
    let entry = "/stremio/secret-link/play/stream/big?t=c";
    let video = "/stremio/secret-link/play/v?path=big";
    let list = json!({ "streams": [
        { "name": "Pulse Hunt", "title": "The first that plays", "url": server.url(ENTRY) },
        { "name": "4K", "title": "Remux\n80 GB", "url": server.url(entry) }
    ] });
    server.answer(LIST, 200, &list.to_string());
    server.redirect(entry, 302, &server.url(video));
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [500.0], "then": "close" }));

    let listed = window.call("sources", dune()).unwrap();
    let shown = json!([
        { "name": "Pulse Hunt", "details": "The first that plays" }, { "name": "4K", "details": "Remux\n80 GB" }
    ]);
    assert_eq!(listed, shown);
    let mut second = dune();
    second["source"] = json!(1);
    window.call("play", second).unwrap();
    assert!(
        window
            .told()
            .contains(&json!(["loadfile", server.url(video)]))
    );
    assert_eq!(window.call("place", dune()).unwrap()["at"], 500.0);

    // The list was another title's, so its numbers mean nothing here.
    let mut other = severance();
    other["source"] = json!(1);
    let problem = window.call("play", other).unwrap_err();
    assert!(problem.as_str().unwrap().contains("Open Sources again"));
}

#[test]
fn a_title_prepared_when_its_page_opened_plays_without_asking_for_the_list_again() {
    let server = server();
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    window.call("prepare", dune()).unwrap();
    assert_eq!(server.times_asked(LIST), 1);
    window.call("play", dune()).unwrap();
    assert_eq!(server.times_asked(LIST), 1);
    assert_eq!(server.times_asked(ENTRY), 1);
}

#[test]
fn a_play_that_failed_asks_for_a_new_list_next_time() {
    let server = server();
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    window.call("prepare", dune()).unwrap();
    server.answer(ENTRY, 200, "a video of three hours");
    window.call("play", dune()).unwrap_err();
    server.redirect(ENTRY, 302, &server.url(VIDEO));
    window.call("play", dune()).unwrap();
    assert_eq!(server.times_asked(LIST), 2);
}
