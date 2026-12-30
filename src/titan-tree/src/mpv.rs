//! The one place that talks to `mpv`, over the socket it opens for whoever started it.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::UnixStream;
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::process::{Child, Command};
use tokio::time::{sleep, timeout};

use crate::Problem;

/// How long `mpv` may take to open its window, and to close when asked.
const OPEN_TIME: Duration = Duration::from_secs(10);
const CLOSE_TIME: Duration = Duration::from_secs(5);

pub(crate) struct Mpv {
    child: Child,
    events: Lines<BufReader<OwnedReadHalf>>,
    socket: OwnedWriteHalf,
    title: String,
}

pub(crate) enum Event {
    /// Where it is, in seconds.
    At(f64),
    /// How long the video is, in seconds.
    Length(f64),
    Paused,
    /// The video played to its end.
    Finished,
    /// The video could not be played.
    Failed,
    /// The viewer closed the window.
    Closed,
}

#[derive(Deserialize)]
struct Line {
    event: Option<String>,
    name: Option<String>,
    data: Option<Value>,
    reason: Option<String>,
}

/// Where the socket is. The folder can be opened by the user only, so nobody else can steer `mpv`.
pub(crate) fn socket(folder: &Path) -> PathBuf {
    folder.join("mpv.sock")
}

impl Mpv {
    /// Opens the window at once, before there is anything to play.
    pub async fn open(program: &Path, folder: &Path, title: &str) -> Result<Self, Problem> {
        let socket = socket(folder);
        let _ = std::fs::remove_file(&socket);
        let mut option = std::ffi::OsString::from("--input-ipc-server=");
        option.push(&socket);
        // The address is never an argument: every user of the computer can read those.
        let mut child = Command::new(program)
            .arg(option)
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
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| Problem::MpvMissing)?;
        let connected = timeout(OPEN_TIME, async {
            loop {
                if let Ok(stream) = UnixStream::connect(&socket).await {
                    return Some(stream);
                }
                if !matches!(child.try_wait(), Ok(None)) {
                    return None;
                }
                sleep(Duration::from_millis(20)).await;
            }
        });
        let stream = connected.await.ok().flatten().ok_or(Problem::MpvFailed)?;
        let (events, socket) = stream.into_split();
        let mut mpv = Self {
            child,
            events: BufReader::new(events).lines(),
            socket,
            title: title.to_owned(),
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
        for (number, property) in ["time-pos", "duration", "pause"].iter().enumerate() {
            mpv.tell(json!(["observe_property", number + 1, property]))
                .await;
        }
        mpv.tell(json!(["show-text", "Finding something to play…", 600_000]))
            .await;
        Ok(mpv)
    }

    pub async fn play(&mut self, address: &str, from: Option<f64>) {
        self.tell(json!(["show-text", ""])).await;
        if let Some(from) = from {
            self.tell(json!(["set_property", "start", format!("{from:.3}")]))
                .await;
        }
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
            let number = line.data.as_ref().and_then(Value::as_f64);
            match (line.event.as_deref(), line.name.as_deref(), number) {
                (Some("property-change"), Some("time-pos"), Some(at)) => return Event::At(at),
                (Some("property-change"), Some("duration"), Some(of)) => return Event::Length(of),
                (Some("property-change"), Some("pause"), _) if line.data == Some(true.into()) => {
                    return Event::Paused;
                }
                (Some("end-file"), ..) => match line.reason.as_deref() {
                    Some("eof") => return Event::Finished,
                    Some("error") => return Event::Failed,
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
        if timeout(CLOSE_TIME, self.child.wait()).await.is_err() {
            let _ = self.child.kill().await;
        }
    }
}
