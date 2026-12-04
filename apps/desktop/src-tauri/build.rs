fn main() {
    // Lists the window's commands so each one must be granted in a capability.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["bridge"])),
    )
    .expect("failed to read the Tauri configuration");
}
