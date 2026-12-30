//! The window of Orochi Player: it hands what the screens ask to Titan Tree and the answers back.

use std::path::PathBuf;

use tauri::{Builder, Manager, RunEvent, Runtime, State};
use titan_tree::{
    Choice, Episode, Kind, Outside, Place, SetupInput, SetupProblems, SetupState, Source,
    TitanTree, Title, TitlePage,
};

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

#[tauri::command]
fn saved_title_page(titan: State<'_, TitanTree>, kind: Kind, id: u64) -> Option<TitlePage> {
    titan.saved_title_page(kind, id)
}

#[tauri::command]
async fn title_page(titan: State<'_, TitanTree>, kind: Kind, id: u64) -> Result<TitlePage, String> {
    titan.title_page(kind, id).await.map_err(|p| p.to_string())
}

#[tauri::command]
fn saved_season(titan: State<'_, TitanTree>, id: u64, season: u32) -> Option<Vec<Episode>> {
    titan.saved_season(id, season)
}

#[tauri::command]
async fn season(titan: State<'_, TitanTree>, id: u64, season: u32) -> Result<Vec<Episode>, String> {
    titan.season(id, season).await.map_err(|p| p.to_string())
}

#[tauri::command]
fn place(titan: State<'_, TitanTree>, choice: Choice) -> Option<Place> {
    titan.place(&choice)
}

#[tauri::command]
async fn prepare(titan: State<'_, TitanTree>, choice: Choice) -> Result<(), String> {
    titan.prepare(&choice).await.map_err(|p| p.to_string())
}

#[tauri::command]
async fn sources(titan: State<'_, TitanTree>, choice: Choice) -> Result<Vec<Source>, String> {
    titan.sources(&choice).await.map_err(|p| p.to_string())
}

/// Answers when `mpv` has closed.
#[tauri::command]
async fn play(
    titan: State<'_, TitanTree>,
    choice: Choice,
    source: Option<usize>,
) -> Result<(), String> {
    titan.play(&choice, source).await.map_err(|p| p.to_string())
}

/// The app on any runtime, so a test drives the same commands as the window.
pub fn app<R: Runtime>(builder: Builder<R>, titan: TitanTree) -> Builder<R> {
    builder
        .manage(titan)
        .invoke_handler(tauri::generate_handler![
            setup_state,
            save_setup,
            saved_search,
            search,
            saved_title_page,
            title_page,
            saved_season,
            season,
            place,
            prepare,
            sources,
            play,
        ])
}

pub fn run() {
    let context = tauri::generate_context!();
    let folder = std::env::var_os(FOLDER_VARIABLE)
        .map(PathBuf::from)
        .or_else(|| dirs::config_dir().map(|dir| dir.join(&context.config().identifier)))
        .expect("this computer has a home folder");
    app(
        Builder::default(),
        TitanTree::new(folder, Outside::default()),
    )
    .build(context)
    .expect("Orochi Player could not open its window")
    .run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<TitanTree>().close();
        }
    });
}
