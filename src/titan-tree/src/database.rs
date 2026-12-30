//! Opens the databases beside the settings, for this user only.

use std::fs::{self, OpenOptions};
use std::io::{self, ErrorKind};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::thread::sleep;
use std::time::{Duration, Instant};

use rusqlite::{Connection, ErrorCode, OpenFlags};

use crate::private::{ensure_private_folder, harden_existing_file};

/// How long another copy of the app may keep a database busy. SQLite waits as long by itself, but not for every step.
const BUSY_TIME: Duration = Duration::from_secs(5);

/// `ready` makes its tables. A folder that is not safe or can't be written gives a database in memory: then the answer
/// beside it is no, and nothing is there next time.
pub(crate) fn open(
    folder: &Path,
    name: &str,
    ready: fn(&mut Connection) -> rusqlite::Result<()>,
) -> (Connection, bool) {
    let flags = OpenFlags::default() | OpenFlags::SQLITE_OPEN_NOFOLLOW;
    let on_disk = prepare_private_db(folder, name).ok().and_then(|dir| {
        let mut db = Connection::open_with_flags(dir.join(name), flags).ok()?;
        keep_changes_beside_it(&db).ok()?;
        ready(&mut db).ok()?;
        tighten_private_db(&dir, name);
        Some((db, true))
    });
    on_disk.unwrap_or_else(|| {
        let mut db = Connection::open_in_memory().expect("a database in memory always opens");
        ready(&mut db).expect("a database in memory takes its tables");
        (db, false)
    })
}

/// Changes go to a file beside the database first (SQLite's WAL). Another copy of the app that does this at the same
/// moment is an error for SQLite at once, so the wait is here.
fn keep_changes_beside_it(db: &Connection) -> rusqlite::Result<()> {
    let start = Instant::now();
    loop {
        match db.execute_batch("PRAGMA journal_mode = WAL") {
            Err(problem)
                if problem.sqlite_error_code() == Some(ErrorCode::DatabaseBusy)
                    && start.elapsed() < BUSY_TIME =>
            {
                sleep(Duration::from_millis(10));
            }
            done => return done,
        }
    }
}

/// Prepares a private SQLite file inside a hardened `0o700` folder, creating it `0o600` before open.
fn prepare_private_db(folder: &Path, name: &str) -> io::Result<PathBuf> {
    ensure_private_folder(folder)?;
    // Resolve links in parent folders so `SQLITE_OPEN_NOFOLLOW` checks only the database files.
    let dir = fs::canonicalize(folder)?;
    let path = dir.join(name);
    let exists = harden_existing_file(&path)?;
    for suffix in ["-wal", "-shm", "-journal"] {
        harden_existing_file(&dir.join(format!("{name}{suffix}")))?;
    }
    if !exists {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
        {
            Ok(_) => {}
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                harden_existing_file(&path)?;
            }
            Err(e) => return Err(e),
        }
    }
    Ok(dir)
}

/// Tightens the database file and any journal/WAL/SHM files created when SQLite opens it.
fn tighten_private_db(folder: &Path, name: &str) {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let _ = harden_existing_file(&folder.join(format!("{name}{suffix}")));
    }
}
