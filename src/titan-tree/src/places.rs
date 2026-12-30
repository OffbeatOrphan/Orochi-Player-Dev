//! Where the viewer stopped in each movie and episode.

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension};

use crate::verdict::{Place, Verdict};
use crate::{Choice, TitanTree, database};

const FILE: &str = "places.sqlite";

pub(crate) struct Places(Mutex<Connection>);

impl Places {
    pub fn open(folder: &Path) -> Self {
        Self(Mutex::new(database::open(folder, FILE, |db| {
            db.execute_batch(
                "PRAGMA journal_mode = WAL;
                 CREATE TABLE IF NOT EXISTS places (name TEXT PRIMARY KEY, at REAL NOT NULL, length REAL NOT NULL, saved INTEGER NOT NULL DEFAULT (unixepoch()));",
            )
        })))
    }

    pub fn keep(&self, choice: &Choice, verdict: Verdict) {
        let name = choice.place_name();
        let db = self.0.lock().unwrap();
        let _ = match verdict {
            Verdict::Place(place) | Verdict::Flatline(Some(place)) => db.execute(
                "INSERT OR REPLACE INTO places (name, at, length) VALUES (?1, ?2, ?3)",
                (name, place.at, place.of),
            ),
            Verdict::Watched => db.execute("DELETE FROM places WHERE name = ?1", [name]),
            Verdict::Nothing | Verdict::Flatline(None) | Verdict::Fail => Ok(0),
        };
    }
}

impl TitanTree {
    /// Nothing when it was never started, or was Watched.
    pub fn place(&self, choice: &Choice) -> Option<Place> {
        let db = self.places.0.lock().unwrap();
        db.query_row(
            "SELECT at, length FROM places WHERE name = ?1",
            [choice.place_name()],
            |row| {
                Ok(Place {
                    at: row.get(0)?,
                    of: row.get(1)?,
                })
            },
        )
        .optional()
        .ok()?
    }
}
