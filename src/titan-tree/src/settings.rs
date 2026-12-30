use std::fs::{self, DirBuilder, OpenOptions, Permissions};
use std::io::{self, ErrorKind, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::Problem;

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
        if self.folder.as_os_str().is_empty() {
            return Err(Problem::SettingsUnreadable);
        }
        match fs::symlink_metadata(&self.folder) {
            Ok(meta) => {
                if !meta.file_type().is_dir() {
                    return Err(Problem::SettingsUnreadable);
                }
                // Tightens loose permissions and fails if the folder belongs to another user.
                fs::set_permissions(&self.folder, Permissions::from_mode(0o700))
                    .map_err(|_| Problem::SettingsUnreadable)?;
            }
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Problem::SettingsUnreadable),
        }
        let path = self.folder.join("settings.json");
        match fs::symlink_metadata(&path) {
            Ok(meta) => {
                if !meta.file_type().is_file() {
                    return Err(Problem::SettingsUnreadable);
                }
                fs::set_permissions(&path, Permissions::from_mode(0o600))
                    .map_err(|_| Problem::SettingsUnreadable)?;
            }
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Problem::SettingsUnreadable),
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
        if self.folder.as_os_str().is_empty() {
            return Err(io::Error::new(
                ErrorKind::InvalidInput,
                "settings folder is empty",
            ));
        }
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&self.folder)?;
        let meta = fs::symlink_metadata(&self.folder)?;
        if !meta.file_type().is_dir() {
            return Err(io::Error::new(
                ErrorKind::PermissionDenied,
                "settings folder is not a directory",
            ));
        }
        fs::set_permissions(&self.folder, Permissions::from_mode(0o700))?;
        let target = self.folder.join("settings.json");
        match fs::symlink_metadata(&target) {
            Ok(meta) => {
                if !meta.file_type().is_file() {
                    return Err(io::Error::new(
                        ErrorKind::PermissionDenied,
                        "settings file is not a regular file",
                    ));
                }
                fs::set_permissions(&target, Permissions::from_mode(0o600))?;
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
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
