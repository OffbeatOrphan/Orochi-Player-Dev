//! What stands in for the world in a test: a small web server, and the app with a settings folder of its own.

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener};
use std::os::unix::fs::symlink;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};
use tauri::test::{
    INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
};
use tauri::webview::InvokeRequest;
use tauri::{App, Manager, WebviewWindow, WebviewWindowBuilder};
use titan_tree::{Outside, TitanTree};

use crate::limit::{self, Waiting};

/// What a working install link and key are in every test. Both hold "secret", so a leak is easy to look for.
pub const LINK_PATH: &str = "/stremio/secret-link/manifest.json";
pub const KEY: &str = "secretkey";
pub const KAIJU: &str = r#"{"id":"com.codenamekaiju.addon","name":"Codename: Kaiju"}"#;

/// A stand-in at which the link and the key work.
pub fn working() -> StandIn {
    let server = StandIn::start();
    server.answer(LINK_PATH, 200, KAIJU);
    server.answer("/3/configuration?api_key=secretkey", 200, "{}");
    server
}

#[derive(Clone)]
struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
    chunked: bool,
}

type Answers = Arc<Mutex<HashMap<String, Reply>>>;
type Holds = Arc<Mutex<HashMap<String, (Sender<()>, Receiver<()>)>>>;

pub struct Hold {
    test: String,
    path: String,
    arrived: Receiver<()>,
    release: Sender<()>,
}

impl Hold {
    pub fn wait_arrived(&self) {
        let _waiting = Waiting::new(&self.test, format!("a request for {}", self.path));
        self.arrived.recv().unwrap();
    }

    pub fn release(self) {
        let _ = self.release.send(());
    }
}

pub struct StandIn {
    address: SocketAddr,
    answers: Answers,
    holds: Holds,
    asked: Arc<Mutex<Vec<(String, String)>>>,
    pause: Arc<Mutex<Duration>>,
}

impl StandIn {
    pub fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let answers = Answers::default();
        let holds = Holds::default();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let pause = Arc::new(Mutex::new(Duration::ZERO));
        let (known, held, seen) = (answers.clone(), holds.clone(), asked.clone());
        let time = pause.clone();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (known, held, seen) = (known.clone(), held.clone(), seen.clone());
                let time = *time.lock().unwrap();
                thread::spawn(move || {
                    let mut lines = BufReader::new(&stream).lines().map_while(Result::ok);
                    let first = lines.next().unwrap_or_default();
                    let path = first.split(' ').nth(1).unwrap_or_default().to_owned();
                    let headers: Vec<_> = lines.take_while(|line| !line.is_empty()).collect();
                    seen.lock()
                        .unwrap()
                        .push((path.clone(), headers.join("\n")));
                    thread::sleep(time);
                    let gate = held.lock().unwrap().remove(&path);
                    if let Some((arrived, release)) = gate {
                        let _ = arrived.send(());
                        let _ = release.recv();
                    }
                    let reply = known.lock().unwrap().get(&path).cloned().unwrap_or(Reply {
                        status: 404,
                        headers: Vec::new(),
                        body: String::new(),
                        chunked: false,
                    });
                    let extra: String = reply
                        .headers
                        .iter()
                        .map(|(k, v)| format!("{k}: {v}\r\n"))
                        .collect();
                    if reply.chunked {
                        if write!(
                            &stream,
                            "HTTP/1.1 {} x\r\n{extra}transfer-encoding: chunked\r\nconnection: close\r\n\r\n",
                            reply.status,
                        )
                        .is_ok()
                        {
                            for part in reply.body.as_bytes().chunks(64 * 1024) {
                                if write!(&stream, "{:x}\r\n", part.len()).is_err()
                                    || (&stream).write_all(part).is_err()
                                    || (&stream).write_all(b"\r\n").is_err()
                                {
                                    break;
                                }
                            }
                            let _ = (&stream).write_all(b"0\r\n\r\n");
                        }
                    } else {
                        let _ = write!(
                            &stream,
                            "HTTP/1.1 {} x\r\n{extra}content-length: {}\r\nconnection: close\r\n\r\n{}",
                            reply.status,
                            reply.body.len(),
                            reply.body
                        );
                    }
                });
            }
        });
        Self {
            address,
            answers,
            holds,
            asked,
            pause,
        }
    }

    pub fn answer(&self, path: &str, status: u16, body: &str) {
        let reply = Reply {
            status,
            headers: Vec::new(),
            body: body.to_owned(),
            chunked: false,
        };
        self.answers.lock().unwrap().insert(path.to_owned(), reply);
    }

    pub fn chunked(&self, path: &str, status: u16, body: &str) {
        let reply = Reply {
            status,
            headers: Vec::new(),
            body: body.to_owned(),
            chunked: true,
        };
        self.answers.lock().unwrap().insert(path.to_owned(), reply);
    }

    pub fn redirect(&self, path: &str, status: u16, location: &str) {
        let reply = Reply {
            status,
            headers: vec![("location".to_owned(), location.to_owned())],
            body: String::new(),
            chunked: false,
        };
        self.answers.lock().unwrap().insert(path.to_owned(), reply);
    }

    /// Holds the next request for `path` after recording it, until `Hold::release` is called.
    pub fn hold(&self, path: &str) -> Hold {
        let (arrived_tx, arrived_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        self.holds
            .lock()
            .unwrap()
            .insert(path.to_owned(), (arrived_tx, release_rx));
        Hold {
            test: limit::test(),
            path: path.to_owned(),
            arrived: arrived_rx,
            release: release_tx,
        }
    }

    pub fn asked(&self, path: &str, header: &str) -> bool {
        let asked = self.asked.lock().unwrap();
        asked.iter().any(|(p, h)| p == path && h.contains(header))
    }

    pub fn times_asked(&self, path: &str) -> usize {
        let asked = self.asked.lock().unwrap();
        asked.iter().filter(|(p, _)| p == path).count()
    }

    /// Every answer from now on takes this long.
    pub fn slow_down(&self, time: Duration) {
        *self.pause.lock().unwrap() = time;
    }

    pub fn request_count(&self) -> usize {
        self.asked.lock().unwrap().len()
    }

    pub fn url(&self, path: &str) -> String {
        format!("http://{}{path}", self.address)
    }

    pub fn host(&self) -> String {
        self.address.to_string()
    }
}

#[derive(Clone)]
pub struct Caller {
    test: String,
    webview: WebviewWindow<MockRuntime>,
}

impl Caller {
    /// What the app does when its last window closes.
    pub fn close_app(&self) {
        let _waiting = Waiting::new(&self.test, "the app to close".to_owned());
        self.webview.state::<TitanTree>().close();
    }

    pub fn call(&self, command: &str, arguments: Value) -> Result<Value, Value> {
        let request = InvokeRequest {
            cmd: command.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: arguments.into(),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        };
        let _waiting = Waiting::new(&self.test, format!("the answer to `{command}`"));
        get_ipc_response(&self.webview, request).map(|body| body.deserialize().unwrap())
    }
}

pub struct Window {
    test: String,
    home: Option<Arc<tempfile::TempDir>>,
    folder: PathBuf,
    webview: WebviewWindow<MockRuntime>,
    _app: App<MockRuntime>,
}

impl Window {
    pub fn open(server: &StandIn) -> Self {
        let home = Arc::new(tempfile::tempdir().unwrap());
        let folder = home.path().join("settings");
        Self::open_in(Some(home), folder, server)
    }

    /// The app with a working link and key saved.
    pub fn open_ready(server: &StandIn) -> Self {
        let window = Self::open(server);
        let input = json!({ "installLink": server.url(LINK_PATH), "tmdbKey": KEY });
        window
            .call("save_setup", json!({ "input": input }))
            .unwrap();
        window
    }

    /// The app with a working link, key, and shorter freeze threshold for counting many freezes.
    pub fn open_ready_with_freeze(server: &StandIn, freeze: Duration) -> Self {
        let home = Arc::new(tempfile::tempdir().unwrap());
        let folder = home.path().join("settings");
        let window = Self::open_with(Some(home), folder, server, freeze);
        let input = json!({ "installLink": server.url(LINK_PATH), "tmdbKey": KEY });
        window
            .call("save_setup", json!({ "input": input }))
            .unwrap();
        window
    }

    pub fn open_folder(folder: PathBuf, server: &StandIn) -> Self {
        Self::open_in(None, folder, server)
    }

    /// The app started again with the same settings folder.
    pub fn reopen(&self, server: &StandIn) -> Self {
        Self::open_in(self.home.clone(), self.folder.clone(), server)
    }

    fn open_in(home: Option<Arc<tempfile::TempDir>>, folder: PathBuf, server: &StandIn) -> Self {
        Self::open_with(home, folder, server, Outside::default().freeze)
    }

    fn open_with(
        home: Option<Arc<tempfile::TempDir>>,
        folder: PathBuf,
        server: &StandIn,
        freeze: Duration,
    ) -> Self {
        let outside = Outside {
            tmdb: server.url("/3"),
            mpv: folder.with_file_name("mpv"),
            freeze,
        };
        let titan = TitanTree::new(folder.clone(), outside);
        let app = orochi_player::app(mock_builder(), titan)
            .build(mock_context(noop_assets()))
            .unwrap();
        let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        Self {
            test: limit::test(),
            home,
            folder,
            webview,
            _app: app,
        }
    }

    /// Puts the stand-in `mpv` in place, to do as `plan` says.
    pub fn mpv(&self, plan: Value) {
        fs::write(self.folder.with_file_name("mpv.json"), plan.to_string()).unwrap();
        let program = self.folder.with_file_name("mpv");
        if !program.exists() {
            symlink(
                concat!(env!("CARGO_MANIFEST_DIR"), "/tests/app/stand_in_mpv.py"),
                program,
            )
            .unwrap();
        }
    }

    /// What `mpv` was started with and told, in order.
    pub fn told(&self) -> Vec<Value> {
        let told = fs::read_to_string(self.folder.with_file_name("mpv.told")).unwrap_or_default();
        told.lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    pub fn close_app(&self) {
        self.caller().close_app();
    }

    /// The same call twice at the same time.
    pub fn call_twice(&self, command: &str, arguments: Value) -> [Result<Value, Value>; 2] {
        let caller = self.caller();
        thread::scope(|scope| {
            [arguments.clone(), arguments]
                .map(|arguments| scope.spawn(|| caller.call(command, arguments)))
                .map(|one| one.join().unwrap())
        })
    }

    pub fn folder(&self) -> PathBuf {
        self.folder.clone()
    }

    pub fn caller(&self) -> Caller {
        Caller {
            test: self.test.clone(),
            webview: self.webview.clone(),
        }
    }

    pub fn call(&self, command: &str, arguments: Value) -> Result<Value, Value> {
        self.caller().call(command, arguments)
    }
}
