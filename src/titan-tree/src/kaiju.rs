//! The one place that talks to Codename: Kaiju.

use std::fmt;
use std::time::{Duration, Instant};

use reqwest::{Client, Response, StatusCode, Url, header::LOCATION};
use serde::Deserialize;

use crate::field_notes::FieldNotes;
use crate::imdb::ImdbId;
use crate::{CHECK_TIME, EpisodeNumber, Problem, read_json};

const ADDON_ID: &str = "com.codenamekaiju.addon";
const MANIFEST: &str = "/manifest.json";

/// The one entry of a list whose every copy is ruled out by the viewer's own answers.
const NEVER_PLAYS: &str = "/never-plays";

/// A list can wait on slow searches, and one step of the wait for a video is answered within a minute.
const LIST_TIME: Duration = Duration::from_secs(120);
const STEP_TIME: Duration = Duration::from_secs(90);
/// Codename: Kaiju ends a wait itself long before this many steps.
const MOST_STEPS: usize = 600;
/// Size caps on JSON answers so a runaway reply cannot fill memory.
const MANIFEST_LIMIT: usize = 64 * 1024;
const LIST_LIMIT: usize = 16 * 1024 * 1024;

/// An install link, checked for its form only. Its path is secret; its host is not.
pub(crate) struct InstallLink(Url);

#[derive(Deserialize)]
struct Manifest {
    id: String,
}

#[derive(Deserialize)]
struct Streams {
    streams: Vec<Stream>,
}

/// One entry of a title's list. Its address is secret: it holds the install link.
#[derive(Clone, Deserialize)]
pub(crate) struct Stream {
    pub url: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub title: String,
}

impl Stream {
    pub fn never_plays(&self) -> bool {
        self.url.ends_with(NEVER_PLAYS)
    }
}

impl InstallLink {
    pub fn read(text: &str) -> Result<Self, Problem> {
        let text = text.trim();
        if text.is_empty() {
            return Err(Problem::LinkMissing);
        }
        let mut url = Url::parse(text).map_err(|_| Problem::LinkUnreadable)?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(Problem::LinkUnreadable);
        }
        url.set_query(None);
        url.set_fragment(None);
        let path = url.path().trim_end_matches('/').to_owned();
        if path.ends_with(MANIFEST) {
            url.set_path(&path);
        } else {
            url.set_path(&format!("{path}{MANIFEST}"));
        }
        Ok(Self(url))
    }

    pub fn as_str(&self) -> &str {
        self.0.as_str()
    }

    /// Where Codename: Kaiju runs, safe to show.
    pub fn host(&self) -> String {
        let host = self.0.host_str().unwrap_or_default();
        match self.0.port() {
            Some(port) => format!("{host}:{port}"),
            None => host.to_owned(),
        }
    }

    /// What the Field Notes must never hold: where it is, its login, its path, and each part of it.
    /// Accepts unvalidated text too, so a refused link's parts are still hidden; parts shorter than
    /// 4 characters are left out unless they are the host, so everyday words are not hidden.
    pub fn secrets_of(raw: &str) -> Vec<String> {
        let long_enough = |part: &&str| part.chars().count() >= 4;
        let raw = raw.trim();
        let Ok(url) = Url::parse(raw) else {
            let trimmed = raw.trim_end_matches(MANIFEST);
            return trimmed
                .split('/')
                .chain([trimmed])
                .filter(long_enough)
                .map(str::to_owned)
                .collect();
        };
        let base = url.path().trim_end_matches(MANIFEST);
        let host = url.host_str().unwrap_or_default();
        let mut secrets: Vec<_> = (!host.is_empty())
            .then(|| host.to_owned())
            .into_iter()
            .collect();
        if let Some(port) = url.port() {
            secrets.push(format!("{host}:{port}"));
        }
        secrets.extend(
            [base, url.username()]
                .into_iter()
                .chain(url.password())
                .chain(base.split('/'))
                .filter(long_enough)
                .map(str::to_owned),
        );
        secrets
    }

    pub async fn check(&self, http: &Client, notes: &FieldNotes) -> Result<(), Problem> {
        let answer = ask(http, notes, "the install link", self.0.clone(), CHECK_TIME).await?;
        let code = Some(answer.status().as_u16());
        match answer.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
                return Err(Problem::LinkRefused(code));
            }
            status if status.is_server_error() => return Err(Problem::KaijuSilent(code)),
            status if !status.is_success() => return Err(Problem::LinkNotKaiju(code)),
            _ => {}
        }
        match read_json::<Manifest>(answer, MANIFEST_LIMIT).await {
            Some(manifest) if manifest.id == ADDON_ID => Ok(()),
            _ => Err(Problem::LinkNotKaiju(code)),
        }
    }

    /// What Codename: Kaiju offers for it, best first.
    pub async fn streams(
        &self,
        http: &Client,
        notes: &FieldNotes,
        wanted: &Wanted,
    ) -> Result<Vec<Stream>, Problem> {
        let mut url = self.0.clone();
        let base = self.0.path().trim_end_matches(MANIFEST);
        url.set_path(&format!("{base}/stream/{wanted}.json"));
        let step = format!("the list of {wanted}");
        let answer = ask(http, notes, &step, url, LIST_TIME).await?;
        if !answer.status().is_success() {
            return Err(refusal(answer.status()));
        }
        let code = Some(answer.status().as_u16());
        let list: Streams = read_json(answer, LIST_LIMIT)
            .await
            .ok_or(Problem::KaijuSilent(code))?;
        Ok(list.streams)
    }

    /// Waits until the entry has a video, and answers its address.
    ///
    /// While it looks, Codename: Kaiju sends the asker back to the entry every so often. A video that plays has an
    /// address of its own (`/play/v`). Anything served by the entry itself is a video that says why nothing plays.
    pub async fn wait_for_video(
        &self,
        http: &Client,
        notes: &FieldNotes,
        entry: &str,
    ) -> Result<String, Problem> {
        let mut url = self.own(self.0.join(entry).ok())?;
        for _ in 0..MOST_STEPS {
            if url.path().ends_with("/play/v") {
                return Ok(url.into());
            }
            let answer = ask(http, notes, "a video", url.clone(), STEP_TIME).await?;
            if !answer.status().is_redirection() {
                return Err(match answer.status() {
                    status if status.is_success() => Problem::NothingPlays,
                    status => refusal(status),
                });
            }
            let next = answer
                .headers()
                .get(LOCATION)
                .and_then(|to| to.to_str().ok());
            url = self.own(next.and_then(|next| url.join(next).ok()))?;
        }
        Err(Problem::NothingPlays)
    }

    /// The address at this link's own host for what Codename: Kaiju names, which can have another address set for
    /// itself. It goes to `mpv` or is asked only when it stays under the link.
    fn own(&self, named: Option<Url>) -> Result<Url, Problem> {
        let named = named
            .filter(|named| named.username().is_empty() && named.password().is_none())
            .ok_or(Problem::NothingPlays)?;
        let mut url = self.0.clone();
        url.set_path(named.path());
        url.set_query(named.query());
        let base = self.0.path().trim_end_matches(MANIFEST);
        if url.path().starts_with(&format!("{base}/")) {
            Ok(url)
        } else {
            Err(Problem::NothingPlays)
        }
    }
}

async fn ask(
    http: &Client,
    notes: &FieldNotes,
    step: &str,
    url: Url,
    time: Duration,
) -> Result<Response, Problem> {
    let start = Instant::now();
    let answer = http.get(url).timeout(time).send().await;
    let status = answer.as_ref().ok().map(|answer| answer.status().as_u16());
    notes.kaiju(step, status, start.elapsed());
    answer.map_err(|_| Problem::KaijuSilent(None))
}

fn refusal(status: StatusCode) -> Problem {
    let code = Some(status.as_u16());
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
            Problem::LinkRefused(code)
        }
        _ => Problem::KaijuSilent(code),
    }
}

/// How Codename: Kaiju knows a title: by its IMDb number when it has one.
pub(crate) enum TitleId {
    Imdb(ImdbId),
    Tmdb(u64),
}

impl fmt::Display for TitleId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Imdb(id) => write!(f, "{id}"),
            Self::Tmdb(id) => write!(f, "tmdb:{id}"),
        }
    }
}

/// What a list is asked for: a movie, or one episode of a series. Written as the address has it.
pub(crate) struct Wanted {
    pub title: TitleId,
    pub episode: Option<EpisodeNumber>,
}

impl fmt::Display for Wanted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let title = &self.title;
        match self.episode {
            Some(EpisodeNumber { season, number }) => write!(f, "series/{title}:{season}:{number}"),
            None => write!(f, "movie/{title}"),
        }
    }
}
