//! The one place that talks to `mpv`, over an unnamed socket pair handed directly to the child.

use std::ffi::c_int;
use std::io::{self, Write};
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::net::UnixStream as StdUnixStream;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::UnixStream;
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::time::sleep;

use crate::Problem;
use crate::field_notes::FieldNotes;

/// How long `mpv` may take to close when asked before it is stopped forcefully.
const CLOSE_TIME: Duration = Duration::from_secs(2);
const POLL_STEP: Duration = Duration::from_millis(20);
const DROP_WAIT: Duration = Duration::from_millis(200);

/// Tracks the `mpv` child started by one `TitanTree`, so closing stops only its own player.
#[derive(Default)]
pub(crate) struct Running(Mutex<RunningState>);

#[derive(Default)]
struct RunningState {
    closing: bool,
    current: Option<Arc<ActiveProcess>>,
}

struct ActiveProcess {
    quit: Mutex<StdUnixStream>,
    child: Mutex<Option<Child>>,
}

impl Running {
    fn is_closing(&self) -> bool {
        self.0.lock().unwrap().closing
    }

    fn register(&self, process: &Arc<ActiveProcess>) -> bool {
        let mut state = self.0.lock().unwrap();
        if state.closing {
            return false;
        }
        state.current = Some(process.clone());
        true
    }

    fn clear(&self, process: &Arc<ActiveProcess>) {
        let mut state = self.0.lock().unwrap();
        if state
            .current
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, process))
        {
            state.current = None;
        }
    }

    /// Stops only the `mpv` started by this instance, including one that is still opening or hung.
    pub fn close_all(&self) {
        let current = {
            let mut state = self.0.lock().unwrap();
            state.closing = true;
            state.current.take()
        };
        if let Some(process) = current {
            process.stop(CLOSE_TIME);
        }
    }
}

impl ActiveProcess {
    fn send_quit(&self) {
        let mut socket = self.quit.lock().unwrap();
        let message = b"{\"command\":[\"quit\"]}\n";
        let mut written = 0;
        let deadline = Instant::now() + Duration::from_millis(200);
        while written < message.len() {
            match socket.write(&message[written..]) {
                Ok(0) => break,
                Ok(n) => written += n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
    }

    fn reap_if_exited(&self) -> bool {
        let mut slot = self.child.lock().unwrap();
        let Some(child) = slot.as_mut() else {
            return true;
        };
        match child.try_wait() {
            Ok(None) => false,
            Ok(Some(_)) | Err(_) => {
                *slot = None;
                true
            }
        }
    }

    fn kill_and_reap(&self) {
        let mut slot = self.child.lock().unwrap();
        if let Some(mut child) = slot.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn stop(&self, wait_limit: Duration) {
        if self.reap_if_exited() {
            return;
        }
        self.send_quit();
        let deadline = Instant::now() + wait_limit;
        while Instant::now() < deadline {
            if self.reap_if_exited() {
                return;
            }
            std::thread::sleep(POLL_STEP);
        }
        if !self.reap_if_exited() {
            self.kill_and_reap();
        }
    }

    async fn stop_async(&self, wait_limit: Duration) {
        if self.reap_if_exited() {
            return;
        }
        let deadline = Instant::now() + wait_limit;
        while Instant::now() < deadline {
            if self.reap_if_exited() {
                return;
            }
            sleep(POLL_STEP).await;
        }
        if !self.reap_if_exited() {
            self.kill_and_reap();
        }
    }
}

/// Moves a descriptor past standard input, output and error (`0..=2`), which `spawn` replaces with `/dev/null`.
fn above_stdio(mut stream: StdUnixStream) -> io::Result<StdUnixStream> {
    let mut low = Vec::new();
    while stream.as_raw_fd() < 3 {
        let next = stream.try_clone()?;
        low.push(stream);
        stream = next;
    }
    Ok(stream)
}

/// Clears `FD_CLOEXEC` on one file descriptor after `fork` and before `exec`.
fn clear_cloexec(fd: RawFd) -> io::Result<()> {
    // `F_SETFD` is 2 across Linux and POSIX (`<fcntl.h>`).
    const F_SETFD: c_int = 2;
    unsafe extern "C" {
        fn fcntl(fd: c_int, cmd: c_int, ...) -> c_int;
    }
    // Safety: `fcntl(fd, F_SETFD, 0)` is async-signal-safe per POSIX, allocates nothing,
    // and clears only `FD_CLOEXEC` on `fd`, which is the child end of our socket pair.
    if unsafe { fcntl(fd, F_SETFD, 0) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(crate) struct Mpv {
    running: Arc<Running>,
    active: Arc<ActiveProcess>,
    events: Lines<BufReader<OwnedReadHalf>>,
    socket: OwnedWriteHalf,
    title: String,
    /// The video was stopped. A script that loads it anew does that too, and then `mpv` is not idle after it.
    stopped: bool,
    way: Way,
    warned: bool,
    notes: Arc<FieldNotes>,
}

impl Drop for Mpv {
    fn drop(&mut self) {
        self.notes.forget_mpv();
        self.running.clear(&self.active);
        if !self.active.reap_if_exited() {
            self.active.stop(DROP_WAIT);
        }
    }
}

/// More than the time between two pictures, in seconds: a video that got this much further plays.
const MOVED_ON: f64 = 0.1;

/// How far a video is that was loaded or sent to another spot.
#[derive(PartialEq)]
enum Way {
    Jumping,
    /// `mpv` still tells a spot or two, also while paused and when nothing comes after them in a broken copy: where it was
    /// sent, and the picture nearest to that. This is the earliest of them.
    There(f64),
    Playing,
}

pub(crate) enum Event {
    /// It plays, and is here, in seconds.
    At(f64),
    /// It was sent here, in seconds, and does not play on from there yet. Perhaps it never will.
    Jump(f64),
    /// How long the video is, in seconds.
    Length(f64),
    Paused,
    /// The video came to its end, or the copy stops there.
    Ended,
    /// `mpv` could not go on with it.
    Failed,
    /// The viewer closed the window, or stopped the video.
    Closed,
}

/// What `mpv` tells.
#[derive(Deserialize)]
pub(crate) struct Line {
    pub event: Option<String>,
    pub name: Option<String>,
    pub data: Option<Value>,
    pub reason: Option<String>,
    pub file_error: Option<String>,
}

impl Mpv {
    /// Opens the window at once, before there is anything to play.
    pub async fn open(
        program: &Path,
        running: &Arc<Running>,
        title: &str,
        notes: &Arc<FieldNotes>,
    ) -> Result<Self, Problem> {
        if running.is_closing() {
            return Err(Problem::MpvFailed);
        }
        let (ours, theirs) = StdUnixStream::pair().map_err(|_| Problem::MpvFailed)?;
        let ours = above_stdio(ours).map_err(|_| Problem::MpvFailed)?;
        let quit = above_stdio(ours.try_clone().map_err(|_| Problem::MpvFailed)?)
            .map_err(|_| Problem::MpvFailed)?;
        let theirs = above_stdio(theirs).map_err(|_| Problem::MpvFailed)?;
        ours.set_nonblocking(true).map_err(|_| Problem::MpvFailed)?;
        let stream = UnixStream::from_std(ours).map_err(|_| Problem::MpvFailed)?;
        let child_fd = theirs.as_raw_fd();
        let mut command = Command::new(program);
        // The address is never an argument: every user of the computer can read those.
        command
            .arg(format!("--input-ipc-client=fd://{child_fd}"))
            .arg(format!("--force-media-title={title}"))
            .args([
                "--ytdl=no",
                "--write-filename-in-watch-later-config=no",
                "--load-unsafe-playlists=no",
                "--demuxer-lavf-o-add=protocol_whitelist=\"http,https,tcp,tls,crypto\"",
                "--idle=yes",
                "--force-window=immediate",
                "--fullscreen=yes",
                "--keep-open=no",
                "--resume-playback=no",
                "--save-position-on-quit=no",
                "--no-terminal",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        // Safety: the closure calls only `clear_cloexec(child_fd)` (`fcntl(F_SETFD, 0)`), which is
        // async-signal-safe, allocates nothing, and touches only `child_fd` (held open by `theirs`
        // until after `spawn`, so no other code can close or reuse it during `fork`/`exec`).
        unsafe {
            command.pre_exec(move || clear_cloexec(child_fd));
        }
        let child = command.spawn().map_err(|_| Problem::MpvMissing)?;
        drop(theirs);

        let active = Arc::new(ActiveProcess {
            quit: Mutex::new(quit),
            child: Mutex::new(Some(child)),
        });
        if !running.register(&active) {
            active.stop(CLOSE_TIME);
            return Err(Problem::MpvFailed);
        }
        let (events, socket) = stream.into_split();
        notes.forget_mpv();
        let mut mpv = Self {
            running: running.clone(),
            active,
            events: BufReader::new(events).lines(),
            socket,
            title: title.to_owned(),
            stopped: false,
            way: Way::Playing,
            warned: false,
            notes: notes.clone(),
        };
        mpv.tell(json!(["set_property", "save-watch-history", false]))
            .await;
        for (key, action) in [
            ("Q", "quit"),
            ("F8", "ignore"),
            ("g-p", "ignore"),
            ("g-r", "ignore"),
        ] {
            mpv.tell(json!(["keybind", key, action])).await;
        }
        let observed = [
            "time-pos",
            "duration",
            "pause",
            "idle-active",
            // For the Field Notes alone.
            "paused-for-cache",
            "mpv-version",
        ];
        for (number, property) in observed.iter().enumerate() {
            mpv.tell(json!(["observe_property", number + 1, property]))
                .await;
        }
        Ok(mpv)
    }

    /// Shown over the window until a video plays.
    pub async fn say(&mut self, text: &str) {
        self.tell(json!(["show-text", text, 600_000])).await;
    }

    /// Told over the picture, once in each window.
    pub async fn warn(&mut self, problem: Problem) {
        if !self.warned {
            self.warned = true;
            self.notes.learn("problem", problem.name());
            self.tell(json!(["show-text", problem.to_string(), 10_000]))
                .await;
        }
    }

    pub async fn rename(&mut self, title: &str) {
        self.title = title.to_owned();
        self.tell(json!(["set_property", "force-media-title", title]))
            .await;
    }

    pub async fn play(&mut self, address: &str, from: Option<f64>) {
        self.tell(json!(["show-text", ""])).await;
        let start = from.map_or("none".to_owned(), |from| format!("{from:.3}"));
        self.tell(json!(["set_property", "start", start])).await;
        self.tell(json!(["loadfile", address])).await;
        self.tell(json!(["set_property", "playlist/0/title", &self.title]))
            .await;
    }

    /// A socket that is gone is heard as `Closed`.
    async fn tell(&mut self, command: Value) {
        let line = format!("{}\n", json!({ "command": command }));
        let _ = self.socket.write_all(line.as_bytes()).await;
    }

    pub async fn next(&mut self) -> Event {
        while let Ok(Some(line)) = self.events.next_line().await {
            let Ok(line) = serde_json::from_str::<Line>(&line) else {
                continue;
            };
            self.notes.heard(&line);
            let number = line.data.as_ref().and_then(Value::as_f64);
            match (line.event.as_deref(), line.name.as_deref(), number) {
                (Some("property-change"), Some("time-pos"), Some(at)) => {
                    match self.way {
                        Way::There(first) if at > first + MOVED_ON => self.way = Way::Playing,
                        Way::There(first) => self.way = Way::There(first.min(at)),
                        _ => {}
                    }
                    if self.way != Way::Playing {
                        return Event::Jump(at);
                    }
                    self.notes.reached("playing_seconds");
                    return Event::At(at);
                }
                (Some("seek"), ..) => self.way = Way::Jumping,
                // It comes for a broken copy too.
                (Some("playback-restart"), ..) => self.way = Way::There(f64::INFINITY),
                // A broken copy can say it is 0 seconds long.
                (Some("property-change"), Some("duration"), Some(of)) if of > 0.0 => {
                    return Event::Length(of);
                }
                (Some("property-change"), Some("pause"), _) if line.data == Some(true.into()) => {
                    return Event::Paused;
                }
                (Some("property-change"), Some("idle-active"), _)
                    if self.stopped && line.data == Some(true.into()) =>
                {
                    return Event::Closed;
                }
                // The spot it starts from is told before there is a picture, like that of a jump.
                (Some("start-file"), ..) => (self.stopped, self.way) = (false, Way::Jumping),
                (Some("end-file"), ..) => match line.reason.as_deref() {
                    Some("eof") => return Event::Ended,
                    Some("error") => return Event::Failed,
                    Some("stop") => self.stopped = true,
                    _ => {}
                },
                _ => {}
            }
        }
        Event::Closed
    }

    pub async fn closed(&mut self) {
        while !matches!(self.next().await, Event::Closed) {}
    }

    pub async fn close(mut self) {
        self.tell(json!(["quit"])).await;
        self.active.stop_async(CLOSE_TIME).await;
        self.running.clear(&self.active);
    }
}
