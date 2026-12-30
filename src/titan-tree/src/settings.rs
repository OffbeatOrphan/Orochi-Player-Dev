use std::fs::{self, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::Problem;
use crate::kaiju::InstallLink;
use crate::private::{ensure_private_folder, harden_existing_file, harden_existing_folder};

/// No `Debug` on purpose: both are secret and must not reach a log.
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Settings {
    pub install_link: String,
    pub tmdb_key: String,
}

impl Settings {
    pub fn secrets(&self) -> Vec<String> {
        let link = InstallLink::read(&self.install_link);
        let mut secrets = link.map_or_else(|_| Vec::new(), |link| link.secrets());
        secrets.push(self.tmdb_key.clone());
        secrets
    }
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
            Ok(bytes) => {
                let settings: Settings =
                    serde_json::from_slice(&bytes).map_err(|_| Problem::SettingsUnreadable)?;
                InstallLink::read(&settings.install_link)
                    .map_err(|_| Problem::SettingsUnreadable)?;
                Ok(Some(settings))
            }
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
