mod commands;
mod network_dns;
mod animego_webview_proxy;
mod animego_bridge;
mod animego_event_bridge;
mod animego_script_inspector;
mod diagnostics;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            use tauri::Manager;

            match app.path().app_log_dir() {
                Ok(log_dir) => {
                    if let Err(error) = std::fs::create_dir_all(&log_dir) {
                        eprintln!("[Mido diagnostics] Could not create native log directory: {error}");
                    } else if let Err(error) = diagnostics::initialize(log_dir.join("mido-diagnostics.jsonl")) {
                        eprintln!("[Mido diagnostics] Could not initialize native file logging: {error}");
                    } else {
                        log::info!(target: "mido::startup", "Native diagnostics initialized");
                    }
                }
                Err(error) => eprintln!("[Mido diagnostics] Native log directory is unavailable: {error}"),
            }

            // The main window is created manually so its proxy configuration is
            // identical to the later AnimeGO window. This keeps the existing
            // WebView2 data directory and cookie profile intact.
            let window_config = app.config().app.windows.first()
                .ok_or_else(|| std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "The main WebView configuration is missing.",
                ))?;

            let builder = tauri::WebviewWindowBuilder::from_config(app, window_config)?;
            #[cfg(target_os = "windows")]
            let builder = match animego_webview_proxy::initialize_before_webview() {
                Ok(proxy_url) => builder.proxy_url(proxy_url),
                Err(error) => {
                    log::error!(
                        target: "mido::animego::webview_proxy",
                        "Secure WebView proxy is unavailable; opening the app with system networking: {error}"
                    );
                    builder
                }
            };

            builder.build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "animego-auth" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::backup_save_json,
            commands::diagnostics_write_log,
            commands::diagnostics_read_logs,
            commands::diagnostics_clear_logs,
            network_dns::network_dns_set,
            commands::streaming_secret_get,
            commands::streaming_secret_set,
            commands::streaming_secret_remove,
            commands::streaming_http_request,
            commands::animego_auth_open,
            commands::animego_auth_complete,
            commands::animego_auth_status,
            commands::animego_auth_disconnect,
            commands::animego_account_list_fetch,
            commands::animego_account_write_inspect,
            commands::animego_account_rating_write,
            commands::animego_account_status_write,
            commands::animego_account_delete,
            commands::animego_account_progress_fetch,
            commands::animego_account_progress_write,
            commands::animego_network_inspect,
            commands::animego_ipc_ready,
            animego_bridge::animego_ipc_test,
            animego_event_bridge::animego_bridge_stage,
            animego_event_bridge::animego_bridge_complete,
            animego_event_bridge::animego_bridge_ping
        ])
        .run(tauri::generate_context!())
        .expect("error while running Mido Anime Sync");
}
