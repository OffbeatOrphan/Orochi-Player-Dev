//! What was fetched before, so a page seen before is there at once.

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::settings::{prepare_private_db, tighten_private_db};

/// How many answers are kept. The ones saved longest ago go first.
const KEPT: u32 = 5000;
const FILE: &str = "saved.sqlite";

pub(crate) struct Saved(Mutex<Connection>);

impl Saved {
    /// A disk that can't be written only means nothing is there at once next time.
    pub fn open(folder: &Path) -> Self {
        let on_disk = prepare_private_db(folder, FILE).ok().and_then(|path| {
            let db = Self::ready(Connection::open(path)).ok()?;
            tighten_private_db(folder, FILE);
            Some(db)
        });
        let db = on_disk.unwrap_or_else(|| {
            Self::ready(Connection::open_in_memory()).expect("a database in memory always opens")
        });
        Self(Mutex::new(db))
    }

    fn ready(db: rusqlite::Result<Connection>) -> rusqlite::Result<Connection> {
        let db = db?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             CREATE TABLE IF NOT EXISTS answers (name TEXT PRIMARY KEY, answer TEXT NOT NULL, at INTEGER NOT NULL DEFAULT (unixepoch()));",
        )?;
        db.execute(
            "DELETE FROM answers WHERE name NOT IN (SELECT name FROM answers ORDER BY at DESC LIMIT ?1)",
            [KEPT],
        )?;
        Ok(db)
    }

    /// Nothing when it was never saved, or was saved by a Version that wrote it another way.
    pub fn get<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        let db = self.0.lock().unwrap();
        let answer: Option<String> = db
            .query_row(
                "SELECT answer FROM answers WHERE name = ?1",
                [name],
                |row| row.get(0),
            )
            .optional()
            .ok()?;
        serde_json::from_str(&answer?).ok()
    }

    pub fn put<T: Serialize>(&self, name: &str, answer: &T) {
        if let Ok(answer) = serde_json::to_string(answer) {
            let _ = self.0.lock().unwrap().execute(
                "INSERT OR REPLACE INTO answers (name, answer) VALUES (?1, ?2)",
                [name, &answer],
            );
        }
    }
}
