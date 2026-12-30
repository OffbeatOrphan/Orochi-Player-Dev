//! The window of Orochi Player: it hands what the screens ask to Titan Tree and the answers back.

use std::ffi::OsString;
use std::path::PathBuf;

use tauri::{Builder, Manager, RunEvent, Runtime, State, Url, WebviewWindowBuilder};
use titan_tree::{
    Choice, Episode, EpisodeNumber, Kind, Outside, Place, PlayProblem, SetupInput, SetupProblems,
    SetupState, Source, TitanTree, Title, TitlePage,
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
async fn warm_up(titan: State<'_, TitanTree>) -> Result<(), ()> {
    titan.warm_up().await;
    Ok(())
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
async fn saved_left_off(titan: State<'_, TitanTree>, id: u64) -> Result<Option<EpisodeNumber>, ()> {
    Ok(titan.saved_left_off(id).await)
}

#[tauri::command]
async fn left_off(titan: State<'_, TitanTree>, id: u64) -> Result<Option<EpisodeNumber>, ()> {
    Ok(titan.left_off(id).await)
}

#[tauri::command]
async fn prepare(titan: State<'_, TitanTree>, choice: Choice) -> Result<(), String> {
    titan.prepare(&choice).await.map_err(|p| p.to_string())
}

#[tauri::command]
async fn sources(titan: State<'_, TitanTree>, choice: Choice) -> Result<Vec<Source>, String> {
    titan.sources(&choice).await.map_err(|p| p.to_string())
}

/// Answers what played last when `mpv` has closed.
#[tauri::command]
async fn play(
    titan: State<'_, TitanTree>,
    choice: Choice,
    source: Option<usize>,
) -> Result<Choice, PlayProblem> {
    titan.play(&choice, source).await
}

/// Chooses the settings folder from `OROCHI_PLAYER_CONFIG` when non-empty, or the user's config directory.
pub fn settings_folder(
    override_folder: Option<OsString>,
    default_config: Option<PathBuf>,
    identifier: &str,
) -> PathBuf {
    override_folder
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| default_config.map(|dir| dir.join(identifier)))
        .expect("this computer has a home folder")
}

/// Keeps the main window on the app's own pages and blocks navigation to external addresses.
pub fn allows_navigation(url: &Url) -> bool {
    if matches!(
        (url.scheme(), url.host_str(), url.port()),
        ("tauri", Some("localhost"), None) | ("http", Some("tauri.localhost"), None)
    ) {
        return true;
    }
    #[cfg(debug_assertions)]
    if url.scheme() == "http" && url.host_str() == Some("localhost") && url.port() == Some(5173) {
        return true;
    }
    false
}

/// Builds the main window from config with the navigation guard attached.
pub fn open_main_window<R: Runtime>(app: &tauri::App<R>) -> tauri::Result<()> {
    if let Some(config) = app.config().app.windows.first() {
        WebviewWindowBuilder::from_config(app, config)?
            .on_navigation(allows_navigation)
            .build()?;
    }
    Ok(())
}

/// The app on any runtime, so a test drives the same commands as the window.
pub fn app<R: Runtime>(builder: Builder<R>, titan: TitanTree) -> Builder<R> {
    builder
        .manage(titan)
        .invoke_handler(tauri::generate_handler![
            setup_state,
            save_setup,
            warm_up,
            saved_search,
            search,
            saved_title_page,
            title_page,
            saved_season,
            season,
            place,
            saved_left_off,
            left_off,
            prepare,
            sources,
            play,
        ])
        .setup(|app| Ok(open_main_window(app)?))
}

pub fn run() {
    let context = tauri::generate_context!();
    let folder = settings_folder(
        std::env::var_os(FOLDER_VARIABLE),
        dirs::config_dir(),
        &context.config().identifier,
    );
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
