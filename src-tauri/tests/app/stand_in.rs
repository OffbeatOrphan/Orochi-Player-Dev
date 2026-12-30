//! What stands in for the world in a test: a small web server, and the app with a settings folder of its own.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};
use tauri::test::{
    INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
};
use tauri::webview::InvokeRequest;
use tauri::{App, WebviewWindow, WebviewWindowBuilder};
use titan_tree::TitanTree;

/// What a working install link and key are in every test. Both hold "secret", so a leak is easy to look for.
pub const LINK_PATH: &str = "/stremio/secret-link/manifest.json";
pub const KEY: &str = "secretkey";

const KAIJU: &str = r#"{"id":"com.codenamekaiju.addon","name":"Codename: Kaiju"}"#;

type Answers = Arc<Mutex<HashMap<String, (u16, String)>>>;

/// A stand-in at which the link and the key work.
pub fn working() -> StandIn {
    let server = StandIn::start();
    server.answer(LINK_PATH, 200, KAIJU);
    server.answer("/3/configuration?api_key=secretkey", 200, "{}");
    server
}

pub struct StandIn {
    address: SocketAddr,
    answers: Answers,
    asked: Arc<Mutex<Vec<(String, String)>>>,
    pause: Arc<Mutex<Duration>>,
}

impl StandIn {
    pub fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let answers = Answers::default();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let pause = Arc::new(Mutex::new(Duration::ZERO));
        let (known, seen, wait) = (answers.clone(), asked.clone(), pause.clone());
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut lines = BufReader::new(&stream).lines().map_while(Result::ok);
                let first = lines.next().unwrap_or_default();
                let path = first.split(' ').nth(1).unwrap_or_default().to_owned();
                let headers: Vec<_> = lines.take_while(|line| !line.is_empty()).collect();
                seen.lock()
                    .unwrap()
                    .push((path.clone(), headers.join("\n")));
                let (status, body) = known
                    .lock()
                    .unwrap()
                    .get(&path)
                    .cloned()
                    .unwrap_or((404, String::new()));
                let time = *wait.lock().unwrap();
                thread::sleep(time);
                let _ = write!(
                    &stream,
                    "HTTP/1.1 {status} x\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        Self {
            address,
            answers,
            asked,
            pause,
        }
    }

    pub fn answer(&self, path: &str, status: u16, body: &str) {
        let answer = (status, body.to_owned());
        self.answers.lock().unwrap().insert(path.to_owned(), answer);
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

    pub fn url(&self, path: &str) -> String {
        format!("http://{}{path}", self.address)
    }

    pub fn host(&self) -> String {
        self.address.to_string()
    }
}

pub struct Window {
    home: Arc<tempfile::TempDir>,
    webview: WebviewWindow<MockRuntime>,
    _app: App<MockRuntime>,
}

impl Window {
    pub fn open(server: &StandIn) -> Self {
        Self::open_in(Arc::new(tempfile::tempdir().unwrap()), server)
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

    /// The app started again with the same settings folder.
    pub fn reopen(&self, server: &StandIn) -> Self {
        Self::open_in(self.home.clone(), server)
    }

    fn open_in(home: Arc<tempfile::TempDir>, server: &StandIn) -> Self {
        let titan = TitanTree::new(home.path().join("settings"), server.url("/3"));
        let app = orochi_player::app(mock_builder(), titan)
            .build(mock_context(noop_assets()))
            .unwrap();
        let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        Self {
            home,
            webview,
            _app: app,
        }
    }

    pub fn folder(&self) -> PathBuf {
        self.home.path().join("settings")
    }

    pub fn call(&self, command: &str, arguments: Value) -> Result<Value, Value> {
        call(&self.webview, command, arguments)
    }

    /// The same call twice at the same time.
    pub fn call_twice(&self, command: &str, arguments: Value) -> [Result<Value, Value>; 2] {
        let webview = &self.webview;
        thread::scope(|scope| {
            [arguments.clone(), arguments]
                .map(|arguments| scope.spawn(|| call(webview, command, arguments)))
                .map(|one| one.join().unwrap())
        })
    }
}

fn call(
    webview: &WebviewWindow<MockRuntime>,
    command: &str,
    arguments: Value,
) -> Result<Value, Value> {
    let request = InvokeRequest {
        cmd: command.into(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: "tauri://localhost".parse().unwrap(),
        body: arguments.into(),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.to_string(),
    };
    get_ipc_response(webview, request).map(|body| body.deserialize().unwrap())
}
