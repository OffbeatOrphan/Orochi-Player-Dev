//! Setup, through the commands the setup page calls.

mod stand_in;

use std::ffi::OsString;
use std::fs::{self, Permissions};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::PathBuf;
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};
use stand_in::{StandIn, Window};

const KAIJU: &str = r#"{"id":"com.codenamekaiju.addon","name":"Codename: Kaiju"}"#;
const LINK_PATH: &str = "/stremio/secret-link/manifest.json";
const KEY: &str = "secretkey";

fn working() -> StandIn {
    let server = StandIn::start();
    server.answer(LINK_PATH, 200, KAIJU);
    server.answer("/3/configuration?api_key=secretkey", 200, "{}");
    server
}

fn input(link: &str, key: &str) -> Value {
    json!({ "input": { "installLink": link, "tmdbKey": key } })
}

#[test]
fn a_first_start_asks_for_setup() {
    let window = Window::open(&working());
    let state = window.call("setup_state", json!({})).unwrap();
    assert_eq!(
        state,
        json!({ "ready": false, "kaijuHost": null, "problem": null })
    );
}

#[test]
fn a_working_link_and_key_are_saved_for_the_next_start() {
    let server = working();
    let window = Window::open(&server);
    let state = window
        .call("save_setup", input(&server.url(LINK_PATH), KEY))
        .unwrap();
    assert_eq!(state["ready"], true);
    assert_eq!(state["kaijuHost"], server.host());

    let again = window.reopen(&server);
    let state = again.call("setup_state", json!({})).unwrap();
    assert_eq!(state["ready"], true);
}

#[test]
fn only_the_user_can_read_the_settings() {
    let server = working();
    let window = Window::open(&server);
    window
        .call("save_setup", input(&server.url(LINK_PATH), KEY))
        .unwrap();
    let mode = |path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(window.folder()), 0o700);
    assert_eq!(mode(window.folder().join("settings.json")), 0o600);
}

#[test]
fn the_screens_never_get_the_link_or_the_key() {
    let server = working();
    let window = Window::open(&server);
    let saved = window
        .call("save_setup", input(&server.url(LINK_PATH), KEY))
        .unwrap();
    let state = window.call("setup_state", json!({})).unwrap();
    for shown in [saved.to_string(), state.to_string()] {
        assert!(!shown.contains("secret"), "{shown}");
    }
}

#[test]
fn a_link_without_its_last_part_or_with_a_trailing_slash_works() {
    let server = working();
    let window = Window::open(&server);
    let link = server.url("/stremio/secret-link/");
    assert!(window.call("save_setup", input(&link, KEY)).is_ok());

    let with_slash = server.url("/stremio/secret-link/manifest.json/");
    assert!(window.call("save_setup", input(&with_slash, KEY)).is_ok());
    let saved = fs::read_to_string(window.folder().join("settings.json")).unwrap();
    assert!(saved.contains(&format!("\"{}\"", server.url(LINK_PATH))));
}

#[test]
fn an_empty_field_keeps_what_is_saved() {
    let server = working();
    let second_path = "/stremio/second-link/manifest.json";
    server.answer(second_path, 200, KAIJU);
    server.answer("/3/configuration", 200, "{}");

    let window = Window::open(&server);
    window
        .call("save_setup", input(&server.url(LINK_PATH), KEY))
        .unwrap();

    // Replacing only the install link keeps the saved TMDB key on disk and on restart.
    window
        .call("save_setup", input(&server.url(second_path), ""))
        .unwrap();
    let after_link = window.reopen(&server);
    assert!(after_link.call("save_setup", input("", "")).is_ok());
    assert!(server.asked(second_path, ""));
    assert!(server.asked("/3/configuration?api_key=secretkey", ""));
    let saved = fs::read_to_string(window.folder().join("settings.json")).unwrap();
    assert!(saved.contains(second_path));
    assert!(saved.contains(KEY));

    // Replacing only the TMDB key keeps the saved install link on disk and on restart.
    after_link
        .call("save_setup", input("", "eyJsecond"))
        .unwrap();
    let after_key = window.reopen(&server);
    assert!(after_key.call("save_setup", input("", "")).is_ok());
    assert!(server.asked("/3/configuration", "authorization: Bearer eyJsecond"));
    let saved = fs::read_to_string(window.folder().join("settings.json")).unwrap();
    assert!(saved.contains(second_path));
    assert!(saved.contains("eyJsecond"));
}

#[test]
fn a_long_key_goes_in_the_header() {
    let server = working();
    server.answer("/3/configuration", 200, "{}");
    let window = Window::open(&server);
    window
        .call("save_setup", input(&server.url(LINK_PATH), "eyJsecret"))
        .unwrap();
    assert!(server.asked("/3/configuration", "authorization: Bearer eyJsecret"));
}

#[test]
fn each_problem_stands_beside_its_field_and_nothing_is_saved() {
    let server = working();
    server.answer("/stremio/old/manifest.json", 404, "");
    server.answer("/other/manifest.json", 200, r#"{"id":"another.addon"}"#);
    server.answer("/page/manifest.json", 200, "<html>");
    server.answer("/broken/manifest.json", 503, "");
    server.answer("/3/configuration?api_key=secretwrong", 401, "{}");
    server.answer("/3/configuration?api_key=secretbusy", 500, "");
    let window = Window::open(&server);

    let links = [
        ("".to_owned(), "Paste your install link"),
        ("kaiju".to_owned(), "not a full link"),
        (
            "stremio://host/x/manifest.json".to_owned(),
            "not a full link",
        ),
        (
            server.url("/stremio/old/manifest.json"),
            "does not know this link",
        ),
        (server.url("/other/manifest.json"), "not Codename: Kaiju"),
        (server.url("/page/manifest.json"), "not Codename: Kaiju"),
        (server.url("/broken/manifest.json"), "did not answer"),
        (
            "http://127.0.0.1:1/secret/manifest.json".to_owned(),
            "did not answer",
        ),
    ];
    for (link, says) in links {
        let problems = window.call("save_setup", input(&link, KEY)).unwrap_err();
        let text = problems["installLink"].as_str().unwrap_or_default();
        assert!(text.contains(says), "{link}: {problems}");
        assert_eq!(problems["tmdbKey"], Value::Null);
        assert!(!problems.to_string().contains("secret"), "{problems}");
    }
    let keys = [
        ("", "Paste your TMDB key"),
        ("secretwrong", "does not accept"),
        ("secretbusy", "did not answer"),
        ("eyJsecret\nwrapped", "does not accept"),
        ("eyJsecret\u{200b}hidden", "does not accept"),
        ("eyJsecret space", "does not accept"),
    ];
    for (key, says) in keys {
        let problems = window
            .call("save_setup", input(&server.url(LINK_PATH), key))
            .unwrap_err();
        let text = problems["tmdbKey"].as_str().unwrap_or_default();
        assert!(text.contains(says), "{key}: {problems}");
        assert_eq!(problems["installLink"], Value::Null);
        assert!(!problems.to_string().contains("secret"), "{problems}");
    }

    // Both fields failing at once reports both problems together.
    let both_empty = window.call("save_setup", input("", "")).unwrap_err();
    assert!(
        both_empty["installLink"]
            .as_str()
            .unwrap_or_default()
            .contains("Paste your install link")
    );
    assert!(
        both_empty["tmdbKey"]
            .as_str()
            .unwrap_or_default()
            .contains("Paste your TMDB key")
    );
    let both_bad = window
        .call(
            "save_setup",
            input(&server.url("/stremio/old/manifest.json"), "secretwrong"),
        )
        .unwrap_err();
    assert!(
        both_bad["installLink"]
            .as_str()
            .unwrap_or_default()
            .contains("does not know this link")
    );
    assert!(
        both_bad["tmdbKey"]
            .as_str()
            .unwrap_or_default()
            .contains("does not accept")
    );
    assert!(!both_bad.to_string().contains("secret"), "{both_bad}");
    assert!(!window.folder().join("settings.json").exists());
}

#[test]
fn a_failed_change_keeps_the_working_settings() {
    let server = working();
    let window = Window::open(&server);
    window
        .call("save_setup", input(&server.url(LINK_PATH), KEY))
        .unwrap();
    window.call("save_setup", input("kaiju", "")).unwrap_err();
    let state = window
        .reopen(&server)
        .call("setup_state", json!({}))
        .unwrap();
    assert_eq!(state["kaijuHost"], server.host());
}

#[test]
fn settings_that_cannot_be_read_are_asked_for_again() {
    let server = working();
    let window = Window::open(&server);
    fs::create_dir_all(window.folder()).unwrap();
    fs::set_permissions(window.folder(), Permissions::from_mode(0o755)).unwrap();
    let file = window.folder().join("settings.json");
    fs::write(&file, "{ half").unwrap();
    fs::set_permissions(&file, Permissions::from_mode(0o644)).unwrap();
    let window = window.reopen(&server);
    let state = window.call("setup_state", json!({})).unwrap();
    assert_eq!(state["ready"], false);
    assert!(state["problem"].as_str().unwrap().contains("can't be read"));
    let mode = |path: &std::path::Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&window.folder()), 0o700);
    assert_eq!(mode(&file), 0o600);
    assert!(
        window
            .call("save_setup", input(&server.url(LINK_PATH), KEY))
            .is_ok()
    );
    assert_eq!(mode(&window.folder()), 0o700);
    assert_eq!(mode(&file), 0o600);
}

#[test]
fn redirects_are_never_followed_for_either_service() {
    let target = StandIn::start();
    target.answer("/kaiju", 200, KAIJU);
    target.answer("/tmdb", 200, "{}");

    let server = working();
    let link_redir = "/stremio/moved/manifest.json";
    server.redirect(link_redir, 302, &target.url("/kaiju"));
    let window = Window::open(&server);
    let link_err = window
        .call("save_setup", input(&server.url(link_redir), KEY))
        .unwrap_err();
    assert!(
        link_err["installLink"]
            .as_str()
            .unwrap_or_default()
            .contains("not Codename: Kaiju")
    );
    assert_eq!(target.request_count(), 0);

    let tmdb_redir = StandIn::start();
    tmdb_redir.answer(LINK_PATH, 200, KAIJU);
    tmdb_redir.redirect(
        "/3/configuration?api_key=secretkey",
        302,
        &target.url("/tmdb"),
    );
    let window = Window::open(&tmdb_redir);
    let tmdb_err = window
        .call("save_setup", input(&tmdb_redir.url(LINK_PATH), KEY))
        .unwrap_err();
    assert!(
        tmdb_err["tmdbKey"]
            .as_str()
            .unwrap_or_default()
            .contains("did not answer")
    );
    assert_eq!(target.request_count(), 0);
}

#[test]
fn loose_existing_settings_are_tightened_and_symlinks_are_refused() {
    let server = working();
    let window = Window::open(&server);
    window
        .call("save_setup", input(&server.url(LINK_PATH), KEY))
        .unwrap();
    let file = window.folder().join("settings.json");
    fs::set_permissions(window.folder(), Permissions::from_mode(0o755)).unwrap();
    fs::set_permissions(&file, Permissions::from_mode(0o644)).unwrap();

    let reopened = window.reopen(&server);
    let state = reopened.call("setup_state", json!({})).unwrap();
    assert_eq!(state["ready"], true);
    let mode = |path: &std::path::Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&window.folder()), 0o700);
    assert_eq!(mode(&file), 0o600);

    // A symlink settings folder is refused on read and on save.
    let tmp = tempfile::tempdir().unwrap();
    let real_dir = tmp.path().join("real");
    fs::create_dir(&real_dir).unwrap();
    let link_dir = tmp.path().join("link-settings");
    symlink(&real_dir, &link_dir).unwrap();
    let linked = Window::open_folder(link_dir, &server);
    let state = linked.call("setup_state", json!({})).unwrap();
    assert_eq!(state["ready"], false);
    assert!(state["problem"].as_str().unwrap().contains("can't be read"));
    let err = linked
        .call("save_setup", input(&server.url(LINK_PATH), KEY))
        .unwrap_err();
    assert!(
        err["other"]
            .as_str()
            .unwrap()
            .contains("could not be saved")
    );

    // A symlink settings.json inside a real folder is refused on read and on save.
    let folder = tmp.path().join("with-symlink-file");
    fs::create_dir(&folder).unwrap();
    let outside = tmp.path().join("outside.json");
    fs::write(
        &outside,
        format!(
            r#"{{"install_link":"{}","tmdb_key":"{KEY}"}}"#,
            server.url(LINK_PATH)
        ),
    )
    .unwrap();
    symlink(&outside, folder.join("settings.json")).unwrap();
    let linked_file = Window::open_folder(folder, &server);
    let state = linked_file.call("setup_state", json!({})).unwrap();
    assert_eq!(state["ready"], false);
    assert!(state["problem"].as_str().unwrap().contains("can't be read"));
    let err = linked_file
        .call("save_setup", input(&server.url(LINK_PATH), KEY))
        .unwrap_err();
    assert!(
        err["other"]
            .as_str()
            .unwrap()
            .contains("could not be saved")
    );
}

#[test]
fn empty_settings_folder_is_refused() {
    let server = working();
    let window = Window::open_folder(PathBuf::from(""), &server);
    let state = window.call("setup_state", json!({})).unwrap();
    assert_eq!(state["ready"], false);
    assert!(state["problem"].as_str().unwrap().contains("can't be read"));
    let err = window
        .call("save_setup", input(&server.url(LINK_PATH), KEY))
        .unwrap_err();
    assert!(
        err["other"]
            .as_str()
            .unwrap()
            .contains("could not be saved")
    );
}

#[test]
fn overlapping_saves_run_one_at_a_time() {
    let server = working();
    server.answer("/3/configuration", 200, "{}");
    let hold = server.hold(LINK_PATH);
    let window = Window::open(&server);
    let first_caller = window.caller();
    let second_caller = window.caller();
    let first_url = server.url(LINK_PATH);

    let first = thread::spawn(move || first_caller.call("save_setup", input(&first_url, KEY)));
    hold.wait_arrived();

    // Starts while the first save is still in flight, keeping the link the first save is writing.
    let second = thread::spawn(move || second_caller.call("save_setup", input("", "eyJsecond")));
    thread::sleep(Duration::from_millis(80));
    hold.release();

    assert!(first.join().unwrap().is_ok());
    assert!(second.join().unwrap().is_ok());

    let reopened = window.reopen(&server);
    assert!(reopened.call("save_setup", input("", "")).is_ok());
    assert!(server.asked("/3/configuration", "authorization: Bearer eyJsecond"));
}

#[test]
fn settings_folder_ignores_empty_override_and_uses_non_empty_one() {
    let default_dir = Some(PathBuf::from("/example/config"));
    let id = "io.github.offbeatorphan.orochiplayer";

    assert_eq!(
        orochi_player::settings_folder(Some(OsString::from("")), default_dir.clone(), id),
        PathBuf::from("/example/config/io.github.offbeatorphan.orochiplayer")
    );
    assert_eq!(
        orochi_player::settings_folder(None, default_dir.clone(), id),
        PathBuf::from("/example/config/io.github.offbeatorphan.orochiplayer")
    );
    assert_eq!(
        orochi_player::settings_folder(Some(OsString::from("/example/custom")), default_dir, id),
        PathBuf::from("/example/custom")
    );
}

#[test]
fn window_only_allows_the_apps_own_origins() {
    for allowed in [
        "tauri://localhost/",
        "tauri://localhost/index.html",
        "http://tauri.localhost/",
        "http://tauri.localhost/index.html",
        "http://localhost:5173/",
    ] {
        let url: tauri::Url = allowed.parse().unwrap();
        assert!(
            orochi_player::allows_navigation(&url),
            "should allow {allowed}"
        );
    }
    for blocked in [
        "https://example.com/",
        "http://localhost:1337/stremio/x/manifest.json",
        "http://tauri.localhost.example.com/",
        "file:///etc/hosts",
        "data:text/html,hi",
    ] {
        let url: tauri::Url = blocked.parse().unwrap();
        assert!(
            !orochi_player::allows_navigation(&url),
            "should block {blocked}"
        );
    }
}

#[test]
fn window_config_and_capabilities_are_locked_down() {
    let caps: Value = serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
    let permissions = caps["permissions"].as_array().unwrap();
    assert!(!permissions.iter().any(|p| p == "core:default"));
    assert!(permissions.iter().any(|p| p == "core:window:allow-close"));

    let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(conf["app"]["windows"][0]["create"], false);
    let security = &conf["app"]["security"];
    assert_eq!(security["freezePrototype"], true);
    let csp = security["csp"].as_str().unwrap();
    assert!(!csp.contains("unsafe-inline"));
    for directive in [
        "default-src 'none'",
        "style-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "object-src 'none'",
        "frame-ancestors 'none'",
    ] {
        assert!(csp.contains(directive), "csp missing {directive}: {csp}");
    }
    let dev_csp = security["devCsp"].as_str().unwrap();
    for directive in [
        "ws://localhost:5173",
        "http://localhost:5173",
        "base-uri 'none'",
        "form-action 'none'",
        "object-src 'none'",
        "frame-ancestors 'none'",
    ] {
        assert!(
            dev_csp.contains(directive),
            "devCsp missing {directive}: {dev_csp}"
        );
    }

    // Opening the main window from the real config succeeds with create: false.
    let server = working();
    let dir = tempfile::tempdir().unwrap();
    let titan = titan_tree::TitanTree::new(dir.path().join("settings"), server.url("/3"));
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    let window_cfg = serde_json::from_value(conf["app"]["windows"][0].clone()).unwrap();
    context.config_mut().app.windows.push(window_cfg);
    let built = orochi_player::app(tauri::test::mock_builder(), titan)
        .build(context)
        .unwrap();
    orochi_player::open_main_window(&built).unwrap();
    assert!(tauri::Manager::get_webview_window(&built, "main").is_some());
}
