//! The part of Orochi Player with no screens in it. It knows nothing of the window that shows its answers.

mod database;
mod field_notes;
mod imdb;
mod kaiju;
mod mpv;
mod once;
mod places;
mod play;
mod private;
mod problem;
mod saved;
mod search;
mod settings;
mod setup;
mod title_page;
mod tmdb;
mod verdict;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::de::DeserializeOwned;

pub use play::{Choice, EpisodeNumber, PlayProblem, Source};
pub use problem::Problem;
pub use search::{Kind, Title};
pub use setup::{SetupInput, SetupProblems, SetupState};
pub use title_page::{Episode, Season, TitlePage};
use tmdb::TMDB;
pub use verdict::Place;

use field_notes::FieldNotes;
use kaiju::InstallLink;
use once::Once;
use places::Places;
use play::{Listed, Playing};
use saved::Saved;
use settings::{Settings, SettingsFile};

/// How long a check of a saved link or key may take before it counts as no answer.
const CHECK_TIME: Duration = Duration::from_secs(15);

/// Reads a JSON answer up to `limit` bytes so an oversized reply cannot fill memory.
pub(crate) async fn read_json<T: DeserializeOwned>(
    mut answer: reqwest::Response,
    limit: usize,
) -> Option<T> {
    if answer
        .content_length()
        .is_some_and(|len| len > limit as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = answer.chunk().await.ok()? {
        if bytes.len().saturating_add(chunk.len()) > limit {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).ok()
}

pub struct TitanTree {
    http: reqwest::Client,
    tmdb: String,
    file: SettingsFile,
    settings: Mutex<Result<Option<Settings>, Problem>>,
    saved: Saved,
    once: Once,
    mpv: PathBuf,
    running_mpv: Arc<mpv::Running>,
    places: Places,
    notes: Arc<FieldNotes>,
    one_at_a_time: tokio::sync::Mutex<()>,
    playing: Mutex<Option<Playing>>,
    /// The newest list of each title, by its name.
    listed: Mutex<HashMap<String, Listed>>,
    /// Keeps overlapping saves in order so disk and memory stay in step.
    saving: tokio::sync::Mutex<()>,
}

/// What Titan Tree reaches outside itself, so a test can put a stand-in there.
pub struct Outside {
    pub tmdb: String,
    pub mpv: PathBuf,
    pub freeze: Duration,
}

impl Default for Outside {
    fn default() -> Self {
        Self {
            tmdb: TMDB.to_owned(),
            mpv: "mpv".into(),
            freeze: Duration::from_secs(1),
        }
    }
}

impl TitanTree {
    /// `folder` holds the settings and what is saved.
    pub fn new(folder: PathBuf, outside: Outside) -> Self {
        let file = SettingsFile::new(folder.clone());
        let settings = file.read();
        let notes = FieldNotes::new(folder.clone(), outside.freeze);
        match &settings {
            Ok(Some(settings)) => notes.hide(settings.secrets()),
            Ok(None) => {}
            Err(problem) => notes.problem("setup", Some("saved settings"), *problem),
        }
        Self {
            // Codename: Kaiju's redirects are read here, and nobody else has a reason to send one.
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .referer(false)
                .user_agent(concat!("Orochi Player/", env!("CARGO_PKG_VERSION")))
                .build()
                .expect("the web client starts"),
            tmdb: outside.tmdb,
            mpv: outside.mpv,
            running_mpv: Arc::default(),
            saved: Saved::open(&folder),
            places: Places::open(&folder),
            notes: Arc::new(notes),
            once: Once::default(),
            one_at_a_time: tokio::sync::Mutex::default(),
            playing: Mutex::default(),
            listed: Mutex::default(),
            saving: tokio::sync::Mutex::default(),
            settings: Mutex::new(settings),
            file,
        }
    }

    fn install_link(&self) -> Result<InstallLink, Problem> {
        let settings = self.settings.lock().unwrap().clone()?;
        InstallLink::read(&settings.ok_or(Problem::LinkMissing)?.install_link)
    }
}
