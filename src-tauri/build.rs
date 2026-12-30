fn main() {
    // Tauri refuses to build without the folder of built screens, which a fresh checkout does not have yet.
    std::fs::create_dir_all("../ui/dist").expect("the ui folder can be written");
    tauri_build::build();
}
