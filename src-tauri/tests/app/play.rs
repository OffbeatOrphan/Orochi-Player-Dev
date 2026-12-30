use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::stand_in::{KAIJU, KEY, LINK_PATH, StandIn, Window, working};

const EXTRAS: &str =
    "append_to_response=external_ids%2Cimages&include_image_language=en%2Cnull&api_key=secretkey";
const LIST: &str = "/stremio/secret-link/stream/movie/tt1160419.json";
const ENTRY: &str = "/stremio/secret-link/play/stream/play-entry?t=a";
const LATER: &str = "/stremio/secret-link/play/stream/play-entry?t=b";
const VIDEO: &str = "/stremio/secret-link/play/v?path=x";

/// Codename: Kaiju finds a copy after sending the asker round once.
pub fn server() -> StandIn {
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

pub fn dune() -> Value {
    json!({ "choice": { "kind": "movie", "id": 1, "name": "Dune", "episode": null } })
}

pub fn severance() -> Value {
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
fn only_the_address_of_the_link_is_asked_whatever_address_kaiju_names() {
    let server = server();
    let other = StandIn::start();
    let list = json!({ "streams": [{ "url": other.url(ENTRY) }] });
    server.answer(LIST, 200, &list.to_string());
    server.redirect(ENTRY, 302, &other.url(LATER));
    server.redirect(LATER, 302, &other.url(VIDEO));
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    window.call("play", dune()).unwrap();
    assert!(
        window
            .told()
            .contains(&json!(["loadfile", server.url(VIDEO)]))
    );
    assert_eq!(other.request_count(), 0);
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
        json!({ "at": [8999.0], "then": "eof" }),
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
    assert_eq!(both[0], Ok(dune()["choice"].clone()));
    assert!(
        both[1].as_ref().unwrap_err()["problem"]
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
fn closing_the_app_saves_the_place_at_once_and_closes_mpv() {
    let window = Window::open_ready(&server());
    window
        .mpv(json!({ "length": 9000.0, "at": [10.0, 700.0], "then": "stay", "ignore_quit": true }));
    thread::scope(|scope| {
        let caller = window.caller();
        let playing = scope.spawn(move || caller.call("play", dune()));
        wait_until(|| window.told().iter().any(|told| told[0] == "loadfile"));
        thread::sleep(Duration::from_millis(200));
        assert_eq!(window.call("place", dune()).unwrap(), Value::Null);
        let closer = window.caller();
        let closing = scope.spawn(move || closer.close_app());
        // `mpv` does not listen, so the app waits 2 seconds for it. The place is there long before.
        thread::sleep(Duration::from_millis(500));
        assert!(!closing.is_finished());
        assert_eq!(window.call("place", dune()).unwrap()["at"], 700.0);
        closing.join().unwrap();
        playing.join().unwrap().unwrap();
    });
    assert!(window.told().contains(&json!(["quit"])));
}

#[test]
fn a_pause_saves_the_place_at_once_and_a_playing_video_every_few_seconds() {
    for (then, seconds) in [("pause", 0.0), ("stay", 5.2)] {
        let window = Window::open_ready(&server());
        window.mpv(json!({ "length": 9000.0, "at": [10.0, 700.0], "then": then, "seconds_between": seconds }));
        thread::scope(|scope| {
            let caller = window.caller();
            let playing = scope.spawn(move || caller.call("play", dune()));
            wait_until(|| window.call("place", dune()).unwrap()["at"] == 700.0);
            window.close_app();
            playing.join().unwrap().unwrap();
        });
    }
}

pub fn wait_until(done: impl Fn() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < Duration::from_secs(15), "it never came");
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn closing_mpv_while_it_still_looks_is_no_problem() {
    let server = server();
    let window = Window::open_ready(&server);
    window.mpv(json!({ "closed_while_waiting": true }));
    server.slow_down(Duration::from_millis(500));
    assert_eq!(window.call("play", dune()), Ok(dune()["choice"].clone()));
}

#[test]
fn what_goes_wrong_is_said_without_the_link_and_mpv_closes() {
    let server = server();
    let window = Window::open_ready(&server);
    let plan = json!({ "length": 9000.0, "at": [], "then": "error" });
    let says = |words: &str| {
        let problem = window.call("play", dune()).unwrap_err()["problem"].clone();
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

    server.answer(LIST, 200, r#"{"streams":[]}"#);
    let problem = window.call("sources", dune()).unwrap_err();
    assert!(problem.as_str().unwrap().contains("found nothing to play"));

    // The list was another title's, so its numbers mean nothing here.
    let mut other = severance();
    other["source"] = json!(1);
    let problem = window.call("play", other).unwrap_err()["problem"].clone();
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

fn loaded(window: &Window) -> usize {
    window
        .told()
        .iter()
        .filter(|told| told[0] == "loadfile")
        .count()
}

#[test]
fn a_copy_that_breaks_is_said_so_and_the_place_stays() {
    let server = server();
    let window = Window::open_ready(&server);
    for (press, how) in [(1, "eof"), (2, "error")] {
        window.mpv(json!({ "length": 9000.0, "at": [10.0, 4000.0], "then": how }));
        let problem = window.call("play", dune()).unwrap_err()["problem"].clone();
        assert!(problem.as_str().unwrap().contains("stopped working"));
        // No other copy by itself. The next press asks for a new list.
        assert_eq!(loaded(&window), press);
        assert_eq!(server.times_asked(LIST), press);
        assert_eq!(window.told().last(), Some(&json!(["quit"])));
        assert_eq!(window.call("place", dune()).unwrap()["at"], 4000.0);
    }
}

#[test]
fn a_broken_copy_never_passes_for_a_watched_one() {
    let window = Window::open_ready(&server());
    window.mpv(json!({ "length": 5400.0, "at": [2700.0], "then": "close" }));
    window.call("play", dune()).unwrap();
    for broken in [
        json!({ "length": 120.0, "at": [], "then": "error" }),
        // `mpv` starts a piece that ends before the saved place at its own end.
        json!({ "length": 2.0, "at": [2.0], "then": "error" }),
        json!({ "length": 2.0, "at": [2.0], "then": "eof" }),
        json!({ "length": 3000.0, "at": [2990.0], "then": "eof" }),
        json!({ "length": 4500.0, "at": [4500.0], "then": "error" }),
        json!({ "length": 0.0, "at": [0.0], "then": "error" }),
        json!({ "length": 0.0, "at": [0.0], "then": "eof" }),
    ] {
        window.mpv(broken);
        let problem = window.call("play", dune()).unwrap_err()["problem"].clone();
        assert!(problem.as_str().unwrap().contains("stopped working"));
        assert_eq!(window.call("place", dune()).unwrap()["at"], 2700.0);
    }
}

#[test]
fn stopping_the_video_saves_the_place_and_closes_mpv() {
    let window = Window::open_ready(&server());
    window.mpv(json!({ "length": 9000.0, "at": [10.0, 700.0], "then": "stop" }));
    window.call("play", dune()).unwrap();
    assert_eq!(window.call("place", dune()).unwrap()["at"], 700.0);
}

#[test]
fn a_script_that_loads_the_video_anew_does_not_end_the_series() {
    let server = seasons();
    let window = Window::open_ready(&server);
    window
        .call("title_page", json!({ "kind": "series", "id": 1 }))
        .unwrap();
    let again = json!({ "length": 3000.0, "at": [2990.0], "then": "eof" });
    window.mpv(json!({ "length": 3000.0, "at": [2800.0], "then": "reload", "reload": again }));
    let last = window.call("play", first_episode()).unwrap();
    assert_eq!(last["episode"], json!({ "season": 2, "number": 1 }));
}

#[test]
fn a_broken_copy_of_something_never_started_is_no_watched_one() {
    let window = Window::open_ready(&server());
    window.mpv(json!({ "length": 2.0, "at": [2.0], "then": "error" }));
    let problem = window.call("play", dune()).unwrap_err()["problem"].clone();
    assert!(problem.as_str().unwrap().contains("stopped working"));
}

#[test]
fn a_new_install_link_leaves_no_list_of_the_old_one() {
    let server = server();
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    window.call("prepare", dune()).unwrap();

    server.answer("/stremio/new-secret/manifest.json", 200, KAIJU);
    let entry = "/stremio/new-secret/play/stream/play-entry?t=a";
    let video = server.url("/stremio/new-secret/play/v?path=x");
    let list = json!({ "streams": [{ "url": server.url(entry) }] });
    server.answer(
        "/stremio/new-secret/stream/movie/tt1160419.json",
        200,
        &list.to_string(),
    );
    server.redirect(entry, 302, &video);
    let link = server.url("/stremio/new-secret/manifest.json");
    window
        .call(
            "save_setup",
            json!({ "input": { "installLink": link, "tmdbKey": KEY } }),
        )
        .unwrap();
    window.call("play", dune()).unwrap();
    assert!(window.told().contains(&json!(["loadfile", video])));
}

#[test]
fn a_slow_answer_to_the_old_install_link_holds_up_and_replaces_nothing() {
    let old = server();
    let window = Window::open_ready(&old);
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    let slow = old.hold(LIST);
    thread::scope(|scope| {
        let caller = window.caller();
        let preparing = scope.spawn(move || caller.call("prepare", dune()));
        slow.wait_arrived();

        let new = server();
        let input = json!({ "installLink": new.url(LINK_PATH), "tmdbKey": KEY });
        window
            .call("save_setup", json!({ "input": input }))
            .unwrap();
        window.call("play", dune()).unwrap();
        assert_eq!(loaded(&window), 1);

        slow.release();
        preparing.join().unwrap().unwrap();
        window.call("play", dune()).unwrap();
        let from_new = json!(["loadfile", new.url(VIDEO)]);
        let told = window.told();
        assert_eq!(told.iter().filter(|line| **line == from_new).count(), 2);
        // The list of the new link was kept, not asked for again.
        assert_eq!(new.times_asked(LIST), 1);
    });
}

#[test]
fn a_slow_older_list_does_not_change_which_copy_the_viewer_picks() {
    let server = server();
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    let slow = server.hold(LIST);
    thread::scope(|scope| {
        let caller = window.caller();
        let preparing = scope.spawn(move || caller.call("prepare", dune()));
        slow.wait_arrived();

        // Saved again with the same install link, and Sources shows a newer list with another first copy.
        let input = json!({ "installLink": "", "tmdbKey": "" });
        window
            .call("save_setup", json!({ "input": input }))
            .unwrap();
        let newer = "/stremio/secret-link/play/v?path=newer";
        let list = json!({ "streams": [{ "url": server.url(newer) }] });
        let older = json!({ "streams": [{ "url": server.url(ENTRY) }] });
        server.answer(LIST, 200, &list.to_string());
        window.call("sources", dune()).unwrap();

        server.answer(LIST, 200, &older.to_string());
        slow.release();
        preparing.join().unwrap().unwrap();
        let mut first = dune();
        first["source"] = json!(0);
        window.call("play", first).unwrap();
        let picked = json!(["loadfile", server.url(newer)]);
        assert!(window.told().contains(&picked), "{:?}", window.told());
    });
}

#[test]
fn a_shorter_copy_that_ends_before_the_saved_place_counts_as_watched() {
    let window = Window::open_ready(&server());
    window.mpv(json!({ "length": 9300.0, "at": [8700.0], "then": "close" }));
    window.call("play", dune()).unwrap();
    assert_eq!(window.call("place", dune()).unwrap()["at"], 8700.0);
    window.mpv(json!({ "length": 8650.0, "at": [], "then": "eof" }));
    window.call("play", dune()).unwrap();
    assert_eq!(window.call("place", dune()).unwrap(), Value::Null);
}

#[test]
fn copies_ruled_out_by_the_viewers_own_answers_are_said_so() {
    let server = server();
    let entry = server.url("/stremio/secret-link/play/stream/never-plays");
    let list = json!({ "streams": [{ "name": "Nothing to play", "url": entry }] });
    server.answer(LIST, 200, &list.to_string());
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 1.0, "at": [], "then": "eof" }));
    let problem = window.call("play", dune()).unwrap_err()["problem"].clone();
    assert!(problem.as_str().unwrap().contains("Biomes"), "{problem}");
    assert_eq!(loaded(&window), 0);
    let problem = window.call("sources", dune()).unwrap_err();
    assert!(problem.as_str().unwrap().contains("Biomes"), "{problem}");
}

#[test]
fn what_the_list_already_says_is_told_without_opening_a_window() {
    let server = server();
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    let says = |choice: Value, words: &str| {
        let problem = window.call("play", choice).unwrap_err()["problem"].clone();
        assert!(problem.as_str().unwrap().contains(words), "{problem}");
        assert_eq!(window.told(), Vec::<Value>::new(), "{words}");
    };
    let mut second = dune();
    second["source"] = json!(1);
    says(second, "Open Sources again");

    server.answer(LIST, 200, r#"{"streams":[]}"#);
    window.call("prepare", dune()).unwrap();
    says(dune(), "found nothing to play");

    let entry = server.url("/stremio/secret-link/play/stream/never-plays");
    let list = json!({ "streams": [{ "url": entry }] });
    server.answer(LIST, 200, &list.to_string());
    window.call("prepare", dune()).unwrap();
    says(dune(), "Biomes");

    // The next press asks for a new list.
    let list = json!({ "streams": [{ "url": server.url(ENTRY) }] });
    server.answer(LIST, 200, &list.to_string());
    window.call("play", dune()).unwrap();
    assert_eq!(loaded(&window), 1);
}

#[test]
fn the_app_says_its_name() {
    let server = server();
    let window = Window::open_ready(&server);
    window.call("sources", dune()).unwrap();
    assert!(server.asked(LIST, "user-agent: Orochi Player/"));
}

/// Severance with two episodes in its first season and one in its second. Each plays from an address of its own.
pub fn seasons() -> StandIn {
    let server = server();
    let page = r#"{"name":"Severance","seasons":[{"season_number":0,"name":"Specials"},{"season_number":1,"name":"1"},
        {"season_number":2,"name":"2"}],"external_ids":{"imdb_id":"tt11280740"}}"#;
    server.answer(&format!("/3/tv/1?{EXTRAS}"), 200, page);
    server.answer(
        "/3/tv/1/season/1?api_key=secretkey",
        200,
        r#"{"episodes":[{"episode_number":1},{"episode_number":2}]}"#,
    );
    server.answer(
        "/3/tv/1/season/2?api_key=secretkey",
        200,
        r#"{"episodes":[{"episode_number":1},{"episode_number":2}]}"#,
    );
    for episode in ["1:1", "1:2", "2:1"] {
        let entry = format!("/stremio/secret-link/play/stream/play-entry?t={episode}");
        let list = json!({ "streams": [{ "url": server.url(&entry) }] });
        server.answer(&list_of(episode), 200, &list.to_string());
        server.redirect(&entry, 302, &server.url(&format!("{VIDEO}{episode}")));
    }
    server.answer(&list_of("2:2"), 200, r#"{"streams":[]}"#);
    server
}

fn list_of(episode: &str) -> String {
    format!("/stremio/secret-link/stream/series/tt11280740:{episode}.json")
}

pub fn first_episode() -> Value {
    json!({ "choice": { "kind": "series", "id": 1, "name": "Severance", "episode": { "season": 1, "number": 1 } } })
}

#[test]
fn a_series_plays_on_into_its_next_season_in_the_same_window_until_nothing_is_left() {
    let server = seasons();
    let window = Window::open_ready(&server);
    window
        .call("title_page", json!({ "kind": "series", "id": 1 }))
        .unwrap();
    window.mpv(json!({ "length": 3000.0, "at": [10.0, 2999.0], "then": "eof" }));
    let last = window.call("play", first_episode()).unwrap();
    // The last one there is a list for, though TMDB names one more.
    assert_eq!(last["episode"], json!({ "season": 2, "number": 1 }));

    let told = window.told();
    let played: Vec<_> = told
        .iter()
        .filter(|told| told[0] == "loadfile")
        .map(|told| &told[1])
        .collect();
    let addresses =
        ["1:1", "1:2", "2:1"].map(|episode| json!(server.url(&format!("{VIDEO}{episode}"))));
    assert_eq!(played, addresses.iter().collect::<Vec<_>>());
    assert_eq!(
        told.iter()
            .filter(|line| line.get("started").is_some())
            .count(),
        1
    );
    assert!(told.contains(&json!([
        "set_property",
        "force-media-title",
        "Severance · S1 E2"
    ])));
}

#[test]
fn the_next_episode_is_prepared_near_the_end_and_not_before() {
    let server = seasons();
    for (at, asked) in [(1000.0, 0), (2900.0, 1)] {
        let window = Window::open_ready(&server);
        window
            .call("title_page", json!({ "kind": "series", "id": 1 }))
            .unwrap();
        window.mpv(json!({ "length": 3000.0, "at": [at], "then": "stay" }));
        thread::scope(|scope| {
            let caller = window.caller();
            let playing = scope.spawn(move || caller.call("play", first_episode()));
            if asked == 1 {
                wait_until(|| server.times_asked(&list_of("1:2")) == 1);
            } else {
                thread::sleep(Duration::from_millis(500));
            }
            window.close_app();
            playing.join().unwrap().unwrap();
        });
        assert_eq!(server.times_asked(&list_of("1:2")), asked);
    }
}

#[test]
fn a_problem_is_of_the_episode_that_has_it_after_a_series_went_on() {
    let server = seasons();
    server.answer(&list_of("1:2"), 500, "");
    let window = Window::open_ready(&server);
    window
        .call("title_page", json!({ "kind": "series", "id": 1 }))
        .unwrap();
    window.mpv(json!({ "length": 3000.0, "at": [2999.0], "then": "eof" }));
    let failed = window.call("play", first_episode()).unwrap_err();
    assert_eq!(
        failed["last"]["episode"],
        json!({ "season": 1, "number": 2 })
    );
    assert!(
        failed["problem"]
            .as_str()
            .unwrap()
            .contains("did not answer")
    );
}
