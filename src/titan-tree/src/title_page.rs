use std::cmp::Reverse;

use serde::{Deserialize, Serialize};

use crate::imdb::ImdbId;
use crate::search::year;
use crate::{Kind, Problem, TitanTree, tmdb};

#[derive(Clone, Serialize, Deserialize)]
pub struct TitlePage {
    pub name: String,
    pub summary: String,
    /// One line, in this order, holding only what is known.
    pub facts: Vec<String>,
    pub backdrop: Option<String>,
    pub logo: Option<String>,
    /// Empty for a movie. Specials come last.
    pub seasons: Vec<Season>,
    #[serde(default, deserialize_with = "ImdbId::if_sound")]
    pub(crate) imdb: Option<ImdbId>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Season {
    pub number: u32,
    pub name: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Episode {
    pub season: u32,
    pub number: u32,
    pub name: String,
    pub summary: String,
    pub length: Option<String>,
    pub still: Option<String>,
}

/// A movie or a series as TMDB tells it. The names they do not share are read as one.
#[derive(Deserialize)]
struct Details {
    #[serde(alias = "title")]
    name: String,
    #[serde(default)]
    overview: String,
    #[serde(alias = "first_air_date")]
    release_date: Option<String>,
    runtime: Option<u32>,
    #[serde(default)]
    genres: Vec<Genre>,
    #[serde(default)]
    vote_average: f64,
    #[serde(default)]
    vote_count: u32,
    backdrop_path: Option<String>,
    images: Option<Images>,
    external_ids: Option<OtherIds>,
    #[serde(default)]
    seasons: Vec<SeasonDetails>,
}

#[derive(Deserialize)]
struct Genre {
    name: String,
}

#[derive(Deserialize)]
struct OtherIds {
    #[serde(default, deserialize_with = "ImdbId::if_sound")]
    imdb_id: Option<ImdbId>,
}

#[derive(Deserialize)]
struct Images {
    logos: Vec<Logo>,
}

#[derive(Deserialize)]
struct Logo {
    file_path: String,
    iso_639_1: Option<String>,
}

#[derive(Deserialize)]
struct SeasonDetails {
    season_number: u32,
    name: String,
}

#[derive(Deserialize)]
struct Episodes {
    episodes: Vec<EpisodeDetails>,
}

#[derive(Deserialize)]
struct EpisodeDetails {
    episode_number: u32,
    #[serde(default)]
    name: String,
    #[serde(default)]
    overview: String,
    runtime: Option<u32>,
    still_path: Option<String>,
}

impl Details {
    fn page(self) -> TitlePage {
        let score = (self.vote_count > 0).then(|| format!("{:.1} on TMDB", self.vote_average));
        let facts = year(self.release_date)
            .into_iter()
            .chain(length(self.runtime))
            .chain(self.genres.into_iter().take(2).map(|genre| genre.name))
            .chain(score)
            .collect();
        // TMDB resizes only PNG logos. One in English goes before one in no language.
        let logo = self
            .images
            .into_iter()
            .flat_map(|images| images.logos)
            .filter(|logo| logo.file_path.ends_with(".png"))
            .filter_map(|logo| {
                let english = logo.iso_639_1.is_some();
                tmdb::picture("w500", Some(logo.file_path)).map(|url| (english, url))
            })
            .min_by_key(|(english, _)| Reverse(*english))
            .map(|(_, url)| url);
        let mut seasons: Vec<_> = self
            .seasons
            .into_iter()
            .map(|season| Season {
                number: season.season_number,
                name: season.name,
            })
            .collect();
        seasons.sort_by_key(|season| (season.number == 0, season.number));
        TitlePage {
            name: self.name,
            summary: self.overview,
            facts,
            backdrop: tmdb::picture("w1280", self.backdrop_path),
            logo,
            seasons,
            imdb: self.external_ids.and_then(|ids| ids.imdb_id),
        }
    }
}

fn length(minutes: Option<u32>) -> Option<String> {
    let minutes = minutes.filter(|&minutes| minutes > 0)?;
    Some(match (minutes / 60, minutes % 60) {
        (0, minutes) => format!("{minutes} min"),
        (hours, 0) => format!("{hours} h"),
        (hours, minutes) => format!("{hours} h {minutes} min"),
    })
}

fn page_name(kind: Kind, id: u64) -> String {
    format!("page:{kind:?}:{id}")
}

fn season_name(id: u64, season: u32) -> String {
    format!("season:{id}:{season}")
}

impl TitanTree {
    /// The page as it was last time.
    pub fn saved_title_page(&self, kind: Kind, id: u64) -> Option<TitlePage> {
        self.saved.get(&page_name(kind, id))
    }

    pub async fn title_page(&self, kind: Kind, id: u64) -> Result<TitlePage, Problem> {
        self.fetch_and_save(&page_name(kind, id), async {
            let path = match kind {
                Kind::Movie => format!("/movie/{id}"),
                Kind::Series => format!("/tv/{id}"),
            };
            let query = [
                ("append_to_response", "external_ids,images"),
                ("include_image_language", "en,null"),
            ];
            Ok(self.ask_tmdb::<Details>(&path, &query).await?.page())
        })
        .await
        .inspect_err(|problem| {
            let of = format!("{kind:?} {id}");
            self.notes.problem("title page", Some(&of), *problem);
        })
    }

    pub fn saved_season(&self, id: u64, season: u32) -> Option<Vec<Episode>> {
        self.saved.get(&season_name(id, season))
    }

    pub async fn season(&self, id: u64, season: u32) -> Result<Vec<Episode>, Problem> {
        self.fetch_and_save(&season_name(id, season), async {
            let path = format!("/tv/{id}/season/{season}");
            let found: Episodes = self.ask_tmdb(&path, &[]).await?;
            let episodes = found.episodes.into_iter().map(|episode| Episode {
                season,
                number: episode.episode_number,
                name: episode.name,
                summary: episode.overview,
                length: length(episode.runtime),
                still: tmdb::picture("w300", episode.still_path),
            });
            Ok(episodes.collect())
        })
        .await
        .inspect_err(|problem| {
            let of = format!("season {season} of Series {id}");
            self.notes.problem("season", Some(&of), *problem);
        })
    }
}
