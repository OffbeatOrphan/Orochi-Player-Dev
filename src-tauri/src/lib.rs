//! The window of Orochi Player: it hands what the screens ask to Titan Tree and the answers back.

use std::ffi::OsString;
use std::path::PathBuf;

use tauri::{Builder, Runtime, State, Url, WebviewWindowBuilder};
use titan_tree::{SetupInput, SetupProblems, SetupState, TMDB, TitanTree};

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
        .invoke_handler(tauri::generate_handler![setup_state, save_setup])
        .setup(|app| Ok(open_main_window(app)?))
}

pub fn run() {
    let context = tauri::generate_context!();
    let folder = settings_folder(
        std::env::var_os(FOLDER_VARIABLE),
        dirs::config_dir(),
        &context.config().identifier,
    );
    app(Builder::default(), TitanTree::new(folder, TMDB))
        .run(context)
        .expect("Orochi Player could not open its window");
}
