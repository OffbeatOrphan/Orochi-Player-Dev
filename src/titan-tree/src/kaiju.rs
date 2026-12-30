//! The one place that talks to Codename: Kaiju.

use std::time::Duration;

use reqwest::{Client, Response, StatusCode, Url, header::LOCATION};
use serde::Deserialize;

use crate::title_page::is_imdb_id;
use crate::{CHECK_TIME, Problem};

const ADDON_ID: &str = "com.codenamekaiju.addon";
const MANIFEST: &str = "/manifest.json";

/// The one entry of a list whose every copy is ruled out by the viewer's own answers.
const NEVER_PLAYS: &str = "/never-plays";

/// A list can wait on slow searches, and one step of the wait for a video is answered within a minute.
const LIST_TIME: Duration = Duration::from_secs(120);
const STEP_TIME: Duration = Duration::from_secs(90);
/// Codename: Kaiju ends a wait itself long before this many steps.
const MOST_STEPS: usize = 600;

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

impl InstallLink {
    pub fn read(text: &str) -> Result<Self, Problem> {
        let text = text.trim();
        if text.is_empty() {
            return Err(Problem::LinkMissing);
        }
        let mut url = Url::parse(text).map_err(|_| Problem::LinkUnreadable)?;
        if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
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

    pub async fn check(&self, http: &Client) -> Result<(), Problem> {
        let answer = http
            .get(self.0.clone())
            .timeout(CHECK_TIME)
            .send()
            .await
            .map_err(|_| Problem::KaijuSilent)?;
        match answer.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
                return Err(Problem::LinkRefused);
            }
            status if status.is_server_error() => return Err(Problem::KaijuSilent),
            status if !status.is_success() => return Err(Problem::LinkNotKaiju),
            _ => {}
        }
        match answer.json::<Manifest>().await {
            Ok(manifest) if manifest.id == ADDON_ID => Ok(()),
            _ => Err(Problem::LinkNotKaiju),
        }
    }

    /// What Codename: Kaiju offers for a title (`movie/tt1160419`), best first.
    pub async fn streams(&self, http: &Client, id: &str) -> Result<Vec<Stream>, Problem> {
        let target = StreamTarget::parse(id).ok_or(Problem::NothingFound)?;
        let mut url = self.0.clone();
        let base = self.0.path().trim_end_matches(MANIFEST);
        url.set_path(&format!("{base}/stream/{}.json", target.path_segment()));
        let answer = ask(http, url, LIST_TIME).await?;
        if !answer.status().is_success() {
            return Err(refusal(answer.status()));
        }
        let list: Streams = answer.json().await.map_err(|_| Problem::KaijuSilent)?;
        Ok(list.streams)
    }

    /// Waits until the entry has a video, and answers its address.
    ///
    /// While it looks, Codename: Kaiju sends the asker back to the entry every so often. A video that plays has an
    /// address of its own (`/play/v`). Anything served by the entry itself is a video that says why nothing plays.
    pub async fn wait_for_video(&self, http: &Client, entry: &str) -> Result<String, Problem> {
        let mut url = self.own(self.0.join(entry).ok())?;
        if url.path().ends_with(NEVER_PLAYS) {
            return Err(Problem::NeverPlays);
        }
        for _ in 0..MOST_STEPS {
            if url.path().ends_with("/play/v") {
                return Ok(url.into());
            }
            let answer = ask(http, url.clone(), STEP_TIME).await?;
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

    /// An address goes to `mpv` or is asked only when it stays under Codename: Kaiju's own link.
    fn own(&self, url: Option<Url>) -> Result<Url, Problem> {
        let base = self.0.path().trim_end_matches(MANIFEST);
        let prefix = format!("{base}/");
        url.filter(|url| {
            url.origin() == self.0.origin()
                && url.username().is_empty()
                && url.password().is_none()
                && url.path().starts_with(&prefix)
        })
        .ok_or(Problem::NothingPlays)
    }
}

async fn ask(http: &Client, url: Url, time: Duration) -> Result<Response, Problem> {
    let request = http.get(url).timeout(time);
    request.send().await.map_err(|_| Problem::KaijuSilent)
}

fn refusal(status: StatusCode) -> Problem {
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
            Problem::LinkRefused
        }
        _ => Problem::KaijuSilent,
    }
}

enum TitleId {
    Imdb(String),
    Tmdb(u64),
}

impl TitleId {
    fn parse(raw: &str) -> Option<Self> {
        if is_imdb_id(raw) {
            return Some(Self::Imdb(raw.to_owned()));
        }
        let digits = raw.strip_prefix("tmdb:")?;
        if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
            return digits.parse::<u64>().ok().map(Self::Tmdb);
        }
        None
    }

    fn as_segment(&self) -> String {
        match self {
            Self::Imdb(id) => id.clone(),
            Self::Tmdb(id) => format!("tmdb:{id}"),
        }
    }
}

enum StreamTarget {
    Movie(TitleId),
    Series {
        title: TitleId,
        season: u32,
        number: u32,
    },
}

impl StreamTarget {
    fn parse(raw: &str) -> Option<Self> {
        if let Some(rest) = raw.strip_prefix("movie/") {
            return TitleId::parse(rest).map(Self::Movie);
        }
        if let Some(rest) = raw.strip_prefix("series/") {
            let (before_ep, ep_str) = rest.rsplit_once(':')?;
            let (title_str, season_str) = before_ep.rsplit_once(':')?;
            let title = TitleId::parse(title_str)?;
            if !season_str.bytes().all(|b| b.is_ascii_digit())
                || !ep_str.bytes().all(|b| b.is_ascii_digit())
            {
                return None;
            }
            let season = season_str.parse::<u32>().ok()?;
            let number = ep_str.parse::<u32>().ok()?;
            return Some(Self::Series {
                title,
                season,
                number,
            });
        }
        None
    }

    fn path_segment(&self) -> String {
        match self {
            Self::Movie(title) => format!("movie/{}", title.as_segment()),
            Self::Series {
                title,
                season,
                number,
            } => format!("series/{}:{season}:{number}", title.as_segment()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::StreamTarget;

    #[test]
    fn stream_target_accepts_only_validated_movie_and_series_ids() {
        assert_eq!(
            StreamTarget::parse("movie/tt1160419").map(|t| t.path_segment()),
            Some("movie/tt1160419".to_owned())
        );
        assert_eq!(
            StreamTarget::parse("movie/tmdb:42").map(|t| t.path_segment()),
            Some("movie/tmdb:42".to_owned())
        );
        assert_eq!(
            StreamTarget::parse("series/tt1160419:2:3").map(|t| t.path_segment()),
            Some("series/tt1160419:2:3".to_owned())
        );
        assert_eq!(
            StreamTarget::parse("series/tmdb:1:2:3").map(|t| t.path_segment()),
            Some("series/tmdb:1:2:3".to_owned())
        );
        for bad in [
            "movie/tt/../../../api/escape",
            "movie/tt",
            "movie/tt123abc",
            "movie/tmdb:+1",
            "series/tt1160419:1:2/../x",
            "series/tt/../../x:1:2",
            "other/tt1160419",
        ] {
            assert!(StreamTarget::parse(bad).is_none(), "accepted {bad}");
        }
    }
}
