//! What the app's own log says of a showing and of a problem, read back from its file.

use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::Path;
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};

use crate::play::{dune, first_episode, seasons, server, severance, wait_until};
use crate::stand_in::{KEY, LINK_PATH, Window, working};

const LIST: &str = "/stremio/secret-link/stream/movie/tt1160419.json";
const ENTRY: &str = "/stremio/secret-link/play/stream/play-entry?t=a";
const LATER: &str = "/stremio/secret-link/play/stream/play-entry?t=b";

/// Every line of a file, and each of them is whole.
fn lines(folder: &Path, file: &str) -> Vec<Value> {
    let text = fs::read_to_string(folder.join(file)).unwrap_or_default();
    assert!(text.is_empty() || text.ends_with('\n'));
    text.lines()
        .map(|line| {
            assert!(line.starts_with(r#"{"note":""#), "{line}");
            serde_json::from_str(line).unwrap()
        })
        .collect()
}

fn notes(window: &Window) -> Vec<Value> {
    lines(&window.folder(), "field-notes.jsonl")
}

/// The events that `mpv` told, or the answers of Codename: Kaiju, in order.
fn told<'a>(events: &'a Value, by: &str) -> Vec<&'a Value> {
    let events = events["events"].as_array().unwrap().iter();
    events
        .map(|event| &event[1])
        .filter(|event| event.get(by).is_some())
        .collect()
}

#[test]
fn a_film_that_was_closed_is_one_line_with_all_there_is_to_know() {
    let server = server();
    let list = json!({ "streams": [{ "name": "Pulse Hunt", "url": server.url(ENTRY) }] });
    server.answer(LIST, 200, &list.to_string());
    let window = Window::open_ready(&server);
    window
        .mpv(json!({ "length": 9000.0, "at": [10.0, { "jump": 600.0 }, 700.0], "then": "close" }));
    window.call("play", dune()).unwrap();
    window.mpv(json!({ "length": 9000.0, "at": [800.0, 8700.0], "then": "close" }));
    window.call("play", dune()).unwrap();

    let notes = notes(&window);
    assert_eq!(notes.len(), 2, "{notes:?}");
    let first = &notes[0];
    for (field, value) in [
        ("note", json!("showing")),
        ("app", json!("0.0.1")),
        ("mpv", json!("mpv v0.42.0")),
        ("kind", json!("movie")),
        ("tmdb", json!(1)),
        ("name", json!("Dune")),
        ("season", Value::Null),
        ("entry", json!(1)),
        ("entry_name", json!("Pulse Hunt")),
        ("list_kept", json!(false)),
        ("started_at", Value::Null),
        ("stopped_at", json!(700.0)),
        ("length", json!(9000.0)),
        ("jumps", json!(1)),
        ("freezes", json!([])),
        ("freeze_count", json!(0)),
        ("freeze_seconds", json!(0.0)),
        ("ended", json!("closed")),
        ("problem", Value::Null),
    ] {
        assert_eq!(first[field], value, "{field}");
    }
    let when = first["when"].as_str().unwrap();
    let form: String = when
        .chars()
        .map(|c| if c.is_ascii_digit() { '0' } else { c })
        .collect();
    assert_eq!(form, "0000-00-00T00:00:00.000Z");
    // Closed in the credits, which is what the verdict says of it.
    assert_eq!(notes[1]["ended"], "watched");
    assert_eq!(notes[1]["started_at"], 700.0);
    // Going to where it starts is no jump of the viewer's.
    assert_eq!(notes[1]["jumps"], 0);
    assert_eq!(notes[1]["list_kept"], true);

    let file = window.folder().join("field-notes.jsonl");
    let mode = fs::metadata(file).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);
}

#[test]
fn a_flatline_has_what_happened_before_it() {
    let window = Window::open_ready(&server());
    let film = json!({ "length": 9000.0, "at": [10.0, 11.0, 12.0, "pause", 13.0, { "jump": 4000.0 }, 4001.0],
        "then": "error", "file_error": "loading failed" });
    window.mpv(film);
    window.call("play", dune()).unwrap_err();

    let notes = notes(&window);
    assert_eq!(notes.len(), 2, "{notes:?}");
    assert_eq!(notes[0]["ended"], "flatline");
    assert_eq!(notes[0]["problem"], "VideoFailed");
    assert_eq!(notes[0]["stopped_at"], 4001.0);
    assert_eq!(notes[1]["note"], "events");
    assert_eq!(notes[1]["when"], notes[0]["when"]);
    let mpv = told(&notes[1], "mpv");
    let start = mpv.iter().position(|event| event["mpv"] == "start-file");
    let video = &mpv[start.unwrap()..];
    let expected = [
        json!({ "mpv": "start-file" }),
        json!({ "mpv": "time-pos", "data": 0.0 }),
        json!({ "mpv": "duration", "data": 9000.0 }),
        json!({ "mpv": "paused-for-cache", "data": false }),
        json!({ "mpv": "playback-restart" }),
        // One for the three seconds in a row.
        json!({ "mpv": "time-pos", "data": 9.8 }),
        json!({ "mpv": "pause", "data": true }),
        json!({ "mpv": "pause", "data": false }),
        json!({ "mpv": "time-pos", "data": 13.0 }),
        json!({ "mpv": "seek" }),
        json!({ "mpv": "time-pos", "data": 4000.0 }),
        json!({ "mpv": "playback-restart" }),
        json!({ "mpv": "time-pos", "data": 4000.8 }),
        json!({ "mpv": "end-file", "reason": "error", "error": "loading failed" }),
    ];
    assert_eq!(video[..expected.len()], expected.iter().collect::<Vec<_>>());

    let kaiju = told(&notes[1], "kaiju");
    let answers: Vec<_> = kaiju
        .iter()
        .map(|answer| json!([answer["kaiju"], answer["status"]]))
        .collect();
    let expected = [
        json!(["the install link", 200]),
        json!(["the list of movie/tt1160419", 200]),
        json!(["a video", 302]),
        json!(["a video", 302]),
    ];
    assert_eq!(answers, expected);
    assert!(kaiju[1]["seconds"].is_number());
    let events = notes[1]["events"].as_array().unwrap();
    let times: Vec<_> = events.iter().map(|event| event[0].as_str()).collect();
    assert!(times.is_sorted(), "{times:?}");
}

#[test]
fn a_showing_without_a_video_is_a_fail_and_names_its_problem() {
    let server = server();
    let window = Window::open_ready(&server);
    window.call("play", dune()).unwrap_err();
    window.mpv(json!({ "length": 9000.0, "at": [], "then": "error" }));
    server.answer(LIST, 503, "");
    window.call("play", dune()).unwrap_err();
    let notes = notes(&window);
    let kinds: Vec<_> = notes.iter().map(|note| &note["note"]).collect();
    assert_eq!(kinds, ["showing", "events", "showing", "events"]);
    assert_eq!(notes[0]["ended"], "fail");
    assert_eq!(notes[0]["problem"], "MpvMissing");
    assert_eq!(notes[2]["ended"], "fail");
    assert_eq!(notes[2]["problem"], "KaijuSilent");
    assert_eq!(notes[2]["address_seconds"], Value::Null);
    assert_eq!(told(&notes[3], "kaiju")[0]["status"], 503);
}

#[test]
fn a_freeze_is_noted_with_its_spot_and_a_long_one_with_the_events_before_it() {
    let window = Window::open_ready(&server());
    let film = json!([10.0, { "freeze": 0.1 }, 20.0, { "freeze": 1.2 }, 30.0, { "jump": 4000.0, "silence": 1.2 }, 4001.0]);
    window.mpv(json!({ "length": 9000.0, "at": film, "then": "close" }));
    window.call("play", dune()).unwrap();
    let short = notes(&window);
    assert_eq!(short.len(), 1, "{short:?}");
    let freezes = short[0]["freezes"].as_array().unwrap();
    let spots: Vec<_> = freezes.iter().map(|freeze| &freeze["at"]).collect();
    // A jump to where nothing comes from is one too.
    assert_eq!(spots, [20.0, 4000.0]);
    for freeze in freezes {
        let seconds = freeze["seconds"].as_f64().unwrap();
        assert!((1.1..2.5).contains(&seconds), "{seconds}");
    }

    window.mpv(
        json!({ "length": 9000.0, "at": [4010.0, { "freeze": 5.1 }, 4020.0], "then": "close" }),
    );
    window.call("play", dune()).unwrap();
    let long = notes(&window);
    assert_eq!(long.len(), 3);
    assert_eq!(long[1]["ended"], "closed");
    let told = told(&long[2], "mpv");
    let told: Vec<_> = told.iter().map(|event| &event["mpv"]).collect();
    let tail = [
        "time-pos",
        "paused-for-cache",
        "paused-for-cache",
        "time-pos",
        "end-file",
    ];
    // It empties what it told when the video is gone.
    assert!(told.windows(5).any(|some| some == tail), "{told:?}");
}

#[test]
fn many_freezes_keep_the_first_twenty_and_count_all() {
    let window = Window::open_ready_with_freeze(&server(), Duration::from_micros(1));
    let mut film = Vec::new();
    for i in 1..=100 {
        film.push(json!((i * 10) as f64));
        film.push(json!({ "freeze": 0.015 }));
    }
    film.push(json!(1010.0));
    window.mpv(json!({ "length": 9000.0, "at": film, "then": "close" }));
    window.call("play", dune()).unwrap();

    let showing = &notes(&window)[0];
    let freezes = showing["freezes"].as_array().unwrap();
    assert_eq!(freezes.len(), 20);
    let spots: Vec<_> = freezes.iter().map(|f| f["at"].as_f64().unwrap()).collect();
    let expected: Vec<_> = (1..=20).map(|i| (i * 10) as f64).collect();
    assert_eq!(spots, expected);
    assert_eq!(showing["freeze_count"], 100);
    let listed_total: f64 = freezes.iter().map(|f| f["seconds"].as_f64().unwrap()).sum();
    let total = showing["freeze_seconds"].as_f64().unwrap();
    assert!(
        total >= 1.0 && total > listed_total * 3.0,
        "total={total}, listed={listed_total}"
    );
}

#[test]
fn a_wait_is_no_freeze_while_the_viewer_paused_or_before_it_plays() {
    let window = Window::open_ready(&server());
    let film = json!([{ "freeze": 1.2 }, 10.0, "pause", { "freeze": 1.2 }, 20.0]);
    window.mpv(json!({ "length": 9000.0, "at": film, "then": "close" }));
    window.call("play", dune()).unwrap();
    assert_eq!(notes(&window)[0]["freezes"], json!([]));
}

#[test]
fn a_slow_start_says_what_took_the_time() {
    let server = server();
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [{ "freeze": 0.5 }, 10.0], "then": "close" }));
    // The title page, the list and two steps to the video.
    server.slow_down(Duration::from_millis(300));
    window.call("play", dune()).unwrap();
    let showing = &notes(&window)[0];
    let seconds = |field: &str| showing[field].as_f64().unwrap();
    assert!(seconds("list_seconds") >= 0.6, "{showing}");
    assert!(
        seconds("address_seconds") >= seconds("list_seconds") + 0.6,
        "{showing}"
    );
    assert!(
        seconds("playing_seconds") >= seconds("address_seconds") + 0.5,
        "{showing}"
    );
}

#[test]
fn a_problem_while_searching_is_one_line_however_much_is_typed() {
    let server = working();
    let window = Window::open_ready(&server);
    for words in ["du", "dun", "eyJhbGciOiJIUzI1NiJ9.MixedCaseQuery"] {
        window
            .call("search", json!({ "words": words }))
            .unwrap_err();
    }
    window
        .call("title_page", json!({ "kind": "movie", "id": 1 }))
        .unwrap_err();
    window.call("prepare", dune()).unwrap_err();
    let link = json!({ "installLink": server.url("/another/manifest.json"), "tmdbKey": "" });
    window
        .call("save_setup", json!({ "input": link }))
        .unwrap_err();
    let mut notes = notes(&window);
    for note in &mut notes {
        assert!(note.as_object_mut().unwrap().remove("when").is_some());
    }
    let note = |asked: &str, of: &str, problem: &str| json!({ "note": "problem", "asked": asked, "for": of, "problem": problem, "status": 404 });
    let expected = [
        json!({ "note": "problem", "asked": "search", "problem": "TmdbSilent", "status": 404 }),
        note("title page", "Movie 1", "TmdbSilent"),
        note("list", "Dune", "TmdbSilent"),
        note("setup", "install link", "LinkRefused"),
    ];
    // Preparing asks for the title page too, and that was said.
    assert_eq!(notes, expected);
    let raw = fs::read_to_string(window.folder().join("field-notes.jsonl")).unwrap();
    assert!(!raw.to_lowercase().contains("mixedcasequery"), "{raw}");
}

#[test]
fn no_word_from_outside_brings_a_secret_or_an_address_into_the_file() {
    let server = server();
    let window = Window::open_ready(&server);
    // A refused link with a short host, short path part, login and mixed-case key is hidden too.
    let mixed_key = "eyJhbGciOiJIUzI1NiJ9.MixedCaseKey";
    let refused = json!({ "installLink": "http://myuser:mypass@nasbox/k9x2p1/manifest.json", "tmdbKey": mixed_key });
    window
        .call("save_setup", json!({ "input": refused }))
        .unwrap_err();

    let host = server.host();
    let folder = window.folder();
    let spellings = format!(
        "it's at {host} or 192.0.2.1:3000 SECRET-LINK secret%2Dlink %73ecret-link {} {} nasbox k9x2p1 k9x2p1/play/v {}",
        KEY.to_uppercase(),
        mixed_key.to_lowercase(),
        server.url(LINK_PATH)
    );
    let addresses = format!(
        "it's at {host} http%3a%2f%2fcdn.example%2fx WWW.B.EXAMPLE http:\\/\\/a.example \
         user:pass@cdn.example/video [2001:db8::1]:8080/play/v https://cdn.example/My Movie.mp4?token=abc \
         '/home/alice/.config/mpv/foo' ~/Videos/film.mkv {}",
        folder.display()
    );
    // Secret placed across the 200-char boundary must be cleaned before cutting to length.
    let pad = "w ".repeat(97);
    let list = json!({ "streams": [{ "name": format!("4K\u{2028}{spellings}\n{pad}secret-link"), "title": spellings, "url": server.url(ENTRY) }] });
    server.answer(LIST, 200, &list.to_string());
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "error", "file_error": addresses }));
    let mut choice = dune();
    choice["choice"]["name"] = json!(format!("Dune\n{pad}secret%2Dlink {spellings}"));
    window.call("play", choice.clone()).unwrap_err();
    window
        .call("search", json!({ "words": spellings }))
        .unwrap_err();
    // Also once the link is no longer in use.
    let other = self::server();
    let input = json!({ "installLink": other.url(LINK_PATH), "tmdbKey": "" });
    window
        .call("save_setup", json!({ "input": input }))
        .unwrap();
    other.answer(LIST, 500, "");
    window.call("sources", choice).unwrap_err();

    let notes = notes(&window);
    let showing = notes.iter().find(|n| n["note"] == "showing").unwrap();
    let entry_name = showing["entry_name"].as_str().unwrap();
    let title_name = showing["name"].as_str().unwrap();
    assert!(
        entry_name.starts_with("4K it's at (hidden) or"),
        "{entry_name}"
    );
    assert!(entry_name.chars().count() <= 200);
    assert!(title_name.chars().count() <= 200);
    assert!(!entry_name.contains(['\n', '\r', '\u{2028}', '\u{2029}']));
    assert!(!title_name.contains(['\n', '\r', '\u{2028}', '\u{2029}']));
    let text = fs::read_to_string(window.folder().join("field-notes.jsonl")).unwrap();
    assert!(text.contains(r#""error":"it's at (hidden)"#), "{text}");
    let text = text.to_lowercase();
    for secret in [
        "secret",
        &host,
        "192.0.2",
        "example",
        "://",
        "stremio",
        "mixedcasekey",
        "nasbox",
        "k9x2p1",
        "myuser",
        "mypass",
        "user:pass",
        "2001:db8",
        "token=abc",
        "alice",
        "~/videos",
        &folder.to_string_lossy().to_lowercase(),
    ] {
        assert!(!text.contains(secret), "{secret} in {text}");
    }
}

#[test]
fn mpv_lists_objects_and_extra_text_never_enter_field_notes() {
    let server = server();
    let window = Window::open_ready(&server);
    let script = r#"#!/usr/bin/env python3
import json, os, socket, sys
client = next(a.split('=', 1)[1] for a in sys.argv if a.startswith('--input-ipc-client='))
fd = int(client.removeprefix('fd://'))
sock = socket.fromfd(fd, socket.AF_UNIX, socket.SOCK_STREAM)
os.close(fd)
def say(**event):
    sock.sendall((json.dumps(event) + '\n').encode())
for line in sock.makefile():
    cmd = json.loads(line)['command']
    if cmd[0] == 'observe_property' and cmd[2] == 'mpv-version':
        say(event='property-change', name='mpv-version', data={'leak_key': 'leak_val'})
    if cmd[0] == 'loadfile':
        say(event='start-file', data={'bad_start': [1, 2, 3]})
        say(event='property-change', name='duration', data=['bad_list'])
        say(event='property-change', name='duration', data=9000.0)
        say(event='property-change', name='time-pos', data={'bad_key': 'bad_text'})
        say(event='property-change', name='time-pos', data='unexpected_text')
        say(event='property-change', name='time-pos', data=10.0)
        say(event='property-change', name='pause', data=['not_a_bool'])
        say(event='property-change', name='paused-for-cache', data={'nested': True})
        say(event='seek', data={'seek_obj': 'bad'}, reason='fake_reason')
        say(event='end-file', reason='error', file_error='loading failed', data=['end_list'])
        os._exit(0)
    if cmd[0] == 'quit':
        os._exit(0)
"#;
    let mpv_path = window.folder().with_file_name("mpv");
    fs::write(&mpv_path, script).unwrap();
    fs::set_permissions(&mpv_path, fs::Permissions::from_mode(0o755)).unwrap();

    window.call("play", dune()).unwrap_err();
    let notes = notes(&window);
    assert_eq!(notes.len(), 2, "{notes:?}");
    assert_eq!(notes[0]["mpv"], Value::Null);
    let raw = fs::read_to_string(window.folder().join("field-notes.jsonl")).unwrap();
    for bad in [
        "leak_key",
        "leak_val",
        "bad_start",
        "bad_list",
        "bad_key",
        "bad_text",
        "unexpected_text",
        "not_a_bool",
        "nested",
        "seek_obj",
        "fake_reason",
        "end_list",
    ] {
        assert!(!raw.contains(bad), "{bad} in {raw}");
    }
    let mpv = told(&notes[1], "mpv");
    assert!(
        mpv.iter()
            .any(|e| e["mpv"] == "end-file" && e["error"] == "loading failed")
    );
    for ev in mpv {
        if let Some(data) = ev.get("data") {
            assert!(
                data.is_number() || data.is_boolean(),
                "unexpected data: {ev}"
            );
        }
    }
}

#[test]
fn cut_short_or_space_parted_secrets_are_hidden_while_normal_names_stay() {
    let server = server();
    let window = Window::open_ready(&server);
    let jwt = "eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJvcm9jaGkifQ";
    let setup = json!({ "installLink": server.url(LINK_PATH), "tmdbKey": jwt });
    window
        .call("save_setup", json!({ "input": setup }))
        .unwrap_err();

    let kept_entry = "Dune.Part.Two.2024.2160p.UHD.BluRay.x265-GRP Face/Off 50/50 9-1-1: Lone Star";
    let leaked_entry = format!("{kept_entry} {} {} {}", &jwt[..25], &jwt[..14], &jwt[14..]);
    let list = json!({ "streams": [{ "name": leaked_entry, "url": server.url(ENTRY) }] });
    server.answer(LIST, 200, &list.to_string());
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    window.call("play", dune()).unwrap();

    let showing = notes(&window)
        .into_iter()
        .find(|n| n["note"] == "showing")
        .unwrap();
    let entry_name = showing["entry_name"].as_str().unwrap();
    assert_eq!(
        entry_name,
        format!("{kept_entry} (hidden) (hidden) (hidden)")
    );
}

#[test]
fn short_non_host_link_parts_do_not_hide_everyday_words() {
    let server = server();
    let window = Window::open_ready(&server);
    for link in [
        "http://myuser:mypass@nas/a/in/the/k9x2p1/manifest.json",
        "of/on/at",
    ] {
        let setup = json!({ "installLink": link, "tmdbKey": "" });
        window
            .call("save_setup", json!({ "input": setup }))
            .unwrap_err();
    }

    let list = json!({ "streams": [{ "name": "a film in the box of on at nas k9x2p1", "url": server.url(ENTRY) }] });
    server.answer(LIST, 200, &list.to_string());
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    window.call("play", dune()).unwrap();

    let showing = notes(&window)
        .into_iter()
        .find(|n| n["note"] == "showing")
        .unwrap();
    assert_eq!(
        showing["entry_name"],
        "a film in the box of on at (hidden) (hidden)"
    );
}

#[test]
fn two_copies_of_the_app_keep_to_the_size_limit_and_lose_no_line() {
    let server = server();
    let window = Window::open_ready(&server);
    let folder = window.folder();
    let filler = format!("{}\n", json!({ "note": "filler" }));
    // Room for a few lines more, so it is full while both write.
    let full = filler.repeat((1_000_000 - 3000) / filler.len());
    fs::write(
        folder.join("field-notes.old.jsonl"),
        "{\"note\":\"gone\"}\n",
    )
    .unwrap();
    fs::write(folder.join("field-notes.jsonl"), &full).unwrap();
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    let another = window.reopen(&server);
    thread::scope(|scope| {
        for caller in [window.caller(), another.caller()] {
            scope.spawn(move || {
                for _ in 0..10 {
                    caller.call("play", dune()).unwrap();
                }
            });
        }
    });
    let old = lines(&folder, "field-notes.old.jsonl");
    let new = lines(&folder, "field-notes.jsonl");
    let showings = |notes: &[Value]| notes.iter().filter(|n| n["note"] == "showing").count();
    assert_eq!(old[0]["note"], "filler");
    assert!(showings(&old) > 0 && showings(&new) > 0);
    assert_eq!(showings(&old) + showings(&new), 20);
    let size = |file| fs::metadata(folder.join(file)).unwrap().len();
    assert!(size("field-notes.old.jsonl") <= 1_001_000);
    assert!(size("field-notes.jsonl") < 20_000);
}

#[test]
fn while_another_copy_puts_the_full_file_away_nothing_waits_for_it() {
    let window = Window::open_ready(&server());
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    let file = window.folder().join("field-notes.jsonl");
    let old = window.folder().join("field-notes.old.jsonl");
    fs::write(&file, "x".repeat(1_000_000)).unwrap();
    // As the other copy does.
    let busy = fs::File::open(window.folder()).unwrap();
    busy.lock().unwrap();
    window.call("play", dune()).unwrap();
    assert!(!old.exists());
    drop(busy);
    window.call("play", dune()).unwrap();
    assert!(fs::read_to_string(old).unwrap().contains("Dune"));
    assert_eq!(notes(&window).len(), 1);
}

#[test]
fn a_folder_where_the_old_file_should_be_does_not_stop_the_notes() {
    let window = Window::open_ready(&server());
    let folder = window.folder();
    let file = folder.join("field-notes.jsonl");
    let old = folder.join("field-notes.old.jsonl");
    fs::create_dir(&old).unwrap();
    fs::write(old.join("keep"), "stay").unwrap();
    fs::write(&file, "x".repeat(1_000_000)).unwrap();
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));

    window.call("play", dune()).unwrap();
    assert!(old.is_dir());
    assert_eq!(fs::read_to_string(old.join("keep")).unwrap(), "stay");
    assert!(fs::metadata(&file).unwrap().len() < 2_000);
    assert_eq!(notes(&window).len(), 1);
    assert_eq!(notes(&window)[0]["name"], "Dune");

    // Loose permissions on an existing log file are tightened to 0o600 on append.
    fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
    window.call("play", dune()).unwrap();
    assert_eq!(
        fs::metadata(&file).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(notes(&window).len(), 2);
}

#[test]
fn notes_that_cannot_be_written_stop_nothing_and_touch_nothing() {
    let server = server();
    let window = Window::open_ready(&server);
    let file = window.folder().join("field-notes.jsonl");
    let elsewhere = window.folder().with_file_name("elsewhere");
    fs::write(&elsewhere, "keep").unwrap();
    window.mpv(json!({ "length": 9000.0, "at": [500.0], "then": "close" }));

    symlink(&elsewhere, &file).unwrap();
    assert_eq!(window.call("play", dune()), Ok(dune()["choice"].clone()));
    assert_eq!(fs::read_to_string(&elsewhere).unwrap(), "keep");
    fs::remove_file(&file).unwrap();
    fs::create_dir(&file).unwrap();
    assert_eq!(window.call("play", dune()), Ok(dune()["choice"].clone()));
    assert_eq!(window.call("place", dune()).unwrap()["at"], 500.0);

    // No folder at all: the settings can't be there either, so Play has its own problem to tell.
    let blocked = Window::open_folder(elsewhere.clone(), &server);
    blocked.call("play", dune()).unwrap_err();
    assert_eq!(fs::read_to_string(&elsewhere).unwrap(), "keep");
}

#[test]
fn each_episode_has_a_line_of_its_own() {
    let server = seasons();
    let window = Window::open_ready(&server);
    window
        .call("title_page", json!({ "kind": "series", "id": 1 }))
        .unwrap();
    window.mpv(json!({ "length": 3000.0, "at": [10.0, 2999.0], "then": "eof" }));
    window.call("play", first_episode()).unwrap();
    let notes = notes(&window);
    let told: Vec<_> = notes
        .iter()
        .filter(|note| note["note"] == "showing")
        .map(|note| {
            json!([
                note["season"],
                note["episode"],
                note["ended"],
                note["problem"]
            ])
        })
        .collect();
    let expected = [
        json!([1, 1, "watched", null]),
        json!([1, 2, "watched", null]),
        json!([2, 1, "watched", null]),
        // TMDB names it, and Codename: Kaiju has none yet. The viewer is not told.
        json!([2, 2, "fail", "NothingFound"]),
    ];
    assert_eq!(told, expected);
}

#[test]
fn closing_the_app_or_a_window_that_still_looks_leaves_a_line_too() {
    let server = server();
    let window = Window::open_ready(&server);
    let film =
        json!({ "length": 9000.0, "at": [10.0, 700.0], "then": "stay", "ignore_quit": true });
    window.mpv(film);
    thread::scope(|scope| {
        let caller = window.caller();
        let playing = scope.spawn(move || caller.call("play", dune()));
        wait_until(|| window.told().iter().any(|told| told[0] == "loadfile"));
        thread::sleep(Duration::from_millis(200));
        // Nothing goes to the disk while it plays.
        assert_eq!(notes(&window), Vec::<Value>::new());
        let closer = window.caller();
        let closing = scope.spawn(move || closer.close_app());
        // `mpv` does not listen, so the app waits 2 seconds for it. The line is there long before.
        thread::sleep(Duration::from_millis(500));
        assert!(!closing.is_finished());
        let notes = notes(&window);
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0]["ended"], "closed");
        assert_eq!(notes[0]["stopped_at"], 700.0);
        closing.join().unwrap();
        playing.join().unwrap().unwrap();
    });
    assert_eq!(notes(&window).len(), 1);

    let window = Window::open_ready(&server);
    window.mpv(json!({ "closed_while_waiting": true }));
    let _never = server.hold(LATER);
    window.call("play", dune()).unwrap();
    let notes = notes(&window);
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0]["ended"], "closed");
    assert_eq!(notes[0]["playing_seconds"], Value::Null);
}

#[test]
fn a_second_press_of_play_is_a_problem_and_no_showing() {
    let server = server();
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "stay" }));
    thread::scope(|scope| {
        let caller = window.caller();
        let playing = scope.spawn(move || caller.call("play", dune()));
        wait_until(|| !window.told().is_empty());
        window.call("play", severance()).unwrap_err();
        window.close_app();
        playing.join().unwrap().unwrap();
    });
    let notes = notes(&window);
    assert_eq!(notes.len(), 2, "{notes:?}");
    assert_eq!(notes[0]["problem"], "AlreadyPlaying");
    assert_eq!(notes[0]["for"], "Severance · S2 E3");
    assert_eq!(notes[1]["name"], "Dune");
}

#[test]
fn a_problem_while_playing_waits_for_the_showing_to_end() {
    let server = seasons();
    let next_list = "/stremio/secret-link/stream/series/tt11280740:1:2.json";
    server.answer(next_list, 500, "");
    let window = Window::open_ready(&server);
    window
        .call("title_page", json!({ "kind": "series", "id": 1 }))
        .unwrap();
    window.mpv(json!({ "length": 3000.0, "at": [2900.0], "then": "stay" }));
    let while_playing = thread::scope(|scope| {
        let caller = window.caller();
        let playing = scope.spawn(move || caller.call("play", first_episode()));
        wait_until(|| server.times_asked(next_list) == 1);
        thread::sleep(Duration::from_millis(200));
        // Nothing goes to the disk while the video plays, even when the next episode's list fails.
        let while_playing = notes(&window);
        window.close_app();
        playing.join().unwrap().unwrap();
        while_playing
    });
    assert_eq!(while_playing, Vec::<Value>::new());
    let notes = notes(&window);
    assert_eq!(notes.len(), 2, "{notes:?}");
    assert_eq!(notes[0]["note"], "problem");
    assert_eq!(notes[0]["asked"], "list");
    assert_eq!(notes[0]["for"], "Severance · S1 E2");
    assert_eq!(notes[0]["problem"], "KaijuSilent");
    assert_eq!(notes[0]["status"], 500);
    assert_eq!(notes[1]["note"], "showing");
    assert_eq!(notes[1]["season"], 1);
    assert_eq!(notes[1]["episode"], 1);
}

#[test]
fn mpv_version_and_paused_are_forgotten_between_runs() {
    let server = server();
    let window = Window::open_ready_with_freeze(&server, Duration::from_micros(1));
    let mpv_path = window.folder().with_file_name("mpv");

    // Run 1 reports a version and exits while paused.
    let first_mpv = r#"#!/usr/bin/env python3
import json, os, socket, sys
client = next(a.split('=', 1)[1] for a in sys.argv if a.startswith('--input-ipc-client='))
fd = int(client.removeprefix('fd://'))
sock = socket.fromfd(fd, socket.AF_UNIX, socket.SOCK_STREAM)
os.close(fd)
def say(**event):
    sock.sendall((json.dumps(event) + '\n').encode())
for line in sock.makefile():
    cmd = json.loads(line)['command']
    if cmd[0] == 'observe_property' and cmd[2] == 'mpv-version':
        say(event='property-change', name='mpv-version', data='mpv v0.42.0')
    if cmd[0] == 'loadfile':
        say(event='start-file')
        say(event='property-change', name='duration', data=9000.0)
        say(event='playback-restart')
        say(event='property-change', name='time-pos', data=9.8)
        say(event='property-change', name='time-pos', data=10.0)
        say(event='property-change', name='pause', data=True)
        say(event='end-file', reason='quit')
        os._exit(0)
"#;
    fs::write(&mpv_path, first_mpv).unwrap();
    fs::set_permissions(&mpv_path, fs::Permissions::from_mode(0o755)).unwrap();
    window.call("play", dune()).unwrap();

    // Run 2 fails before mpv opens (unknown list for another title).
    let mut bad = severance();
    bad["source"] = json!(1);
    window.call("play", bad).unwrap_err();

    // Run 3 opens a new mpv that reports neither version nor pause=false, then freezes.
    let second_mpv = r#"#!/usr/bin/env python3
import json, os, socket, sys, time
client = next(a.split('=', 1)[1] for a in sys.argv if a.startswith('--input-ipc-client='))
fd = int(client.removeprefix('fd://'))
sock = socket.fromfd(fd, socket.AF_UNIX, socket.SOCK_STREAM)
os.close(fd)
def say(**event):
    sock.sendall((json.dumps(event) + '\n').encode())
for line in sock.makefile():
    cmd = json.loads(line)['command']
    if cmd[0] == 'loadfile':
        say(event='start-file')
        say(event='property-change', name='duration', data=9000.0)
        say(event='playback-restart')
        say(event='property-change', name='time-pos', data=9.8)
        say(event='property-change', name='time-pos', data=10.0)
        say(event='property-change', name='paused-for-cache', data=True)
        time.sleep(0.03)
        say(event='property-change', name='paused-for-cache', data=False)
        say(event='property-change', name='time-pos', data=20.0)
        say(event='end-file', reason='quit')
        os._exit(0)
"#;
    fs::write(&mpv_path, second_mpv).unwrap();
    fs::set_permissions(&mpv_path, fs::Permissions::from_mode(0o755)).unwrap();
    window.call("play", dune()).unwrap();

    let showings: Vec<_> = notes(&window)
        .into_iter()
        .filter(|n| n["note"] == "showing")
        .collect();
    assert_eq!(showings.len(), 3, "{showings:?}");
    assert_eq!(showings[0]["mpv"], "mpv v0.42.0");
    assert_eq!(showings[1]["mpv"], Value::Null);
    assert_eq!(showings[2]["mpv"], Value::Null);
    assert_eq!(showings[2]["freeze_count"], 1);
}
