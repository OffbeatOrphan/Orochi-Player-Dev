//! Ends the run when a test is stuck, and says which test and what it waits for.
//! A stuck thread cannot be stopped from outside, so the whole run ends with it.

use std::io::Write;
use std::sync::Mutex;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::time::Duration;
use std::{env, fs, io, process, thread};

/// The slowest test takes 8 seconds on a fast computer. GitHub's are slower.
const LIMIT: Duration = Duration::from_secs(45);

/// Set only by the test of this limit, which gets stuck on purpose. Long enough for `mpv` to have opened.
pub const STUCK: &str = "OROCHI_TEST_STUCK";
const SHORT_LIMIT: Duration = Duration::from_secs(5);

/// Set for the test that closes standard error. What goes wrong is written to this file instead.
pub const LOG: &str = "OROCHI_TEST_CLOSED_STDIO_LOG";

/// What every test waits for now: the name of the test, and the thing.
static WAITS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

thread_local! {
    static TEST: Test = Test::start();
}

/// Goes with the thread of its test, and its limit goes with it.
struct Test {
    name: String,
    _running: Sender<()>,
}

impl Test {
    fn start() -> Self {
        let name = thread::current().name().unwrap_or("a test").to_owned();
        let limit = env::var_os(STUCK).map_or(LIMIT, |_| SHORT_LIMIT);
        let (running, ended) = mpsc::channel();
        let test = name.clone();
        thread::spawn(move || {
            if ended.recv_timeout(limit) == Err(RecvTimeoutError::Timeout) {
                end_the_run(&test, limit);
            }
        });
        Self {
            name,
            _running: running,
        }
    }
}

fn end_the_run(test: &str, limit: Duration) {
    let waits = WAITS.lock().unwrap();
    let mut words = format!("\nSTUCK: {test} did not end within {limit:?}, so the run stops.\n");
    if !waits.iter().any(|(waiting, _)| waiting == test) {
        words += "It waits for no command: look at its own loops and joins.\n";
    }
    for (waiting, what) in waits.iter() {
        words += &format!("{waiting} waits for {what}\n");
    }
    // Not `eprintln!`: what a test prints is kept until it ends, and this one never does.
    let _ = io::stderr().write_all(words.as_bytes());
    if let Some(log) = env::var_os(LOG) {
        let _ = fs::write(log, words);
    }
    process::exit(1);
}

/// The name of the test on this thread. Its limit starts the first time this is asked.
pub fn test() -> String {
    TEST.with(|test| test.name.clone())
}

/// Something a test waits for, until this is dropped.
pub struct Waiting((String, String));

impl Waiting {
    pub fn new(test: &str, what: String) -> Self {
        let wait = (test.to_owned(), what);
        WAITS.lock().unwrap().push(wait.clone());
        Self(wait)
    }
}

impl Drop for Waiting {
    fn drop(&mut self) {
        let mut waits = WAITS.lock().unwrap();
        if let Some(at) = waits.iter().position(|wait| *wait == self.0) {
            waits.remove(at);
        }
    }
}
