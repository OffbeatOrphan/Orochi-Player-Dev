//! What stands in for the world in a test: a small web server, and the app with a settings folder of its own.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener};
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::Value;
use tauri::test::{
    INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
};
use tauri::webview::InvokeRequest;
use tauri::{App, WebviewWindow, WebviewWindowBuilder};
use titan_tree::TitanTree;

#[derive(Clone)]
struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

type Answers = Arc<Mutex<HashMap<String, Reply>>>;
type Holds = Arc<Mutex<HashMap<String, (Sender<()>, Receiver<()>)>>>;

pub struct Hold {
    arrived: Receiver<()>,
    release: Sender<()>,
}

impl Hold {
    pub fn wait_arrived(&self) {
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
}

impl StandIn {
    pub fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let answers = Answers::default();
        let holds = Holds::default();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let (known, held, seen) = (answers.clone(), holds.clone(), asked.clone());
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (known, held, seen) = (known.clone(), held.clone(), seen.clone());
                thread::spawn(move || {
                    let mut lines = BufReader::new(&stream).lines().map_while(Result::ok);
                    let first = lines.next().unwrap_or_default();
                    let path = first.split(' ').nth(1).unwrap_or_default().to_owned();
                    let headers: Vec<_> = lines.take_while(|line| !line.is_empty()).collect();
                    seen.lock()
                        .unwrap()
                        .push((path.clone(), headers.join("\n")));
                    let gate = held.lock().unwrap().remove(&path);
                    if let Some((arrived, release)) = gate {
                        let _ = arrived.send(());
                        let _ = release.recv();
                    }
                    let reply = known.lock().unwrap().get(&path).cloned().unwrap_or(Reply {
                        status: 404,
                        headers: Vec::new(),
                        body: String::new(),
                    });
                    let extra: String = reply
                        .headers
                        .iter()
                        .map(|(k, v)| format!("{k}: {v}\r\n"))
                        .collect();
                    let _ = write!(
                        &stream,
                        "HTTP/1.1 {} x\r\n{extra}content-length: {}\r\nconnection: close\r\n\r\n{}",
                        reply.status,
                        reply.body.len(),
                        reply.body
                    );
                });
            }
        });
        Self {
            address,
            answers,
            holds,
            asked,
        }
    }

    pub fn answer(&self, path: &str, status: u16, body: &str) {
        let reply = Reply {
            status,
            headers: Vec::new(),
            body: body.to_owned(),
        };
        self.answers.lock().unwrap().insert(path.to_owned(), reply);
    }

    pub fn redirect(&self, path: &str, status: u16, location: &str) {
        let reply = Reply {
            status,
            headers: vec![("location".to_owned(), location.to_owned())],
            body: String::new(),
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
            arrived: arrived_rx,
            release: release_tx,
        }
    }

    pub fn asked(&self, path: &str, header: &str) -> bool {
        let asked = self.asked.lock().unwrap();
        asked.iter().any(|(p, h)| p == path && h.contains(header))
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
    webview: WebviewWindow<MockRuntime>,
}

impl Caller {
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
        get_ipc_response(&self.webview, request).map(|body| body.deserialize().unwrap())
    }
}

pub struct Window {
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

    pub fn open_folder(folder: PathBuf, server: &StandIn) -> Self {
        Self::open_in(None, folder, server)
    }

    /// The app started again with the same settings folder.
    pub fn reopen(&self, server: &StandIn) -> Self {
        Self::open_in(self.home.clone(), self.folder.clone(), server)
    }

    fn open_in(home: Option<Arc<tempfile::TempDir>>, folder: PathBuf, server: &StandIn) -> Self {
        let titan = TitanTree::new(folder.clone(), server.url("/3"));
        let app = orochi_player::app(mock_builder(), titan)
            .build(mock_context(noop_assets()))
            .unwrap();
        let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        Self {
            home,
            folder,
            webview,
            _app: app,
        }
    }

    pub fn folder(&self) -> PathBuf {
        self.folder.clone()
    }

    pub fn caller(&self) -> Caller {
        Caller {
            webview: self.webview.clone(),
        }
    }

    pub fn call(&self, command: &str, arguments: Value) -> Result<Value, Value> {
        self.caller().call(command, arguments)
    }
}
