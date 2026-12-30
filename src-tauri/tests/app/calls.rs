//! Writes down real calls of every command for the screens' side, whose types are checked against them.
//! A new command needs its calls in `every_command_answers_as_the_screens_are_told`, one for each shape of answer.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use serde_json::{Value, json};

use crate::stand_in::{KEY, LINK_PATH, StandIn, Window};
use crate::title_page;

const FILE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../ui/src/calls.test-d.ts");
const STEP: &str = "If the command changed, change its calls in src-tauri/tests/app/calls.rs, then run `npm run calls`.";
const TOP: &str = "// Written by `npm run calls` from the core's own answers. Change src-tauri/tests/app/calls.rs, not this.
import { assertType, describe, test } from 'vitest';
import type { Call, Commands } from './titan';

describe('ui/src/titan.ts is as the core answers (if not, change it, or change the core and run `npm run calls`)', () => {
";

#[test]
fn every_command_answers_as_the_screens_are_told() {
    let server = server();
    let mut calls = Calls::default();

    let new = Window::open(&server);
    calls.answers(&new, "setup_state", json!({}));
    calls.answers(&new, "warm_up", json!({}));
    let input = |link: &str, key: &str| json!({ "input": { "installLink": link, "tmdbKey": key } });
    calls.fails(&new, "save_setup", input("", ""));
    calls.answers(&new, "save_setup", input(&server.url(LINK_PATH), KEY));

    let no_folder = Window::open_folder(PathBuf::new(), &server);
    calls.answers(&no_folder, "setup_state", json!({}));
    let working = input(&server.url(LINK_PATH), KEY);
    calls.fails(&no_folder, "save_setup", working);

    let window = Window::open_ready(&server);
    let dune = json!({ "words": "dune" });
    calls.answers(&window, "saved_search", dune.clone());
    calls.answers(&window, "search", dune.clone());
    calls.answers(&window, "saved_search", dune);
    calls.fails(&window, "search", json!({ "words": "unknown" }));

    let movie = json!({ "kind": "movie", "id": 1 });
    calls.answers(&window, "saved_title_page", movie.clone());
    calls.answers(&window, "title_page", movie.clone());
    calls.answers(&window, "saved_title_page", movie);
    let series = json!({ "kind": "series", "id": 1 });
    calls.answers(&window, "title_page", series);
    calls.fails(&window, "title_page", json!({ "kind": "movie", "id": 2 }));

    let season = json!({ "id": 1, "season": 1 });
    calls.answers(&window, "saved_season", season.clone());
    calls.answers(&window, "season", season.clone());
    calls.answers(&window, "saved_season", season);
    calls.fails(&window, "season", json!({ "id": 1, "season": 9 }));

    window.mpv(json!({ "length": 9000.0, "at": [4000.5], "then": "close" }));
    let movie = json!({ "kind": "movie", "id": 1, "name": "Dune", "episode": null });
    // Codename: Kaiju has a list for the first episode only.
    let episode = |number: u32| json!({ "kind": "series", "id": 1, "name": "Severance", "episode": { "season": 1, "number": number } });
    calls.answers(&window, "place", json!({ "choice": movie }));
    // The core says so when a number comes before its list, so this also shows that it reads the number.
    calls.fails(&window, "play", json!({ "choice": movie, "source": 1 }));
    calls.answers(&window, "play", json!({ "choice": movie }));
    calls.answers(&window, "place", json!({ "choice": movie }));
    calls.answers(&window, "saved_left_off", json!({ "id": 1 }));
    calls.answers(&window, "left_off", json!({ "id": 1 }));
    for command in ["prepare", "sources", "play"] {
        calls.answers(&window, command, json!({ "choice": episode(1) }));
        calls.fails(&window, command, json!({ "choice": episode(2) }));
    }
    calls.answers(&window, "saved_left_off", json!({ "id": 1 }));
    calls.answers(&window, "left_off", json!({ "id": 1 }));

    calls.compare(&server);
}

fn server() -> StandIn {
    let server = title_page::server();
    let found = r#"{"results":[
        {"id":1,"media_type":"movie","title":"Dune","release_date":"2021-09-15","poster_path":"/dune.jpg"},
        {"id":1,"media_type":"tv","name":"Severance","first_air_date":null,"poster_path":null}]}"#;
    let search = "/3/search/multi?query=dune&include_adult=false&api_key=secretkey";
    server.answer(search, 200, found);
    let entry = "/stremio/secret-link/play/stream/play-entry";
    let list = json!({ "streams": [{ "name": "4K", "title": "Remux", "url": server.url(entry) }] });
    for title in ["movie/tt1160419", "series/tmdb:1:1:1"] {
        let path = format!("/stremio/secret-link/stream/{title}.json");
        server.answer(&path, 200, &list.to_string());
    }
    let video = server.url("/stremio/secret-link/play/v?path=x");
    server.redirect(entry, 302, &video);
    server
}

/// The calls of each command, in the order they were made.
#[derive(Default)]
struct Calls(BTreeMap<&'static str, Vec<Value>>);

impl Calls {
    fn answers(&mut self, window: &Window, command: &'static str, given: Value) {
        let answer = window
            .call(command, given.clone())
            .unwrap_or_else(|problem| {
                panic!("`{command}` failed when given {given}: {problem}. {STEP}")
            });
        let call = json!({ "given": given, "answers": answer });
        self.0.entry(command).or_default().push(call);
    }

    fn fails(&mut self, window: &Window, command: &'static str, given: Value) {
        let Err(problem) = window.call(command, given.clone()) else {
            panic!("`{command}` did not fail when given {given}. {STEP}");
        };
        let call = json!({ "given": given, "fails": problem });
        self.0.entry(command).or_default().push(call);
    }

    fn compare(&self, server: &StandIn) {
        let before = fs::read_to_string(FILE).unwrap_or_default();
        let mut now = TOP.to_owned();
        let mut changed = Vec::new();
        for (command, calls) in &self.0 {
            let calls = serde_json::to_string_pretty(calls).unwrap();
            // The stand-in's address is another one each time.
            let calls = calls.replace(&server.host(), "house:1337");
            let test = format!(
                "test('{command}', () => {{\nassertType<Call<'{command}'>[]>({calls});\n}});\n\n"
            );
            if !before.contains(&test) {
                changed.push(*command);
            }
            now += &test;
        }
        let all: String = self.0.keys().map(|name| format!("{name}: 0, ")).collect();
        now += &format!(
            "test('no command is without its calls in src-tauri/tests/app/calls.rs', () => {{\nassertType<Record<keyof Commands, 0>>({{ {all}}});\n}});\n}});\n"
        );
        if std::env::var_os("WRITE_CALLS").is_some() {
            fs::write(FILE, now).unwrap();
            return;
        }
        assert!(
            before == now,
            "ui/src/calls.test-d.ts is not what the core answers now. Changed: {changed:?} (none: one is gone). \
             Run `npm run calls`: it writes the file anew and shows what ui/src/titan.ts must change."
        );
    }
}
