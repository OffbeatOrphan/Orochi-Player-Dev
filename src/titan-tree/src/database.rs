//! Opens the databases beside the settings, for this user only.

use std::fs::OpenOptions;
use std::io::{self, ErrorKind};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::private::{ensure_private_folder, harden_existing_file};

/// `ready` makes its tables. A folder that is not safe or can't be written gives a database in memory: then nothing is
/// there next time.
pub(crate) fn open(
    folder: &Path,
    name: &str,
    ready: fn(&Connection) -> rusqlite::Result<()>,
) -> Connection {
    let on_disk = prepare_private_db(folder, name).ok().and_then(|path| {
        let db = Connection::open(path).ok()?;
        ready(&db).ok()?;
        tighten_private_db(folder, name);
        Some(db)
    });
    on_disk.unwrap_or_else(|| {
        let db = Connection::open_in_memory().expect("a database in memory always opens");
        ready(&db).expect("a database in memory takes its tables");
        db
    })
}

/// Prepares a private SQLite file inside a hardened `0o700` folder, creating it `0o600` before open.
fn prepare_private_db(folder: &Path, name: &str) -> io::Result<PathBuf> {
    ensure_private_folder(folder)?;
    let path = folder.join(name);
    let exists = harden_existing_file(&path)?;
    harden_existing_file(&folder.join(format!("{name}-wal")))?;
    harden_existing_file(&folder.join(format!("{name}-shm")))?;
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
    Ok(path)
}

/// Tightens the database file and any WAL/SHM files created when SQLite opens it.
fn tighten_private_db(folder: &Path, name: &str) {
    for suffix in ["", "-wal", "-shm"] {
        let _ = harden_existing_file(&folder.join(format!("{name}{suffix}")));
    }
}
