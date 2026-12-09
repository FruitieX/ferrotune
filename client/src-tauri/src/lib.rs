use std::sync::Mutex;

mod embedded_server;

// State to store the embedded server info
#[derive(Default)]
pub struct EmbeddedServerState {
    pub admin_password: Option<String>,
}

/// Get the embedded server admin password
#[tauri::command]
fn get_embedded_admin_password(
    state: tauri::State<'_, Mutex<EmbeddedServerState>>,
) -> Option<String> {
    state.lock().ok()?.admin_password.clone()
}

/// Check if the app is running with an embedded server
#[tauri::command]
fn is_embedded_server() -> bool {
    true
}

pub fn run() {
    let server_state = Mutex::new(EmbeddedServerState::default());

    let builder = tauri::Builder::default()
        .manage(server_state)
        .invoke_handler(tauri::generate_handler![
            get_embedded_admin_password,
            is_embedded_server,
        ]);

    // Register custom protocol for the embedded server
    let builder = embedded_server::register_protocol(builder);

    builder
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            let handle = app.handle().clone();
            embedded_server::initialize_server(handle)?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
