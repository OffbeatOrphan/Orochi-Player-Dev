//! Setup, through the commands the setup page calls.

mod stand_in;

use std::fs;
use std::os::unix::fs::PermissionsExt;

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
fn a_link_without_its_last_part_works() {
    let server = working();
    let window = Window::open(&server);
    let link = server.url("/stremio/secret-link/");
    assert!(window.call("save_setup", input(&link, KEY)).is_ok());
}

#[test]
fn an_empty_field_keeps_what_is_saved() {
    let server = working();
    let window = Window::open(&server);
    window
        .call("save_setup", input(&server.url(LINK_PATH), KEY))
        .unwrap();
    assert!(window.call("save_setup", input("", "")).is_ok());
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
    fs::write(window.folder().join("settings.json"), "{ half").unwrap();
    let window = window.reopen(&server);
    let state = window.call("setup_state", json!({})).unwrap();
    assert_eq!(state["ready"], false);
    assert!(state["problem"].as_str().unwrap().contains("can't be read"));
    assert!(
        window
            .call("save_setup", input(&server.url(LINK_PATH), KEY))
            .is_ok()
    );
}
