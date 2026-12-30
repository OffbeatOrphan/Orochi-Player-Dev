use rusqlite::Connection;
use serde_json::{Value, json};

use crate::stand_in::Window;
use crate::title_page;

#[test]
fn the_newest_5000_answers_are_kept_and_the_oldest_goes() {
    let server = title_page::server();
    let window = Window::open_ready(&server);
    let movie = json!({ "kind": "movie", "id": 1 });
    window.call("title_page", movie.clone()).unwrap();
    // Newer answers of other searches, as many as fit beside the page.
    let later = |window: &Window, from: u32, to: u32| {
        let db = Connection::open(window.folder().join("saved.sqlite")).unwrap();
        db.execute(
            "WITH RECURSIVE n(i) AS (VALUES (?1) UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
             INSERT INTO answers (name, answer, at) SELECT 'search:' || i, '[]', unixepoch() + i FROM n",
            [from, to],
        )
        .unwrap();
    };
    later(&window, 1, 4999);
    let window = window.reopen(&server);
    let kept = window.call("saved_title_page", movie.clone()).unwrap();
    assert_eq!(kept["name"], "Dune");

    later(&window, 5000, 5000);
    let window = window.reopen(&server);
    let gone = window.call("saved_title_page", movie).unwrap();
    assert_eq!(gone, Value::Null);
    for words in ["1", "5000"] {
        let kept = window.call("saved_search", json!({ "words": words }));
        assert_eq!(kept, Ok(json!([])));
    }
}
