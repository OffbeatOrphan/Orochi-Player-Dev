use std::fs::{self, DirBuilder, OpenOptions, Permissions};
use std::io::{self, ErrorKind, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::Problem;

/// Checks an existing folder without creating it: must be a real directory, tightened to `0o700`.
pub(crate) fn harden_existing_folder(folder: &Path) -> io::Result<bool> {
    if folder.as_os_str().is_empty() {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            "settings folder is empty",
        ));
    }
    match fs::symlink_metadata(folder) {
        Ok(meta) => {
            if !meta.file_type().is_dir() {
                return Err(io::Error::new(
                    ErrorKind::PermissionDenied,
                    "settings folder is not a directory",
                ));
            }
            // Tightens loose permissions and fails if the folder belongs to another user.
            fs::set_permissions(folder, Permissions::from_mode(0o700))?;
            Ok(true)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

/// Ensures `folder` exists as a real directory (never a symlink) owned by this user with mode `0o700`.
pub(crate) fn ensure_private_folder(folder: &Path) -> io::Result<()> {
    if !harden_existing_folder(folder)? {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(folder)?;
        if !harden_existing_folder(folder)? {
            return Err(io::Error::new(
                ErrorKind::NotFound,
                "settings folder disappeared",
            ));
        }
    }
    Ok(())
}

/// Checks an existing file path: must be a regular file (never a symlink), tightened to `0o600`.
pub(crate) fn harden_existing_file(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if !meta.file_type().is_file() {
                return Err(io::Error::new(
                    ErrorKind::PermissionDenied,
                    "path is not a regular file",
                ));
            }
            fs::set_permissions(path, Permissions::from_mode(0o600))?;
            Ok(true)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

/// Prepares a private SQLite file inside a hardened `0o700` folder, creating it `0o600` before open.
pub(crate) fn prepare_private_db(folder: &Path, name: &str) -> io::Result<PathBuf> {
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
pub(crate) fn tighten_private_db(folder: &Path, name: &str) {
    for suffix in ["", "-wal", "-shm"] {
        let _ = harden_existing_file(&folder.join(format!("{name}{suffix}")));
    }
}

/// No `Debug` on purpose: both are secret and must not reach a log.
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Settings {
    pub install_link: String,
    pub tmdb_key: String,
}

pub(crate) struct SettingsFile {
    folder: PathBuf,
}

impl SettingsFile {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder }
    }

    pub fn read(&self) -> Result<Option<Settings>, Problem> {
        if !harden_existing_folder(&self.folder).map_err(|_| Problem::SettingsUnreadable)? {
            return Ok(None);
        }
        let path = self.folder.join("settings.json");
        if !harden_existing_file(&path).map_err(|_| Problem::SettingsUnreadable)? {
            return Ok(None);
        }
        match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|_| Problem::SettingsUnreadable),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(_) => Err(Problem::SettingsUnreadable),
        }
    }

    pub fn write(&self, settings: &Settings) -> Result<(), Problem> {
        self.try_write(settings)
            .map_err(|_| Problem::SettingsNotSaved)
    }

    /// Written beside the old file and then put in its place, so a crash never leaves half a file.
    fn try_write(&self, settings: &Settings) -> io::Result<()> {
        ensure_private_folder(&self.folder)?;
        let target = self.folder.join("settings.json");
        harden_existing_file(&target)?;
        let fresh = self.folder.join("settings.json.new");
        match fs::remove_file(&fresh) {
            Err(e) if e.kind() != ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&fresh)?;
        file.write_all(&serde_json::to_vec_pretty(settings)?)?;
        file.sync_all()?;
        fs::rename(fresh, target)
    }
}
