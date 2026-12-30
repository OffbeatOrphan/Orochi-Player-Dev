use serde_json::{Value, json};

use crate::stand_in::{StandIn, Window, working};

const EXTRAS: &str =
    "append_to_response=external_ids%2Cimages&include_image_language=en%2Cnull&api_key=secretkey";
const MOVIE: &str = r#"{"title":"Dune","overview":"Sand.","release_date":"2021-09-15","runtime":155,
    "genres":[{"name":"Science Fiction"},{"name":"Adventure"},{"name":"Drama"}],"vote_average":7.788,"vote_count":16541,
    "backdrop_path":"/back.jpg","images":{"logos":[
        {"file_path":"/plain.png","iso_639_1":null},{"file_path":"/drawn.svg","iso_639_1":"en"},{"file_path":"/logo.png","iso_639_1":"en"}]},
    "external_ids":{"imdb_id":"tt1160419"}}"#;
const SERIES: &str = r#"{"name":"Severance","overview":"Work.","first_air_date":"2022-02-17","genres":[],"vote_average":0,"vote_count":0,
    "backdrop_path":null,"images":{"logos":[]},"external_ids":{"imdb_id":null},
    "seasons":[{"season_number":0,"name":"Specials"},{"season_number":1,"name":"Season 1"},{"season_number":2,"name":"Season 2"}]}"#;
const SEASON: &str = r#"{"episodes":[
    {"episode_number":1,"name":"Good News","overview":"Mark leads.","runtime":57,"still_path":"/still.jpg"},
    {"episode_number":2,"name":"Half Loop","overview":"","runtime":null,"still_path":null}]}"#;

pub fn server() -> StandIn {
    let server = working();
    server.answer(&format!("/3/movie/1?{EXTRAS}"), 200, MOVIE);
    server.answer(&format!("/3/tv/1?{EXTRAS}"), 200, SERIES);
    server.answer("/3/tv/1/season/1?api_key=secretkey", 200, SEASON);
    server
}

fn page(window: &Window, command: &str, kind: &str) -> Result<Value, Value> {
    window.call(command, json!({ "kind": kind, "id": 1 }))
}

#[test]
fn a_movie_page_has_its_pictures_and_one_line_of_facts() {
    let window = Window::open_ready(&server());
    let page = page(&window, "title_page", "movie").unwrap();
    assert_eq!(
        page,
        json!({
            "name": "Dune",
            "summary": "Sand.",
            "facts": ["2021", "2 h 35 min", "Science Fiction", "Adventure", "7.8 on TMDB"],
            "backdrop": "https://image.tmdb.org/t/p/w1280/back.jpg",
            "logo": "https://image.tmdb.org/t/p/w500/logo.png",
            "seasons": [],
            "imdb": "tt1160419"
        })
    );
}

#[test]
fn a_series_page_lists_its_seasons_with_specials_last_and_leaves_out_what_is_not_known() {
    let window = Window::open_ready(&server());
    let page = page(&window, "title_page", "series").unwrap();
    assert_eq!(page["facts"], json!(["2022"]));
    assert_eq!(page["logo"], Value::Null);
    let seasons = json!([
        { "number": 1, "name": "Season 1" }, { "number": 2, "name": "Season 2" }, { "number": 0, "name": "Specials" }
    ]);
    assert_eq!(page["seasons"], seasons);
}

#[test]
fn a_season_lists_its_episodes() {
    let window = Window::open_ready(&server());
    let season = json!({ "id": 1, "season": 1 });
    let episodes = window.call("season", season.clone()).unwrap();
    assert_eq!(
        episodes,
        json!([
            { "season": 1, "number": 1, "name": "Good News", "summary": "Mark leads.", "length": "57 min",
              "still": "https://image.tmdb.org/t/p/w300/still.jpg" },
            { "season": 1, "number": 2, "name": "Half Loop", "summary": "", "length": null, "still": null }
        ])
    );
    assert_eq!(window.call("saved_season", season).unwrap(), episodes);
}

#[test]
fn a_page_seen_before_is_there_after_a_restart_and_a_series_never_passes_for_a_movie() {
    let server = server();
    let window = Window::open_ready(&server);
    let seen = page(&window, "title_page", "movie").unwrap();
    let window = window.reopen(&server);
    assert_eq!(page(&window, "saved_title_page", "movie").unwrap(), seen);
    let series = page(&window, "saved_title_page", "series").unwrap();
    assert_eq!(series, Value::Null);
}
