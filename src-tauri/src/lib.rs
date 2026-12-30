//! The window of Orochi Player: it hands what the screens ask to Titan Tree and the answers back.

use std::path::PathBuf;

use tauri::{Builder, Runtime, State};
use titan_tree::{SetupInput, SetupProblems, SetupState, TMDB, TitanTree, Title};

/// Names another settings folder, for trying the app without touching the real one.
const FOLDER_VARIABLE: &str = "OROCHI_PLAYER_CONFIG";

#[tauri::command]
fn setup_state(titan: State<'_, TitanTree>) -> SetupState {
    titan.setup_state()
}

#[tauri::command]
async fn save_setup(
    titan: State<'_, TitanTree>,
    input: SetupInput,
) -> Result<SetupState, SetupProblems> {
    titan.save_setup(input).await
}

#[tauri::command]
fn saved_search(titan: State<'_, TitanTree>, words: &str) -> Option<Vec<Title>> {
    titan.saved_search(words)
}

#[tauri::command]
async fn search(titan: State<'_, TitanTree>, words: String) -> Result<Vec<Title>, String> {
    titan.search(&words).await.map_err(|p| p.to_string())
}

/// The app on any runtime, so a test drives the same commands as the window.
pub fn app<R: Runtime>(builder: Builder<R>, titan: TitanTree) -> Builder<R> {
    builder
        .manage(titan)
        .invoke_handler(tauri::generate_handler![
            setup_state,
            save_setup,
            saved_search,
            search
        ])
}

pub fn run() {
    let context = tauri::generate_context!();
    let folder = std::env::var_os(FOLDER_VARIABLE)
        .map(PathBuf::from)
        .or_else(|| dirs::config_dir().map(|dir| dir.join(&context.config().identifier)))
        .expect("this computer has a home folder");
    app(Builder::default(), TitanTree::new(folder, TMDB))
        .run(context)
        .expect("Orochi Player could not open its window");
}
