use std::fs::{self, Permissions};
use std::os::fd::{FromRawFd, OwnedFd};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::limit::{LOG, STUCK};
use crate::play;
use crate::stand_in::{KEY, LINK_PATH, Window, working};

const EXTRAS: &str =
    "append_to_response=external_ids%2Cimages&include_image_language=en%2Cnull&api_key=secretkey";

/// A list with one entry.
const ONE: &str = r#"{"streams":[{"url":"/play"}]}"#;

#[test]
fn crafted_imdb_ids_are_dropped_from_tmdb_and_cached_pages_and_never_traverse_kaiju() {
    let server = working();
    let bad_ids = [
        (101_u64, "tt/../../../api/escape"),
        (102, "tt"),
        (103, "tt123abc"),
        (104, "tt123?x=1"),
        (105, "tt123#frag"),
        (106, "tt123/../other"),
    ];
    for (id, imdb) in bad_ids {
        let body = json!({
            "title": format!("Movie {id}"),
            "external_ids": { "imdb_id": imdb }
        });
        server.answer(&format!("/3/movie/{id}?{EXTRAS}"), 200, &body.to_string());
        server.answer(
            &format!("/stremio/secret-link/stream/movie/tmdb:{id}.json"),
            200,
            ONE,
        );
    }
    server.answer(
        &format!("/3/tv/201?{EXTRAS}"),
        200,
        r#"{"name":"Show","external_ids":{"imdb_id":"tt99/../../other"}}"#,
    );
    server.answer(
        "/stremio/secret-link/stream/series/tmdb:201:1:2.json",
        200,
        ONE,
    );
    server.answer("/api/escape.json", 200, ONE);
    server.answer("/stremio/secret-link/api/escape.json", 200, ONE);

    let window = Window::open_ready(&server);
    for (id, _) in bad_ids {
        let page = window
            .call("title_page", json!({ "kind": "movie", "id": id }))
            .unwrap();
        assert_eq!(page["imdb"], Value::Null, "movie {id} kept crafted imdb");
        let choice =
            json!({ "choice": { "kind": "movie", "id": id, "name": "M", "episode": null } });
        window.call("sources", choice).unwrap();
        assert_eq!(
            server.times_asked(&format!("/stremio/secret-link/stream/movie/tmdb:{id}.json")),
            1
        );
    }

    let series_page = window
        .call("title_page", json!({ "kind": "series", "id": 201 }))
        .unwrap();
    assert_eq!(series_page["imdb"], Value::Null);
    window
        .call(
            "sources",
            json!({ "choice": { "kind": "series", "id": 201, "name": "Show", "episode": { "season": 1, "number": 2 } } }),
        )
        .unwrap();
    assert_eq!(
        server.times_asked("/stremio/secret-link/stream/series/tmdb:201:1:2.json"),
        1
    );
    assert_eq!(server.times_asked("/api/escape.json"), 0);
    assert_eq!(
        server.times_asked("/stremio/secret-link/api/escape.json"),
        0
    );

    // A pre-existing poisoned cache row in saved.sqlite is also rejected on read.
    let db_path = window.folder().join("saved.sqlite");
    let poisoned = json!({
        "name": "Cached",
        "summary": "",
        "facts": [],
        "backdrop": null,
        "logo": null,
        "seasons": [],
        "imdb": "tt/../../../api/escape"
    });
    let status = std::process::Command::new("python3")
        .args([
            "-I",
            "-c",
            "import sqlite3, sys; c = sqlite3.connect(sys.argv[1]); c.execute('INSERT OR REPLACE INTO answers (name, answer) VALUES (?, ?)', (sys.argv[2], sys.argv[3])); c.commit()",
        ])
        .arg(&db_path)
        .arg("page:Movie:301")
        .arg(poisoned.to_string())
        .status()
        .unwrap();
    assert!(status.success());

    server.answer("/stremio/secret-link/stream/movie/tmdb:301.json", 200, ONE);
    let reopened = window.reopen(&server);
    let cached = reopened
        .call("saved_title_page", json!({ "kind": "movie", "id": 301 }))
        .unwrap();
    assert_eq!(cached["imdb"], Value::Null);
    reopened
        .call(
            "sources",
            json!({ "choice": { "kind": "movie", "id": 301, "name": "Cached", "episode": null } }),
        )
        .unwrap();
    assert_eq!(
        server.times_asked("/stremio/secret-link/stream/movie/tmdb:301.json"),
        1
    );
    assert_eq!(server.times_asked("/api/escape.json"), 0);
    assert_eq!(
        server.times_asked("/stremio/secret-link/api/escape.json"),
        0
    );
}

#[test]
fn crafted_tmdb_image_paths_are_rejected_across_search_title_page_and_season() {
    let server = working();
    let search = json!({
        "results": [
            { "id": 1, "media_type": "movie", "title": "Good", "poster_path": "/good_1-A.jpg" },
            { "id": 2, "media_type": "movie", "title": "Empty", "poster_path": "" },
            { "id": 3, "media_type": "movie", "title": "Slash", "poster_path": "/" },
            { "id": 4, "media_type": "movie", "title": "Dot", "poster_path": "/." },
            { "id": 5, "media_type": "movie", "title": "DotDot", "poster_path": "/.." },
            { "id": 6, "media_type": "movie", "title": "Traverse", "poster_path": "/../../../other.jpg" },
            { "id": 7, "media_type": "movie", "title": "Nested", "poster_path": "/a/b.jpg" },
            { "id": 8, "media_type": "movie", "title": "Query", "poster_path": "/a.jpg?x=1" },
            { "id": 9, "media_type": "movie", "title": "Frag", "poster_path": "/a.jpg#y" },
            { "id": 10, "media_type": "movie", "title": "Scheme", "poster_path": "https://example.com/a.jpg" },
            { "id": 11, "media_type": "movie", "title": "DoubleSlash", "poster_path": "//example.com/a.jpg" }
        ]
    });
    server.answer(
        "/3/search/multi?query=pics&include_adult=false&api_key=secretkey",
        200,
        &search.to_string(),
    );
    let movie = json!({
        "title": "Pics",
        "backdrop_path": "/../bad.jpg",
        "images": {
            "logos": [
                { "file_path": "/../bad.png", "iso_639_1": "en" },
                { "file_path": "/ok_logo-2.png", "iso_639_1": null }
            ]
        }
    });
    server.answer(&format!("/3/movie/1?{EXTRAS}"), 200, &movie.to_string());
    let season = json!({
        "episodes": [
            { "episode_number": 1, "name": "Bad", "still_path": "/a.jpg?x=1" },
            { "episode_number": 2, "name": "Good", "still_path": "/still-2.jpg" }
        ]
    });
    server.answer(
        "/3/tv/1/season/1?api_key=secretkey",
        200,
        &season.to_string(),
    );

    let window = Window::open_ready(&server);
    let found = window.call("search", json!({ "words": "pics" })).unwrap();
    let items = found.as_array().unwrap();
    assert_eq!(
        items[0]["poster"],
        "https://image.tmdb.org/t/p/w342/good_1-A.jpg"
    );
    for item in &items[1..] {
        assert_eq!(item["poster"], Value::Null, "accepted bad poster: {item}");
    }

    let page = window
        .call("title_page", json!({ "kind": "movie", "id": 1 }))
        .unwrap();
    assert_eq!(page["backdrop"], Value::Null);
    assert_eq!(
        page["logo"],
        "https://image.tmdb.org/t/p/w500/ok_logo-2.png"
    );

    let episodes = window
        .call("season", json!({ "id": 1, "season": 1 }))
        .unwrap();
    assert_eq!(episodes[0]["still"], Value::Null);
    assert_eq!(
        episodes[1]["still"],
        "https://image.tmdb.org/t/p/w300/still-2.jpg"
    );
}

fn dune() -> Value {
    json!({ "choice": { "kind": "movie", "id": 1, "name": "Dune", "episode": null } })
}

#[test]
fn kaiju_entries_and_redirects_stay_within_install_path_without_credentials() {
    let server = working();
    server.answer(
        &format!("/3/movie/1?{EXTRAS}"),
        200,
        r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
    );
    let list_path = "/stremio/secret-link/stream/movie/tt1160419.json";
    let entry_path = "/stremio/secret-link/play/stream/entry";
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));

    let bad_entries = [
        server.url("/other-app/play/v"),
        server.url("/stremio/secret-link-extra/play/v"),
        server.url("/stremio/secret-link/../other/play/v"),
        format!(
            "http://user:pass@{}/stremio/secret-link/play/v",
            server.host()
        ),
        format!("http://user@{}/stremio/secret-link/play/v", server.host()),
        format!("http://:pass@{}/stremio/secret-link/play/v", server.host()),
        // Only in a web address does a backslash part a path, so this one leaves the link when it becomes one.
        r"other:/stremio/secret-link/..\..\other-app/play/v".to_owned(),
    ];
    for url in bad_entries {
        server.answer(
            list_path,
            200,
            &json!({ "streams": [{ "url": url }] }).to_string(),
        );
        let problem = window.call("play", dune()).unwrap_err()["problem"].clone();
        assert!(
            problem.as_str().unwrap().contains("no copy that plays"),
            "entry {url} gave {problem}"
        );
    }

    let bad_redirects = [
        server.url("/other-app/play/v"),
        "/other-app/play/v".to_owned(),
        "../../../other-app/play/v".to_owned(),
        server.url("/stremio/secret-link-extra/play/v"),
        format!(
            "http://user:pass@{}/stremio/secret-link/play/v",
            server.host()
        ),
    ];
    server.answer(
        list_path,
        200,
        &json!({ "streams": [{ "url": server.url(entry_path) }] }).to_string(),
    );
    for location in bad_redirects {
        server.redirect(entry_path, 302, &location);
        let problem = window.call("play", dune()).unwrap_err()["problem"].clone();
        assert!(
            problem.as_str().unwrap().contains("no copy that plays"),
            "redirect {location} gave {problem}"
        );
    }

    assert_eq!(server.times_asked("/other-app/play/v"), 0);
    assert_eq!(server.times_asked("/stremio/secret-link-extra/play/v"), 0);
    assert_eq!(server.times_asked("/stremio/other/play/v"), 0);
    assert!(
        !window
            .told()
            .iter()
            .any(|line| line.as_array().and_then(|a| a.first()) == Some(&json!("loadfile"))),
        "mpv should never have loaded a rejected URL"
    );

    // Valid relative redirect inside the install link base path still works.
    server.redirect(entry_path, 302, "../v?path=ok");
    window.call("play", dune()).unwrap();
    assert!(window.told().contains(&json!([
        "loadfile",
        server.url("/stremio/secret-link/play/v?path=ok")
    ])));
}

#[test]
fn mpv_starts_with_safe_playlist_and_protocol_options() {
    let server = working();
    server.answer(
        &format!("/3/movie/1?{EXTRAS}"),
        200,
        r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
    );
    server.answer(
        "/stremio/secret-link/stream/movie/tt1160419.json",
        200,
        &json!({ "streams": [{ "url": server.url("/stremio/secret-link/play/v?path=ok") }] })
            .to_string(),
    );
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    window.call("play", dune()).unwrap();

    let started = window.told()[0]["started"].as_array().unwrap().clone();
    assert!(
        started.contains(&json!("--load-unsafe-playlists=no")),
        "missing --load-unsafe-playlists=no in {started:?}"
    );
    assert!(
        started.contains(&json!(
            "--demuxer-lavf-o-add=protocol_whitelist=\"http,https,tcp,tls,crypto\""
        )),
        "missing protocol_whitelist in {started:?}"
    );
}

#[test]
fn mpv_hides_the_stream_address_while_keeping_viewer_config_and_scripts() {
    let server = working();
    server.answer(
        &format!("/3/movie/1?{EXTRAS}"),
        200,
        r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
    );
    server.answer(
        "/stremio/secret-link/stream/movie/tt1160419.json",
        200,
        &json!({ "streams": [{ "url": server.url("/stremio/secret-link/play/v?path=ok") }] })
            .to_string(),
    );
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [8999.0], "then": "eof" }));
    window.call("play", dune()).unwrap();

    let told = window.told();
    let started = told[0]["started"].as_array().unwrap();
    assert!(started.contains(&json!("--ytdl=no")), "{started:?}");
    assert!(
        started.contains(&json!("--write-filename-in-watch-later-config=no")),
        "{started:?}"
    );
    for forbidden in [
        "--no-config",
        "--load-scripts=no",
        "--load-auto-profiles=no",
        "--load-console=no",
        "--load-stats-overlay=no",
        "--load-select=no",
    ] {
        assert!(
            !started.contains(&json!(forbidden)),
            "must keep viewer config/scripts working, found {forbidden} in {started:?}"
        );
    }

    for expected in [
        json!(["set_property", "save-watch-history", false]),
        json!(["keybind", "Q", "quit"]),
        json!(["keybind", "F8", "ignore"]),
        json!(["keybind", "g-p", "ignore"]),
        json!(["keybind", "g-r", "ignore"]),
        json!(["set_property", "playlist/0/title", "Dune"]),
    ] {
        assert!(
            told.contains(&expected),
            "expected command {expected} in {told:?}"
        );
    }
}

#[test]
fn databases_and_loose_folder_are_tightened_and_symlinks_are_refused() {
    let server = working();
    server.answer(
        "/3/search/multi?query=dune&include_adult=false&api_key=secretkey",
        200,
        r#"{"results":[{"id":1,"media_type":"movie","title":"Dune","release_date":"2021-09-15","poster_path":"/dune.jpg"}]}"#,
    );
    server.answer(
        &format!("/3/movie/1?{EXTRAS}"),
        200,
        r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
    );
    server.answer(
        "/stremio/secret-link/stream/movie/tt1160419.json",
        200,
        &json!({ "streams": [{ "url": server.url("/stremio/secret-link/play/v?path=ok") }] })
            .to_string(),
    );

    let mode = |path: &std::path::Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;

    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [400.0], "then": "close" }));
    window.call("search", json!({ "words": "dune" })).unwrap();
    window
        .call("title_page", json!({ "kind": "movie", "id": 1 }))
        .unwrap();
    window.call("sources", dune()).unwrap();
    window.call("play", dune()).unwrap();

    let saved = window.folder().join("saved.sqlite");
    let places = window.folder().join("places.sqlite");
    assert_eq!(mode(&window.folder()), 0o700);
    assert_eq!(mode(&saved), 0o600);
    assert_eq!(mode(&places), 0o600);

    // Neither database (nor its WAL) holds the secret install link or TMDB key.
    for name in [
        "saved.sqlite",
        "saved.sqlite-wal",
        "places.sqlite",
        "places.sqlite-wal",
    ] {
        let path = window.folder().join(name);
        if path.exists() {
            let bytes = fs::read(&path).unwrap();
            assert!(
                !bytes.windows(6).any(|w| w == b"secret"),
                "{name} leaked secret bytes"
            );
        }
    }

    // Loose existing folder and database permissions are tightened on startup alone.
    fs::set_permissions(window.folder(), Permissions::from_mode(0o755)).unwrap();
    fs::set_permissions(&saved, Permissions::from_mode(0o644)).unwrap();
    fs::set_permissions(&places, Permissions::from_mode(0o644)).unwrap();
    let _reopened = window.reopen(&server);
    assert_eq!(mode(&window.folder()), 0o700);
    assert_eq!(mode(&saved), 0o600);
    assert_eq!(mode(&places), 0o600);
    drop(_reopened);

    // A symlink folder never gets databases created inside its target.
    let tmp = tempfile::tempdir().unwrap();
    let real_dir = tmp.path().join("real");
    fs::create_dir(&real_dir).unwrap();
    let link_dir = tmp.path().join("link");
    symlink(&real_dir, &link_dir).unwrap();
    let _linked = Window::open_folder(link_dir, &server);
    assert!(!real_dir.join("saved.sqlite").exists());
    assert!(!real_dir.join("places.sqlite").exists());

    // Symlink database files inside a real folder are refused without touching their targets.
    let outside_saved = tmp.path().join("outside-saved");
    let outside_places = tmp.path().join("outside-places");
    fs::write(&outside_saved, b"").unwrap();
    fs::write(&outside_places, b"").unwrap();
    let dir = tmp.path().join("with-db-symlinks");
    fs::create_dir(&dir).unwrap();
    symlink(&outside_saved, dir.join("saved.sqlite")).unwrap();
    symlink(&outside_places, dir.join("places.sqlite")).unwrap();
    let _db_linked = Window::open_folder(dir, &server);
    assert_eq!(fs::read(&outside_saved).unwrap(), b"");
    assert_eq!(fs::read(&outside_places).unwrap(), b"");
}

fn process_alive(pid: u32) -> bool {
    let status_path = format!("/proc/{pid}/status");
    let Ok(status) = fs::read_to_string(status_path) else {
        return false;
    };
    !status.lines().any(|line| line.starts_with("State:\tZ"))
}

fn wait_for_pid(path: &Path) -> u32 {
    let start = Instant::now();
    loop {
        if let Ok(text) = fs::read_to_string(path)
            && let Ok(pid) = text.trim().parse::<u32>()
        {
            return pid;
        }
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "mpv never wrote its pid"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn mpv_uses_unnamed_socket_pair_with_no_socket_file() {
    let server = working();
    server.answer(
        &format!("/3/movie/1?{EXTRAS}"),
        200,
        r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
    );
    server.answer(
        "/stremio/secret-link/stream/movie/tt1160419.json",
        200,
        &json!({ "streams": [{ "url": server.url("/stremio/secret-link/play/v?path=ok") }] })
            .to_string(),
    );
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0], "then": "close" }));
    window.call("play", dune()).unwrap();

    let started = window.told()[0]["started"].as_array().unwrap().clone();
    let ipc_client = started
        .iter()
        .filter_map(Value::as_str)
        .find(|arg| arg.starts_with("--input-ipc-client=fd://"));
    assert!(
        ipc_client
            .and_then(|arg| arg.strip_prefix("--input-ipc-client=fd://"))
            .and_then(|fd| fd.parse::<i32>().ok())
            .is_some(),
        "expected --input-ipc-client=fd://<N> in {started:?}"
    );
    assert!(
        !started
            .iter()
            .filter_map(Value::as_str)
            .any(|arg| arg.starts_with("--input-ipc-server=")),
        "must not pass --input-ipc-server in {started:?}"
    );
    assert!(!window.folder().join("mpv.sock").exists());
}

#[test]
fn closing_the_app_stops_only_its_own_mpv_not_another_instance() {
    let server = working();
    server.answer(
        &format!("/3/movie/1?{EXTRAS}"),
        200,
        r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
    );
    server.answer(
        "/stremio/secret-link/stream/movie/tt1160419.json",
        200,
        &json!({ "streams": [{ "url": server.url("/stremio/secret-link/play/v?path=ok") }] })
            .to_string(),
    );
    let first = Window::open_ready(&server);
    let second = first.reopen(&server);
    let pid_file = first.folder().with_file_name("mpv-a.pid");
    first.mpv(json!({
        "length": 9000.0,
        "at": [10.0, 700.0],
        "then": "pause",
        "pid_file": pid_file,
    }));

    thread::scope(|scope| {
        let caller = first.caller();
        let playing = scope.spawn(move || caller.call("play", dune()));
        let start = Instant::now();
        while first.call("place", dune()).unwrap() == Value::Null {
            assert!(start.elapsed() < Duration::from_secs(10));
            thread::sleep(Duration::from_millis(20));
        }
        let pid = wait_for_pid(&pid_file);

        // Closing the second instance sharing the same settings folder must not touch the first's mpv.
        second.close_app();
        thread::sleep(Duration::from_millis(100));
        assert!(process_alive(pid), "second instance stopped first's mpv");
        assert!(!first.told().contains(&json!(["quit"])));

        // Closing the first instance stops its own mpv cleanly.
        first.close_app();
        playing.join().unwrap().unwrap();
        assert!(!process_alive(pid));
    });
    assert!(first.told().contains(&json!(["quit"])));
}

#[test]
fn closing_the_app_stops_mpv_that_is_still_opening_or_hung() {
    let server = working();
    server.answer(
        &format!("/3/movie/1?{EXTRAS}"),
        200,
        r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
    );
    server.answer(
        "/stremio/secret-link/stream/movie/tt1160419.json",
        200,
        &json!({ "streams": [{ "url": server.url("/stremio/secret-link/play/v?path=ok") }] })
            .to_string(),
    );

    // Case 1: mpv is still opening and has not entered its IPC loop yet.
    let opening = Window::open_ready(&server);
    let opening_pid_file = opening.folder().with_file_name("mpv-opening.pid");
    opening.mpv(json!({
        "length": 9000.0,
        "at": [],
        "then": "pause",
        "pid_file": opening_pid_file,
        "opening_sleep": 30,
    }));
    thread::scope(|scope| {
        let caller = opening.caller();
        let playing = scope.spawn(move || caller.call("play", dune()));
        let pid = wait_for_pid(&opening_pid_file);
        assert!(process_alive(pid));
        opening.close_app();
        assert!(!process_alive(pid), "mpv stuck opening was left orphaned");
        let _ = playing.join().unwrap();
    });

    // Case 2: mpv is already playing but hung and ignores quit.
    let hung = Window::open_ready(&server);
    let hung_pid_file = hung.folder().with_file_name("mpv-hung.pid");
    hung.mpv(json!({
        "length": 9000.0,
        "at": [10.0, 500.0],
        "then": "pause",
        "pid_file": hung_pid_file,
        "ignore_quit": true,
    }));
    thread::scope(|scope| {
        let caller = hung.caller();
        let playing = scope.spawn(move || caller.call("play", dune()));
        let start = Instant::now();
        while hung.call("place", dune()).unwrap() == Value::Null {
            assert!(start.elapsed() < Duration::from_secs(10));
            thread::sleep(Duration::from_millis(20));
        }
        let pid = wait_for_pid(&hung_pid_file);
        hung.close_app();
        assert!(!process_alive(pid), "hung mpv was not stopped");
        playing.join().unwrap().unwrap();
    });
    assert!(hung.told().contains(&json!(["quit"])));
}

#[test]
fn sources_failures_never_leak_the_install_link() {
    let server = working();
    server.answer(
        &format!("/3/movie/1?{EXTRAS}"),
        200,
        r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
    );
    let list_path = "/stremio/secret-link/stream/movie/tt1160419.json";
    let window = Window::open_ready(&server);

    for (status, says) in [
        (404, "does not know this link"),
        (500, "did not answer"),
        (200, "did not answer"),
    ] {
        server.answer(
            list_path,
            status,
            if status == 200 { "not json" } else { "" },
        );
        let problem = window.call("sources", dune()).unwrap_err();
        let text = problem.as_str().unwrap();
        assert!(text.contains(says), "{status}: {problem}");
        assert!(
            !problem.to_string().contains("secret"),
            "{status}: {problem}"
        );
    }
}

#[test]
fn empty_or_unsafe_folder_uses_in_memory_databases_and_writes_no_files() {
    let server = working();
    let cwd = std::env::current_dir().unwrap();

    // Empty settings folder must use in-memory databases and never create files in cwd.
    let empty = Window::open_folder(PathBuf::from(""), &server);
    assert_eq!(
        empty
            .call("saved_search", json!({ "words": "dune" }))
            .unwrap(),
        Value::Null
    );
    assert_eq!(empty.call("place", dune()).unwrap(), Value::Null);
    for name in [
        "saved.sqlite",
        "saved.sqlite-wal",
        "saved.sqlite-shm",
        "places.sqlite",
        "places.sqlite-wal",
        "places.sqlite-shm",
    ] {
        assert!(
            !cwd.join(name).exists(),
            "empty folder created {name} in {}",
            cwd.display()
        );
    }

    // A folder path that is a regular file (cannot be made a private directory) also falls back to memory.
    let tmp = tempfile::tempdir().unwrap();
    let not_a_dir = tmp.path().join("not-a-dir");
    fs::write(&not_a_dir, b"keep").unwrap();
    let blocked = Window::open_folder(not_a_dir.clone(), &server);
    assert_eq!(
        blocked
            .call("saved_search", json!({ "words": "dune" }))
            .unwrap(),
        Value::Null
    );
    assert_eq!(blocked.call("place", dune()).unwrap(), Value::Null);
    assert_eq!(fs::read(&not_a_dir).unwrap(), b"keep");
    assert!(!tmp.path().join("saved.sqlite").exists());
    assert!(!tmp.path().join("places.sqlite").exists());
}

fn padded_json(prefix: &str, suffix: &str, total: usize) -> String {
    let fill = total - prefix.len() - suffix.len();
    let mut out = String::with_capacity(total);
    out.push_str(prefix);
    out.extend(std::iter::repeat_n('a', fill));
    out.push_str(suffix);
    assert_eq!(out.len(), total);
    out
}

#[test]
fn oversized_json_answers_are_refused_while_large_lists_still_work() {
    const MANIFEST_LIMIT: usize = 64 * 1024;
    const BODY_LIMIT: usize = 16 * 1024 * 1024;

    let server = working();
    let window = Window::open(&server);

    // Manifest at the exact limit succeeds.
    let exact_manifest = padded_json(
        r#"{"id":"com.codenamekaiju.addon","pad":""#,
        r#""}"#,
        MANIFEST_LIMIT,
    );
    server.answer("/stremio/exact/manifest.json", 200, &exact_manifest);
    assert!(
        window
            .call(
                "save_setup",
                json!({ "input": { "installLink": server.url("/stremio/exact/manifest.json"), "tmdbKey": KEY } })
            )
            .is_ok()
    );

    // Manifest one byte over the limit is refused, both with Content-Length and chunked.
    let big_manifest = padded_json(
        r#"{"id":"com.codenamekaiju.addon","pad":""#,
        r#""}"#,
        MANIFEST_LIMIT + 1,
    );
    server.answer("/stremio/big/manifest.json", 200, &big_manifest);
    server.chunked("/stremio/big-chunked/manifest.json", 200, &big_manifest);
    for path in [
        "/stremio/big/manifest.json",
        "/stremio/big-chunked/manifest.json",
    ] {
        let err = window
            .call(
                "save_setup",
                json!({ "input": { "installLink": server.url(path), "tmdbKey": KEY } }),
            )
            .unwrap_err();
        assert!(
            err["installLink"]
                .as_str()
                .unwrap_or_default()
                .contains("not Codename: Kaiju"),
            "{path}: {err}"
        );
    }

    // Large realistic stream lists (350 entries with long descriptions) are accepted with no entry cap.
    let ready = Window::open_ready(&server);
    server.answer(
        &format!("/3/movie/1?{EXTRAS}"),
        200,
        r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
    );
    let long_title = "x".repeat(400);
    let entries: Vec<_> = (0..350)
        .map(|i| {
            json!({
                "url": server.url(&format!("/stremio/secret-link/play/v?n={i}")),
                "name": format!("Copy {i}"),
                "title": long_title,
            })
        })
        .collect();
    let list_path = "/stremio/secret-link/stream/movie/tt1160419.json";
    server.answer(list_path, 200, &json!({ "streams": entries }).to_string());
    let listed = ready.call("sources", dune()).unwrap();
    assert_eq!(listed.as_array().unwrap().len(), 350);

    // Stream list one byte over 16 MiB is refused, both with Content-Length and chunked.
    let big_list = padded_json(
        r#"{"streams":[{"url":"/stremio/secret-link/play/v","title":""#,
        r#""}]}"#,
        BODY_LIMIT + 1,
    );
    server.answer(list_path, 200, &big_list);
    let err = ready.call("sources", dune()).unwrap_err();
    assert!(err.as_str().unwrap().contains("did not answer"), "{err}");

    server.chunked(list_path, 200, &big_list);
    let err = ready.call("sources", dune()).unwrap_err();
    assert!(err.as_str().unwrap().contains("did not answer"), "{err}");
    drop(big_list);

    // TMDB answer one byte over 16 MiB is refused, both with Content-Length and chunked.
    let big_tmdb = padded_json(r#"{"results":[],"pad":""#, r#""}"#, BODY_LIMIT + 1);
    let search_path = "/3/search/multi?query=huge&include_adult=false&api_key=secretkey";
    server.answer(search_path, 200, &big_tmdb);
    let err = ready
        .call("search", json!({ "words": "huge" }))
        .unwrap_err();
    assert!(err.as_str().unwrap().contains("did not answer"), "{err}");

    server.chunked(search_path, 200, &big_tmdb);
    let err = ready
        .call("search", json!({ "words": "huge" }))
        .unwrap_err();
    assert!(err.as_str().unwrap().contains("did not answer"), "{err}");
}

#[test]
fn install_links_with_login_are_refused_on_save_and_lead_to_setup_when_saved_before() {
    let server = working();
    let window = Window::open(&server);

    let with_login = [
        format!("http://user:pass@{}{LINK_PATH}", server.host()),
        format!("http://user@{}{LINK_PATH}", server.host()),
        format!("http://:pass@{}{LINK_PATH}", server.host()),
        "http://192.0.2.1@other.example/stremio/secret-link/manifest.json".to_owned(),
    ];
    for link in with_login {
        let err = window
            .call(
                "save_setup",
                json!({ "input": { "installLink": link, "tmdbKey": KEY } }),
            )
            .unwrap_err();
        assert!(
            err["installLink"]
                .as_str()
                .unwrap_or_default()
                .contains("not a full link"),
            "{link}: {err}"
        );
        assert_eq!(err["tmdbKey"], Value::Null);
        assert!(!err.to_string().contains("secret"), "{err}");
        assert!(!err.to_string().contains("pass"), "{err}");
    }
    assert_eq!(server.times_asked(LINK_PATH), 0);
    assert!(!window.folder().join("settings.json").exists());

    // A settings file saved earlier with a login leads to the setup page with a message, not a crash.
    fs::create_dir_all(window.folder()).unwrap();
    let saved_with_login = json!({
        "install_link": format!("http://user:pass@{}{LINK_PATH}", server.host()),
        "tmdb_key": KEY,
    });
    fs::write(
        window.folder().join("settings.json"),
        saved_with_login.to_string(),
    )
    .unwrap();

    let reopened = window.reopen(&server);
    let state = reopened.call("setup_state", json!({})).unwrap();
    assert_eq!(state["ready"], false);
    assert_eq!(state["kaijuHost"], Value::Null);
    assert!(state["problem"].as_str().unwrap().contains("can't be read"));
    assert!(!state.to_string().contains("secret"), "{state}");
    assert!(!state.to_string().contains("pass"), "{state}");

    // Saving fresh valid settings recovers cleanly.
    let recovered = reopened
        .call(
            "save_setup",
            json!({ "input": { "installLink": server.url(LINK_PATH), "tmdbKey": KEY } }),
        )
        .unwrap();
    assert_eq!(recovered["ready"], true);
    assert_eq!(recovered["kaijuHost"], server.host());
    assert_eq!(recovered["problem"], Value::Null);
}

#[test]
fn a_stuck_test_ends_by_itself_and_is_named_and_leaves_no_mpv() {
    if let Some(pid_file) = std::env::var_os(STUCK) {
        let window = Window::open_ready(&play::server());
        window.mpv(json!({
            "length": 9000.0,
            "at": [10.0],
            "then": "stay",
            "pid_file": PathBuf::from(pid_file),
            "ignore_quit": true,
        }));
        let _ = window.call("play", dune());
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let pid_file = dir.path().join("mpv.pid");
    let name = "safety::a_stuck_test_ends_by_itself_and_is_named_and_leaves_no_mpv";
    let run = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", name])
        .env(STUCK, &pid_file)
        // It cannot tidy up after itself, so its folders go with this one.
        .env("TMPDIR", dir.path())
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&run.stderr);
    assert!(!run.status.success(), "{said}");
    let waits = format!("{name} waits for the answer to `play`");
    assert!(said.contains(&waits), "{said}");
    let pid = wait_for_pid(&pid_file);
    let start = Instant::now();
    while process_alive(pid) {
        assert!(start.elapsed() < Duration::from_secs(10), "mpv stayed");
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn mpv_works_when_standard_descriptors_are_closed() {
    let log_path = std::env::var_os(LOG);
    let Some(log_path) = log_path else {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("child.log");
        let exe = std::env::current_exe().unwrap();
        let status = Command::new(&exe)
            .args([
                "--exact",
                "safety::mpv_works_when_standard_descriptors_are_closed",
                "--test-threads=1",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .env(LOG, &log)
            .status()
            .unwrap();
        let detail = fs::read_to_string(&log).unwrap_or_default();
        assert!(
            status.success(),
            "child with closed stdio failed ({status}): {detail}"
        );
        return;
    };

    std::panic::set_hook(Box::new(move |info| {
        let _ = fs::write(&log_path, info.to_string());
    }));

    let server = working();
    server.answer(
        &format!("/3/movie/1?{EXTRAS}"),
        200,
        r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
    );
    server.answer(
        "/stremio/secret-link/stream/movie/tt1160419.json",
        200,
        &json!({ "streams": [{ "url": server.url("/stremio/secret-link/play/v?path=ok") }] })
            .to_string(),
    );
    let window = Window::open_ready(&server);
    window.mpv(json!({ "length": 9000.0, "at": [10.0, 300.0], "then": "close" }));

    // Close descriptors 0..=2 inside this isolated test child right before `play` opens `mpv`.
    for fd in 0..=2 {
        // Safety: this isolated child opened `/dev/null` on 0..=2 and has no other user of them.
        drop(unsafe { OwnedFd::from_raw_fd(fd) });
    }
    let played = window.call("play", dune());
    let _restore: Vec<_> = (0..3)
        .map(|_| fs::File::open("/dev/null").unwrap())
        .collect();
    played.unwrap();

    let told = window.told();
    let started = told[0]["started"].as_array().unwrap();
    let fd: i32 = started
        .iter()
        .filter_map(Value::as_str)
        .find_map(|arg| arg.strip_prefix("--input-ipc-client=fd://"))
        .unwrap()
        .parse()
        .unwrap();
    assert!(fd >= 3, "child IPC descriptor was {fd}, expected >= 3");
    assert!(told.contains(&json!([
        "loadfile",
        server.url("/stremio/secret-link/play/v?path=ok")
    ])));
    assert_eq!(
        window.call("place", dune()).unwrap(),
        json!({ "at": 300.0, "of": 9000.0 })
    );
}

#[test]
fn journal_symlinks_are_refused_and_symlinked_parent_folder_still_works() {
    let server = working();
    server.answer(
        "/3/search/multi?query=dune&include_adult=false&api_key=secretkey",
        200,
        r#"{"results":[{"id":1,"media_type":"movie","title":"Dune","release_date":"2021-09-15","poster_path":"/dune.jpg"}]}"#,
    );
    server.answer(
        &format!("/3/movie/1?{EXTRAS}"),
        200,
        r#"{"title":"Dune","external_ids":{"imdb_id":"tt1160419"}}"#,
    );
    server.answer(
        "/stremio/secret-link/stream/movie/tt1160419.json",
        200,
        &json!({ "streams": [{ "url": server.url("/stremio/secret-link/play/v?path=ok") }] })
            .to_string(),
    );

    let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;

    // Symlink -journal files are refused without creating databases or touching the targets.
    let tmp = tempfile::tempdir().unwrap();
    let outside_saved = tmp.path().join("outside-saved-journal");
    let outside_places = tmp.path().join("outside-places-journal");
    fs::write(&outside_saved, b"keep-saved").unwrap();
    fs::write(&outside_places, b"keep-places").unwrap();
    fs::set_permissions(&outside_saved, Permissions::from_mode(0o644)).unwrap();
    fs::set_permissions(&outside_places, Permissions::from_mode(0o644)).unwrap();

    let dir = tmp.path().join("with-journal-symlinks");
    fs::create_dir(&dir).unwrap();
    symlink(&outside_saved, dir.join("saved.sqlite-journal")).unwrap();
    symlink(&outside_places, dir.join("places.sqlite-journal")).unwrap();

    let blocked = Window::open_folder(dir.clone(), &server);
    blocked
        .call(
            "save_setup",
            json!({ "input": { "installLink": server.url(LINK_PATH), "tmdbKey": KEY } }),
        )
        .unwrap();
    blocked.mpv(json!({ "length": 9000.0, "at": [400.0], "then": "close" }));
    blocked.call("search", json!({ "words": "dune" })).unwrap();
    blocked.call("play", dune()).unwrap();
    assert!(!dir.join("saved.sqlite").exists());
    assert!(!dir.join("places.sqlite").exists());
    assert_eq!(fs::read(&outside_saved).unwrap(), b"keep-saved");
    assert_eq!(fs::read(&outside_places).unwrap(), b"keep-places");
    assert_eq!(mode(&outside_saved), 0o644);
    assert_eq!(mode(&outside_places), 0o644);

    // A settings folder reached through a symlinked home or config directory still persists on disk.
    let real_home = tmp.path().join("real-home");
    fs::create_dir(&real_home).unwrap();
    let link_home = tmp.path().join("link-home");
    symlink(&real_home, &link_home).unwrap();
    let folder = link_home.join("settings");

    let linked = Window::open_folder(folder.clone(), &server);
    linked
        .call(
            "save_setup",
            json!({ "input": { "installLink": server.url(LINK_PATH), "tmdbKey": KEY } }),
        )
        .unwrap();
    linked.mpv(json!({ "length": 9000.0, "at": [400.0], "then": "close" }));
    linked.call("search", json!({ "words": "dune" })).unwrap();
    linked.call("play", dune()).unwrap();

    let real_settings = real_home.join("settings");
    assert_eq!(mode(&real_settings), 0o700);
    assert_eq!(mode(&real_settings.join("saved.sqlite")), 0o600);
    assert_eq!(mode(&real_settings.join("places.sqlite")), 0o600);

    let reopened = Window::open_folder(folder, &server);
    assert!(
        reopened
            .call("saved_search", json!({ "words": "dune" }))
            .unwrap()
            .is_array()
    );
    assert_eq!(
        reopened.call("place", dune()).unwrap(),
        json!({ "at": 400.0, "of": 9000.0 })
    );
}
