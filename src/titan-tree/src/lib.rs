//! The part of Orochi Player with no screens in it. It knows nothing of the window that shows its answers.

mod kaiju;
mod problem;
mod settings;
mod setup;
mod tmdb;

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

pub use problem::Problem;
pub use setup::{SetupInput, SetupProblems, SetupState};
pub use tmdb::TMDB;

use settings::{Settings, SettingsFile};

/// How long a check of a saved link or key may take before it counts as no answer.
const CHECK_TIME: Duration = Duration::from_secs(15);

pub struct TitanTree {
    http: reqwest::Client,
    tmdb: String,
    file: SettingsFile,
    settings: Mutex<Result<Option<Settings>, Problem>>,
}

impl TitanTree {
    /// `folder` holds the settings; `tmdb` is the address TMDB answers at ([`TMDB`], or a stand-in in a test).
    pub fn new(folder: PathBuf, tmdb: impl Into<String>) -> Self {
        let file = SettingsFile::new(folder);
        Self {
            http: reqwest::Client::new(),
            tmdb: tmdb.into(),
            settings: Mutex::new(file.read()),
            file,
        }
    }
}
