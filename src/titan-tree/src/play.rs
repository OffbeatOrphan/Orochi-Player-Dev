use std::io::Write;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::kaiju::Stream;
use crate::mpv::{self, Event, Mpv};
use crate::places::Place;
use crate::{Kind, Problem, TitanTree, TitlePage};

/// How often the place goes to the disk while a video plays.
const SAVE_EVERY: Duration = Duration::from_secs(5);

/// How long a list is good for a press of Play.
const LIST_KEPT: Duration = Duration::from_secs(10 * 60);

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

/// The newest list. Its addresses stay here: they are secret.
pub(crate) struct Listed {
    of: String,
    streams: Vec<Stream>,
    at: Instant,
}

/// What plays now, kept up to date in memory.
pub(crate) struct Playing {
    name: String,
    place: Option<Place>,
    length: f64,
}

impl TitanTree {
    /// Asks for the list before Play is pressed: Codename: Kaiju starts to look for a copy that plays as soon as it is
    /// asked, so the video is ready, or nearly, when the viewer has read the page.
    pub async fn prepare(&self, choice: &Choice) -> Result<(), Problem> {
        if self.listed(choice).is_none() {
            self.streams(choice).await?;
        }
        Ok(())
    }

    /// Everything Codename: Kaiju offers for it. Asked anew, as slow searches may have added to it.
    pub async fn sources(&self, choice: &Choice) -> Result<Vec<Source>, Problem> {
        let streams = self.streams(choice).await?;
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
                self.listed.lock().unwrap().take();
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
        if end.is_err() {
            self.listed.lock().unwrap().take();
        }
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

    /// The title's list, asked for once however many wait for it, and kept.
    async fn streams(&self, choice: &Choice) -> Result<Vec<Stream>, Problem> {
        let of = choice.place_name();
        let shared = self.once.fetch::<Vec<Stream>>(&format!("list:{of}"));
        let streams = shared.get_or_init(|| async {
            let id = self.stream_id(choice).await?;
            let streams = self.install_link()?.streams(&self.http, &id).await?;
            *self.listed.lock().unwrap() = Some(Listed {
                of,
                streams: streams.clone(),
                at: Instant::now(),
            });
            Ok(streams)
        });
        streams.await.clone()
    }

    fn listed(&self, choice: &Choice) -> Option<Vec<Stream>> {
        let listed = self.listed.lock().unwrap();
        let good = |list: &&Listed| list.of == choice.place_name() && list.at.elapsed() < LIST_KEPT;
        listed
            .as_ref()
            .filter(good)
            .map(|list| list.streams.clone())
    }

    /// Where the entry's video is, once it has one. The first entry of a list is Pulse Hunt.
    async fn address_to_play(
        &self,
        choice: &Choice,
        source: Option<usize>,
    ) -> Result<String, Problem> {
        let streams = match (self.listed(choice), source) {
            (Some(streams), _) => streams,
            (None, None) => self.streams(choice).await?,
            // The number is of a list that is gone.
            (None, Some(_)) => return Err(Problem::ListTooOld),
        };
        let entry = streams
            .get(source.unwrap_or(0))
            .ok_or(Problem::NothingFound)?;
        self.install_link()?
            .wait_for_video(&self.http, &entry.url)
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
