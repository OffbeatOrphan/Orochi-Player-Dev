//! Where the viewer stopped in each movie and episode.

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::settings::{prepare_private_db, tighten_private_db};
use crate::{Choice, TitanTree};

/// This much of a video counts as all of it: what is left is the credits.
const WATCHED: f64 = 0.95;
const FILE: &str = "places.sqlite";

/// Both in seconds.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub at: f64,
    pub of: f64,
}

impl Place {
    pub(crate) fn watched(&self) -> bool {
        self.at >= self.of * WATCHED
    }
}

pub(crate) struct Places(Mutex<Connection>);

impl Places {
    pub fn open(folder: &Path) -> Self {
        let ready = |db: rusqlite::Result<Connection>| -> rusqlite::Result<Connection> {
            let db = db?;
            db.execute_batch(
                "PRAGMA journal_mode = WAL;
                 CREATE TABLE IF NOT EXISTS places (name TEXT PRIMARY KEY, at REAL NOT NULL, length REAL NOT NULL, saved INTEGER NOT NULL DEFAULT (unixepoch()));",
            )?;
            Ok(db)
        };
        let on_disk = prepare_private_db(folder, FILE).ok().and_then(|path| {
            let db = ready(Connection::open(path)).ok()?;
            tighten_private_db(folder, FILE);
            Some(db)
        });
        let db = on_disk.unwrap_or_else(|| {
            ready(Connection::open_in_memory()).expect("a database in memory always opens")
        });
        Self(Mutex::new(db))
    }

    pub fn put(&self, name: &str, place: Place) {
        let db = self.0.lock().unwrap();
        let _ = if place.watched() {
            db.execute("DELETE FROM places WHERE name = ?1", [name])
        } else {
            db.execute(
                "INSERT OR REPLACE INTO places (name, at, length) VALUES (?1, ?2, ?3)",
                (name, place.at, place.of),
            )
        };
    }
}

impl TitanTree {
    /// Nothing when it was never started, or was watched to the end.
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
