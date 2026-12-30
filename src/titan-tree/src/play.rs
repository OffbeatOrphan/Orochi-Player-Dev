use std::io::Write;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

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

/// What plays now, kept up to date in memory.
pub(crate) struct Playing {
    name: String,
    place: Option<Place>,
    length: f64,
}

impl TitanTree {
    /// Plays it in `mpv` and answers when the window has closed. The place is saved along the way.
    pub async fn play(&self, choice: &Choice) -> Result<(), Problem> {
        let Ok(_only_one) = self.one_at_a_time.try_lock() else {
            return Err(Problem::AlreadyPlaying);
        };
        let mut mpv = Mpv::open(&self.mpv, &self.folder, &choice.window_title()).await?;
        let address = tokio::select! {
            address = self.address_to_play(choice) => address,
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

    /// The first entry of the title's list, Pulse Hunt, once it has found a copy that plays.
    async fn address_to_play(&self, choice: &Choice) -> Result<String, Problem> {
        let link = self.install_link()?;
        let streams = link
            .streams(&self.http, &self.stream_id(choice).await?)
            .await?;
        let first = streams.into_iter().next().ok_or(Problem::NothingFound)?;
        link.wait_for_video(&self.http, &first.url).await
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
