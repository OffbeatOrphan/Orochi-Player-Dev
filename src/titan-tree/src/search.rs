use serde::{Deserialize, Serialize};

use crate::{Problem, TitanTree, tmdb};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Movie,
    Series,
}

/// A movie or series as it stands in a list.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Title {
    pub kind: Kind,
    /// TMDB's number for it, which a movie and a series can share.
    pub id: u64,
    pub name: String,
    pub year: Option<String>,
    pub poster: Option<String>,
}

#[derive(Deserialize)]
struct Found {
    results: Vec<Entry>,
}

#[derive(Deserialize)]
#[serde(tag = "media_type", rename_all = "lowercase")]
enum Entry {
    Movie {
        id: u64,
        title: String,
        release_date: Option<String>,
        poster_path: Option<String>,
    },
    Tv {
        id: u64,
        name: String,
        first_air_date: Option<String>,
        poster_path: Option<String>,
    },
    #[serde(other)]
    Another,
}

impl Entry {
    fn title(self) -> Option<Title> {
        let (kind, id, name, date, poster) = match self {
            Self::Movie {
                id,
                title,
                release_date,
                poster_path,
            } => (Kind::Movie, id, title, release_date, poster_path),
            Self::Tv {
                id,
                name,
                first_air_date,
                poster_path,
            } => (Kind::Series, id, name, first_air_date, poster_path),
            Self::Another => return None,
        };
        Some(Title {
            kind,
            id,
            name,
            year: year(date),
            poster: tmdb::picture("w342", poster),
        })
    }
}

/// The year of a date as TMDB writes it (`2021-09-15`, or nothing when not known).
pub(crate) fn year(date: Option<String>) -> Option<String> {
    date?.get(..4).map(str::to_owned)
}

fn saved_as(words: &str) -> String {
    format!("search:{words}")
}

fn tidy(words: &str) -> String {
    words.trim().to_lowercase()
}

impl TitanTree {
    /// Connects to TMDB when the app opens, so the first search does not wait for that.
    pub async fn warm_up(&self) {
        let settings = self.settings.lock().unwrap().clone();
        if let Ok(Some(settings)) = settings {
            // A problem here is told by the search.
            let _ = tmdb::check(&self.http, &self.tmdb, &settings.tmdb_key).await;
        }
    }

    /// What this search found last time.
    pub fn saved_search(&self, words: &str) -> Option<Vec<Title>> {
        self.saved.get(&saved_as(&tidy(words)))
    }

    pub async fn search(&self, words: &str) -> Result<Vec<Title>, Problem> {
        let words = tidy(words);
        self.fetch_and_save(&saved_as(&words), async {
            let query = [("query", words.as_str()), ("include_adult", "false")];
            let found: Found = self.ask_tmdb("/search/multi", &query).await?;
            Ok(found.results.into_iter().filter_map(Entry::title).collect())
        })
        .await
        .inspect_err(|problem| self.notes.problem("search", &words, *problem))
    }
}
