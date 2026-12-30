use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::kaiju::{Stream, TitleId, Wanted};
use crate::mpv::{Event, Mpv};
use crate::places::Place;
use crate::{Kind, Problem, TitanTree};

/// How often the place goes to the disk while a video plays.
const SAVE_EVERY: Duration = Duration::from_secs(5);

/// With this many seconds left, the next episode is prepared.
const NEAR_THE_END: f64 = 4.0 * 60.0;

/// A copy with less than this much of the length known before is only a piece of the title.
const WHOLE: f64 = 0.75;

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

/// A title's list. Its addresses stay here: they are secret.
pub(crate) struct Listed {
    streams: Vec<Stream>,
    at: Instant,
}

/// What plays now, kept up to date in memory. Both times are in seconds.
pub(crate) struct Playing {
    name: String,
    at: Option<f64>,
    length: Option<f64>,
    /// The place it started from.
    before: Option<Place>,
}

impl Playing {
    /// Nothing for a piece of the title: `mpv` starts it at its end, which would pass for watched.
    fn place(&self) -> Option<Place> {
        let (at, of) = (self.at?, self.length?);
        let piece = |before: Place| of < before.of * WHOLE;
        (!self.before.is_some_and(piece)).then_some(Place { at, of })
    }
}

/// What went wrong, and with which title or episode: a series may have gone on since Play was pressed.
#[derive(Debug, Serialize)]
pub struct PlayProblem {
    pub last: Choice,
    pub problem: String,
}

impl PlayProblem {
    fn new(last: Choice, problem: Problem) -> Self {
        let problem = problem.to_string();
        Self { last, problem }
    }
}

/// How a video came to its end.
enum End {
    /// The viewer closed the window.
    Closed,
    /// It was watched to its end.
    Finished,
}

/// The entry the viewer chose, or the first one, which is Pulse Hunt.
fn entry_to_play(streams: &[Stream], source: Option<usize>) -> Result<&Stream, Problem> {
    let entry = streams
        .get(source.unwrap_or(0))
        .ok_or(Problem::NothingFound)?;
    if entry.never_plays() {
        return Err(Problem::NeverPlays);
    }
    Ok(entry)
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
        entry_to_play(&streams, None)?;
        let source = |stream: Stream| Source {
            name: stream.name,
            details: stream.title,
        };
        Ok(streams.into_iter().map(source).collect())
    }

    /// Plays it in `mpv`, and a series on to its next episodes, and answers what played last when the window has
    /// closed. The place is saved along the way.
    ///
    /// `source` is an entry of the last list by its number; without one, Codename: Kaiju picks.
    pub async fn play(
        &self,
        choice: &Choice,
        source: Option<usize>,
    ) -> Result<Choice, PlayProblem> {
        let failed = |problem| PlayProblem::new(choice.clone(), problem);
        let Ok(_only_one) = self.one_at_a_time.try_lock() else {
            return Err(failed(Problem::AlreadyPlaying));
        };
        // What is known already is said before the window covers the screen.
        let known = self.known_entry(choice, source);
        known.map_err(|problem| {
            self.forget_list(choice);
            failed(problem)
        })?;
        let opened = Mpv::open(&self.mpv, &self.running_mpv, &choice.window_title()).await;
        let mut mpv = opened.map_err(failed)?;
        let mut now = choice.clone();
        let mut end = self.play_one(&mut mpv, &now, source).await;
        while let Ok(End::Finished) = end {
            let next = tokio::select! {
                next = self.next_episode(&now) => next,
                () = mpv.closed() => None,
            };
            let Some(next) = next else { break };
            mpv.rename(&next.window_title()).await;
            end = self.play_one(&mut mpv, &next, None).await;
            // An episode nobody has yet is no problem: the series ends with the one before.
            if let Err(Problem::NothingFound | Problem::NothingPlays | Problem::NeverPlays) = end {
                end = Ok(End::Finished);
                break;
            }
            now = next;
        }
        mpv.close().await;
        match end {
            Ok(_) => Ok(now),
            Err(problem) => Err(PlayProblem::new(now, problem)),
        }
    }

    /// Plays one title. When its copy breaks, its place is saved and the viewer is told.
    async fn play_one(
        &self,
        mpv: &mut Mpv,
        choice: &Choice,
        source: Option<usize>,
    ) -> Result<End, Problem> {
        mpv.say("Finding something to play…").await;
        let address = tokio::select! {
            address = self.address_to_play(choice, source) => address,
            () = mpv.closed() => return Ok(End::Closed),
        };
        let address = address.inspect_err(|_| self.forget_list(choice))?;
        let before = self.place(choice);
        *self.playing.lock().unwrap() = Some(Playing {
            name: choice.place_name(),
            at: None,
            length: None,
            before,
        });
        mpv.play(&address, before.map(|place| place.at)).await;
        let end = self.follow(mpv, choice).await;
        self.playing.lock().unwrap().take();
        end.inspect_err(|_| self.forget_list(choice))
    }

    async fn follow(&self, mpv: &mut Mpv, choice: &Choice) -> Result<End, Problem> {
        let mut saved = Instant::now();
        // The next episode is asked for once, near the end, while this one plays on.
        let next = self.prepare_next(choice);
        tokio::pin!(next);
        let (mut near_the_end, mut asked) = (false, false);
        loop {
            let event = tokio::select! {
                event = mpv.next() => event,
                () = &mut next, if near_the_end && !asked => {
                    asked = true;
                    continue;
                }
            };
            match event {
                Event::Length(length) => {
                    self.now_playing(|playing| playing.length = Some(length));
                }
                Event::At(at) => {
                    self.now_playing(|playing| playing.at = Some(at));
                    let place = self.now_playing(|playing| playing.place()).flatten();
                    near_the_end |= place.is_some_and(|place| place.of - place.at < NEAR_THE_END);
                    if saved.elapsed() >= SAVE_EVERY {
                        self.save_place();
                        saved = Instant::now();
                    }
                }
                Event::Paused => self.save_place(),
                Event::Ended => {
                    // A shorter copy can end before the saved place, with no picture shown.
                    self.now_playing(|playing| {
                        playing.at = playing.at.or(playing.before.map(|place| place.at));
                    });
                    self.save_place();
                    // Before its end the copy broke.
                    return if self.watched() {
                        Ok(End::Finished)
                    } else {
                        Err(Problem::VideoFailed)
                    };
                }
                Event::Failed => {
                    // `mpv` can stand at the end of what there is of it. That is not watched.
                    if !self.watched() {
                        self.save_place();
                    }
                    return Err(Problem::VideoFailed);
                }
                Event::Closed => {
                    self.save_place();
                    return Ok(End::Closed);
                }
            }
        }
    }

    async fn prepare_next(&self, choice: &Choice) {
        if let Some(next) = self.next_episode(choice).await {
            // A problem here shows when the episode's turn comes.
            let _ = self.prepare(&next).await;
        }
    }

    /// The episode after this one, in the next season when this was the last of its own. Specials lead nowhere.
    async fn next_episode(&self, choice: &Choice) -> Option<Choice> {
        let EpisodeNumber { season, number } = choice.episode?;
        let mut next = self.first_episode(choice.id, season, number + 1).await;
        if next.is_none() && season > 0 {
            let page = self.saved_title_page(choice.kind, choice.id)?;
            let later = page.seasons.iter().map(|season| season.number);
            let after = later.filter(|&number| number > season).min()?;
            next = self.first_episode(choice.id, after, 1).await;
        }
        Some(Choice {
            episode: next,
            ..choice.clone()
        })
        .filter(|choice| choice.episode.is_some())
    }

    /// The season's first episode numbered `from` or later.
    async fn first_episode(&self, id: u64, season: u32, from: u32) -> Option<EpisodeNumber> {
        let episodes = match self.saved_season(id, season) {
            Some(episodes) => episodes,
            None => self.season(id, season).await.ok()?,
        };
        let numbers = episodes.iter().map(|episode| episode.number);
        let number = numbers.filter(|&number| number >= from).min()?;
        Some(EpisodeNumber { season, number })
    }

    fn now_playing<T>(&self, with: impl FnOnce(&mut Playing) -> T) -> Option<T> {
        self.playing.lock().unwrap().as_mut().map(with)
    }

    fn watched(&self) -> bool {
        let place = self.now_playing(|playing| playing.place()).flatten();
        place.is_some_and(|place| place.watched())
    }

    fn save_place(&self) {
        let now = self.now_playing(|playing| Some((playing.name.clone(), playing.place()?)));
        if let Some((name, place)) = now.flatten() {
            self.places.put(&name, place);
        }
    }

    /// The app is closing: the place is saved and `mpv` closes with it.
    pub fn close(&self) {
        self.save_place();
        self.running_mpv.close_all();
    }

    /// The title's list, asked for once however many wait for it, and kept.
    async fn streams(&self, choice: &Choice) -> Result<Vec<Stream>, Problem> {
        let of = choice.place_name();
        let name = format!("list:{of}");
        let shared = self.once.fetch::<Vec<Stream>>(&name);
        let streams = shared.get_or_init(|| async {
            let wanted = self.wanted(choice).await?;
            let link = self.install_link()?;
            let streams = link.streams(&self.http, &wanted).await?;
            let mut listed = self.listed.lock().unwrap();
            if !self.once.is_shared(&name, &shared) {
                // The settings were saved meanwhile. This list is for whoever still waits for it, and no other: a newer
                // one may be on the screen, and the viewer picks from that by number.
                return Ok(streams);
            }
            listed.retain(|_, list| list.at.elapsed() < LIST_KEPT);
            let list = Listed {
                streams: streams.clone(),
                at: Instant::now(),
            };
            listed.insert(of, list);
            drop(listed);
            Ok(streams)
        });
        streams.await.clone()
    }

    fn listed(&self, choice: &Choice) -> Option<Vec<Stream>> {
        let listed = self.listed.lock().unwrap();
        let list = listed.get(&choice.place_name())?;
        (list.at.elapsed() < LIST_KEPT).then(|| list.streams.clone())
    }

    /// The next press asks for a new one.
    fn forget_list(&self, choice: &Choice) {
        self.listed.lock().unwrap().remove(&choice.place_name());
    }

    /// The entry to play, or nothing when the list must be asked for first.
    fn known_entry(
        &self,
        choice: &Choice,
        source: Option<usize>,
    ) -> Result<Option<Stream>, Problem> {
        match (self.listed(choice), source) {
            (Some(streams), _) => entry_to_play(&streams, source).cloned().map(Some),
            (None, None) => Ok(None),
            // The number is of a list that is gone.
            (None, Some(_)) => Err(Problem::ListTooOld),
        }
    }

    /// Where the entry's video is, once it has one.
    async fn address_to_play(
        &self,
        choice: &Choice,
        source: Option<usize>,
    ) -> Result<String, Problem> {
        let entry = match self.known_entry(choice, source)? {
            Some(entry) => entry,
            None => entry_to_play(&self.streams(choice).await?, source)?.clone(),
        };
        self.install_link()?
            .wait_for_video(&self.http, &entry.url)
            .await
    }

    async fn wanted(&self, choice: &Choice) -> Result<Wanted, Problem> {
        let page = match self.saved_title_page(choice.kind, choice.id) {
            Some(page) => page,
            None => self.title_page(choice.kind, choice.id).await?,
        };
        Ok(Wanted {
            title: page.imdb.map_or(TitleId::Tmdb(choice.id), TitleId::Imdb),
            episode: choice.episode,
        })
    }
}
