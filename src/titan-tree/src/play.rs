use std::io::Write;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::kaiju::Stream;
use crate::mpv::{self, Event, Mpv};
use crate::places::Place;
use crate::{Kind, Problem, TitanTree, TitlePage};

/// How often the place goes to the disk while a video plays.
const SAVE_EVERY: Duration = Duration::from_secs(5);

/// What the viewer chose to play: a movie, or one episode of a series.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Choice {
    pub kind: Kind,
    pub id: u64,
    pub name: String,
    pub episode: Option<EpisodeNumber>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct EpisodeNumber {
    pub season: u32,
    pub number: u32,
}

impl Choice {
    /// What its place is saved under. TMDB's numbers, so it means the same on another screen.
    pub(crate) fn place_name(&self) -> String {
        match self.episode {
            Some(EpisodeNumber { season, number }) => {
                format!("{:?}:{}:{season}:{number}", self.kind, self.id)
            }
            None => format!("{:?}:{}", self.kind, self.id),
        }
    }

    fn window_title(&self) -> String {
        match self.episode {
            Some(EpisodeNumber { season, number }) => {
                format!("{} · S{season} E{number}", self.name)
            }
            None => self.name.clone(),
        }
    }
}

/// One entry of the list the viewer can choose from, in Codename: Kaiju's own words and order.
#[derive(Clone, Debug, Serialize)]
pub struct Source {
    pub name: String,
    pub details: String,
}

/// The list the viewer last asked for. The addresses stay here: they are secret.
pub(crate) struct Listed {
    of: String,
    addresses: Vec<String>,
}

/// What plays now, kept up to date in memory.
pub(crate) struct Playing {
    name: String,
    place: Option<Place>,
    length: f64,
}

impl TitanTree {
    /// Everything Codename: Kaiju offers for it.
    pub async fn sources(&self, choice: &Choice) -> Result<Vec<Source>, Problem> {
        let streams = self.streams(choice).await?;
        let addresses = streams.iter().map(|stream| stream.url.clone()).collect();
        *self.listed.lock().unwrap() = Some(Listed {
            of: choice.place_name(),
            addresses,
        });
        let source = |stream: Stream| Source {
            name: stream.name,
            details: stream.title,
        };
        Ok(streams.into_iter().map(source).collect())
    }

    /// Plays it in `mpv` and answers when the window has closed. The place is saved along the way.
    ///
    /// `source` is an entry of the last list by its number; without one, Codename: Kaiju picks.
    pub async fn play(&self, choice: &Choice, source: Option<usize>) -> Result<(), Problem> {
        let Ok(_only_one) = self.one_at_a_time.try_lock() else {
            return Err(Problem::AlreadyPlaying);
        };
        let mut mpv = Mpv::open(&self.mpv, &self.folder, &choice.window_title()).await?;
        let address = tokio::select! {
            address = self.address_to_play(choice, source) => address,
            () = mpv.closed() => return Ok(()),
        };
        let address = match address {
            Ok(address) => address,
            Err(problem) => {
                mpv.close().await;
                return Err(problem);
            }
        };
        let from = self.place(choice).map(|place| place.at);
        mpv.play(&address, from).await;

        *self.playing.lock().unwrap() = Some(Playing {
            name: choice.place_name(),
            place: None,
            length: 0.0,
        });
        let end = self.follow(&mut mpv).await;
        self.playing.lock().unwrap().take();
        mpv.close().await;
        end
    }

    async fn follow(&self, mpv: &mut Mpv) -> Result<(), Problem> {
        let mut saved = Instant::now();
        loop {
            match mpv.next().await {
                Event::Length(length) => self.now_playing(|playing| playing.length = length),
                Event::At(at) => {
                    self.now_playing(|playing| {
                        if playing.length > 0.0 {
                            let of = playing.length;
                            playing.place = Some(Place { at, of });
                        }
                    });
                    if saved.elapsed() >= SAVE_EVERY {
                        self.save_place();
                        saved = Instant::now();
                    }
                }
                Event::Paused => self.save_place(),
                Event::Finished => {
                    self.now_playing(|playing| {
                        if let Some(place) = &mut playing.place {
                            place.at = place.of;
                        }
                    });
                    self.save_place();
                    return Ok(());
                }
                Event::Failed => {
                    self.save_place();
                    return Err(Problem::VideoFailed);
                }
                Event::Closed => {
                    self.save_place();
                    return Ok(());
                }
            }
        }
    }

    fn now_playing(&self, change: impl FnOnce(&mut Playing)) {
        if let Some(playing) = &mut *self.playing.lock().unwrap() {
            change(playing);
        }
    }

    fn save_place(&self) {
        if let Some(Playing {
            name,
            place: Some(place),
            ..
        }) = &*self.playing.lock().unwrap()
        {
            self.places.put(name, *place);
        }
    }

    /// The app is closing: the place is saved and `mpv` closes with it.
    pub fn close(&self) {
        self.save_place();
        if let Ok(mut socket) = std::os::unix::net::UnixStream::connect(mpv::socket(&self.folder)) {
            let _ = socket.write_all(b"{\"command\":[\"quit\"]}\n");
        }
    }

    async fn streams(&self, choice: &Choice) -> Result<Vec<Stream>, Problem> {
        let id = self.stream_id(choice).await?;
        self.install_link()?.streams(&self.http, &id).await
    }

    fn listed(&self, choice: &Choice, source: usize) -> Option<String> {
        let listed = self.listed.lock().unwrap();
        let listed = listed.as_ref()?;
        let same = listed.of == choice.place_name();
        same.then(|| listed.addresses.get(source).cloned())?
    }

    /// Where the entry's video is, once it has one. The first entry of a list is Pulse Hunt.
    async fn address_to_play(
        &self,
        choice: &Choice,
        source: Option<usize>,
    ) -> Result<String, Problem> {
        let entry = match source {
            Some(source) => self.listed(choice, source),
            None => self
                .streams(choice)
                .await?
                .into_iter()
                .next()
                .map(|first| first.url),
        };
        let entry = entry.ok_or(Problem::NothingFound)?;
        self.install_link()?
            .wait_for_video(&self.http, &entry)
            .await
    }

    /// How Codename: Kaiju knows the title: by its IMDb number when it has one.
    async fn stream_id(&self, choice: &Choice) -> Result<String, Problem> {
        let page: TitlePage = match self.saved_title_page(choice.kind, choice.id) {
            Some(page) => page,
            None => self.title_page(choice.kind, choice.id).await?,
        };
        let id = page.imdb.unwrap_or_else(|| format!("tmdb:{}", choice.id));
        Ok(match choice.episode {
            Some(EpisodeNumber { season, number }) => format!("series/{id}:{season}:{number}"),
            None => format!("movie/{id}"),
        })
    }
}
