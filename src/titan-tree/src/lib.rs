//! The part of Orochi Player with no screens in it. It knows nothing of the window that shows its answers.

mod kaiju;
mod once;
mod problem;
mod saved;
mod search;
mod settings;
mod setup;
mod title_page;
mod tmdb;

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

pub use problem::Problem;
pub use search::{Kind, Title};
pub use setup::{SetupInput, SetupProblems, SetupState};
pub use title_page::{Episode, Season, TitlePage};
pub use tmdb::TMDB;

use once::Once;
use saved::Saved;
use settings::{Settings, SettingsFile};

/// How long a check of a saved link or key may take before it counts as no answer.
const CHECK_TIME: Duration = Duration::from_secs(15);

pub struct TitanTree {
    http: reqwest::Client,
    tmdb: String,
    file: SettingsFile,
    settings: Mutex<Result<Option<Settings>, Problem>>,
    saved: Saved,
    once: Once,
}

impl TitanTree {
    /// `folder` holds the settings and what is saved; `tmdb` is the address TMDB answers at ([`TMDB`], or a stand-in in a test).
    pub fn new(folder: PathBuf, tmdb: impl Into<String>) -> Self {
        let file = SettingsFile::new(folder.clone());
        Self {
            saved: Saved::open(&folder),
            once: Once::default(),
            http: reqwest::Client::new(),
            tmdb: tmdb.into(),
            settings: Mutex::new(file.read()),
            file,
        }
    }
}
