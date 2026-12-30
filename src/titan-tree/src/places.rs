//! The Place of each movie and episode, and when it was Watched. Kept here first, in a form another screen can read too.

use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior};

use crate::verdict::{Place, Verdict};
use crate::{Choice, EpisodeNumber, Kind, TitanTree, database};

const FILE: &str = "places.sqlite";

/// A movie has season 0 and episode 0. Both times are in milliseconds since 1970. A title that was Watched and not
/// started again has no place.
const TABLE: &str = "CREATE TABLE places (
    kind TEXT NOT NULL,
    tmdb INTEGER NOT NULL,
    season INTEGER NOT NULL,
    episode INTEGER NOT NULL,
    place REAL,
    length REAL,
    changed INTEGER NOT NULL,
    watched INTEGER,
    PRIMARY KEY (kind, tmdb, season, episode)
)";

/// The number of this form of the table. The one before it had none.
const FORM: u32 = 1;

pub(crate) struct Places {
    db: Mutex<Connection>,
    /// It is on the disk, so it is there next time.
    lasts: bool,
}

/// What a title's row is found by. SQLite has no unsigned number as large as TMDB's could be.
type Key = (&'static str, i64, u32, u32);

fn key(choice: &Choice) -> Key {
    let kind = match choice.kind {
        Kind::Movie => "movie",
        Kind::Series => "series",
    };
    let (season, episode) = choice.episode.map_or((0, 0), |e| (e.season, e.number));
    (kind, choice.id as i64, season, episode)
}

fn ready(db: &mut Connection) -> rusqlite::Result<()> {
    db.execute_batch("PRAGMA journal_mode = WAL")?;
    let change = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let form: u32 = change.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if form < FORM {
        let old = old_places(&change)?;
        change.execute_batch("DROP TABLE IF EXISTS places")?;
        change.execute_batch(TABLE)?;
        for (name, place, length, saved) in old {
            // `Movie:1`, or `Series:1:2:3` for the third episode of the second season.
            let mut parts = name.split(':');
            let kind = parts.next().unwrap_or_default().to_lowercase();
            let numbers: Vec<i64> = parts.filter_map(|part| part.parse().ok()).collect();
            let (tmdb, season, episode) = match numbers[..] {
                [tmdb] => (tmdb, 0, 0),
                [tmdb, season, episode] => (tmdb, season, episode),
                _ => continue,
            };
            change.execute(
                "INSERT INTO places (kind, tmdb, season, episode, place, length, changed)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7 * 1000)",
                (kind, tmdb, season, episode, place, length, saved),
            )?;
        }
        change.pragma_update(None, "user_version", FORM)?;
    }
    change.commit()
}

/// What Alpha 0.0.1 saved: a name, the place, the length, and when, in seconds.
fn old_places(db: &Connection) -> rusqlite::Result<Vec<(String, f64, f64, i64)>> {
    if !db.table_exists(None, "places")? {
        return Ok(Vec::new());
    }
    let mut rows = db.prepare("SELECT name, at, length, saved FROM places")?;
    let read = |row: &Row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?));
    rows.query_map([], read)?.collect()
}

impl Places {
    pub fn open(folder: &Path) -> Self {
        let (db, lasts) = database::open(folder, FILE, ready);
        Self {
            db: Mutex::new(db),
            lasts,
        }
    }

    /// Whether what there is to keep is there next time.
    pub fn keep(&self, choice: &Choice, verdict: Verdict) -> bool {
        let place = match verdict {
            Verdict::Place(place) | Verdict::Flatline(Some(place)) => Some(place),
            Verdict::Watched => None,
            Verdict::Nothing | Verdict::Flatline(None) | Verdict::Fail => return true,
        };
        let now = SystemTime::now().duration_since(UNIX_EPOCH);
        let now = now.map_or(0, |time| time.as_millis() as i64);
        let (kind, tmdb, season, episode) = key(choice);
        let saved = self.db.lock().unwrap().execute(
            "INSERT INTO places (kind, tmdb, season, episode, place, length, changed, watched)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT DO UPDATE SET place = excluded.place, length = excluded.length, changed = excluded.changed,
                watched = ifnull(excluded.watched, watched)",
            (
                kind,
                tmdb,
                season,
                episode,
                place.map(|place| place.at),
                place.map(|place| place.of),
                now,
                place.is_none().then_some(now),
            ),
        );
        saved.is_ok() && self.lasts
    }

    /// The episode with the newest change, and whether that was its end.
    pub fn newest_episode(&self, series: u64) -> Option<(EpisodeNumber, bool)> {
        let db = self.db.lock().unwrap();
        db.query_row(
            "SELECT season, episode, place IS NULL FROM places WHERE kind = 'series' AND tmdb = ?1
             ORDER BY changed DESC LIMIT 1",
            [series as i64],
            |row| {
                let (season, number) = (row.get(0)?, row.get(1)?);
                Ok((EpisodeNumber { season, number }, row.get(2)?))
            },
        )
        .optional()
        .ok()?
    }
}

impl TitanTree {
    /// Nothing when it was never started, or was Watched and not started again.
    pub fn place(&self, choice: &Choice) -> Option<Place> {
        let db = self.places.db.lock().unwrap();
        db.query_row(
            "SELECT place, length FROM places
             WHERE kind = ?1 AND tmdb = ?2 AND season = ?3 AND episode = ?4 AND place IS NOT NULL",
            key(choice),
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
