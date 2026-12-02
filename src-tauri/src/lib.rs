mod commands;
mod network_dns;
mod animego_bridge;
mod animego_event_bridge;
mod animego_script_inspector;

#[cfg(all(windows, not(debug_assertions)))]
use base64::{engine::general_purpose::STANDARD, Engine as _};
#[cfg(all(windows, not(debug_assertions)))]
use std::{
    fs::OpenOptions,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};
#[cfg(all(windows, not(debug_assertions)))]
use tauri::Manager;
use serde::Serialize;
use std::sync::Mutex;
#[cfg(all(windows, not(debug_assertions)))]
use uuid::Uuid;

#[cfg(all(windows, not(debug_assertions)))]
const API_KEYRING_SERVICE: &str = "com.mido-anime-sync.streaming";
#[cfg(all(windows, not(debug_assertions)))]
const API_KEYRING_ACCOUNT: &str = "mido-anime-sync:local-api-encryption-key:v1";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalApiConfig {
    base_url: String,
    token: String,
}

#[tauri::command]
fn local_api_config_get(state: tauri::State<'_, Mutex<Option<LocalApiConfig>>>) -> Result<LocalApiConfig, String> {
    state.lock()
        .map_err(|_| "Local API state is unavailable.".to_string())?
        .clone()
        .ok_or_else(|| "Локальный API-сервер не запущен.".to_string())
}

#[tauri::command]
fn local_api_oauth_open(provider: String, state: tauri::State<'_, Mutex<Option<LocalApiConfig>>>) -> Result<(), String> {
    let path = match provider.as_str() {
        "mal" => "/api/auth/mal/start",
        "anilist" => "/api/auth/anilist/start",
        "shikimori" => "/api/auth/shikimori/start",
        _ => return Err("Unsupported OAuth provider.".to_string()),
    };
    let config = state.lock()
        .map_err(|_| "Local API state is unavailable.".to_string())?
        .clone()
        .ok_or_else(|| "Локальный API-сервер не запущен.".to_string())?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!("{}{}", config.base_url, path))
            .spawn()
            .map_err(|_| "Не удалось открыть страницу авторизации в браузере.".to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (config, path);
        Err("OAuth через локальный Node.js API доступен только в Windows-версии.".to_string())
    }
}

#[cfg(all(windows, not(debug_assertions)))]
struct LocalApiProcess(Mutex<Child>);

#[cfg(all(windows, not(debug_assertions)))]
impl Drop for LocalApiProcess {
    fn drop(&mut self) {
        if let Ok(child) = self.0.get_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[cfg(all(windows, not(debug_assertions)))]
fn get_or_create_api_encryption_key() -> Result<String, String> {
    let entry = keyring::Entry::new(API_KEYRING_SERVICE, API_KEYRING_ACCOUNT)
        .map_err(|_| "Windows Credential Manager is unavailable.".to_string())?;
    match entry.get_password() {
        Ok(encoded) => {
            let decoded = STANDARD.decode(&encoded)
                .map_err(|_| "The saved local API encryption key is invalid.".to_string())?;
            if decoded.len() != 32 {
                return Err("The saved local API encryption key has an invalid length.".to_string());
            }
            Ok(encoded)
        }
        Err(keyring::Error::NoEntry) => {
            let first = Uuid::new_v4();
            let second = Uuid::new_v4();
            let mut key = [0u8; 32];
            key[..16].copy_from_slice(first.as_bytes());
            key[16..].copy_from_slice(second.as_bytes());
            let encoded = STANDARD.encode(key);
            entry.set_password(&encoded)
                .map_err(|_| "Could not save the local API encryption key in Windows Credential Manager.".to_string())?;
            Ok(encoded)
        }
        Err(_) => Err("Could not read the local API encryption key from Windows Credential Manager.".to_string()),
    }
}

#[cfg(all(windows, not(debug_assertions)))]
fn wait_for_local_api(child: &mut Child, token: &str) -> Result<(), String> {
    let address = SocketAddr::from(([127, 0, 0, 1], 3001));
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait().map_err(|_| "Could not inspect the local API process.".to_string())? {
            return Err(format!("Local API exited during startup ({status}). See api.log in the application data folder."));
        }
        if let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(250)) {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
            let request = format!(
                "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:3001\r\nX-Mido-Local-Api-Token: {}\r\nConnection: close\r\n\r\n",
                token
            );
            if stream.write_all(request.as_bytes()).is_ok() {
                let mut response = String::new();
                if stream.read_to_string(&mut response).is_ok()
                    && response.starts_with("HTTP/1.1 200")
                    && response.contains("\\"ok\\":true")
                    && response.contains("\\"mode\\":\\"local\\"")
                {
                    return Ok(());
                }
            }
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Err("Local API did not pass its authenticated health check within 15 seconds. See api.log.".to_string())
}

#[cfg(all(windows, not(debug_assertions)))]
fn start_local_api(app: &tauri::App) -> Result<(), String> {
    let resource_dir = app.path().resource_dir().map_err(|_| "Could not locate packaged API resources.".to_string())?;
    let node = resource_dir.join("node.exe");
    let server_dir = resource_dir.join("server");
    let entrypoint = server_dir.join("index.mjs");
    let public_dir = resource_dir.join("public");
    let data_dir = app.path().app_local_data_dir()
        .map_err(|_| "Could not locate the per-user application data folder.".to_string())?;

    if !node.is_file() || !entrypoint.is_file() || !public_dir.join("anilist-oauth-callback.html").is_file() {
        return Err("Packaged Node.js runtime or API resources are missing. Rebuild the Windows package.".to_string());
    }
    std::fs::create_dir_all(&data_dir)
        .map_err(|_| "Could not create the application data folder.".to_string())?;
    let config_dir = data_dir.join("config");
    std::fs::create_dir_all(&config_dir)
        .map_err(|_| "Could not create the local API configuration folder.".to_string())?;

    let encryption_key = get_or_create_api_encryption_key()?;
    let api_token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let api_log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(data_dir.join("api.log"))
        .map_err(|_| "Could not open the local API log file.".to_string())?;
    let api_error_log = api_log.try_clone()
        .map_err(|_| "Could not prepare the local API error log.".to_string())?;

    let mut child = Command::new(node)
        .arg(entrypoint)
        .current_dir(&server_dir)
        .env("MIDO_DATA_DIR", &data_dir)
        .env("MIDO_PUBLIC_DIR", &public_dir)
        .env("MIDO_CONFIG_DIR", &config_dir)
        .env("MIDO_REQUIRE_SECURE_TOKEN_KEY", "1")
        .env("MIDO_TOKEN_ENCRYPTION_KEY", encryption_key)
        .env("MIDO_LOCAL_API_TOKEN", &api_token)
        .env("HOST", "127.0.0.1")
        .env("PORT", "3001")
        .stdin(Stdio::null())
        .stdout(Stdio::from(api_log))
        .stderr(Stdio::from(api_error_log))
        .spawn()
        .map_err(|_| "Could not start the bundled Node.js API process.".to_string())?;

    if let Err(error) = wait_for_local_api(&mut child, &api_token) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }

    app.manage(LocalApiProcess(Mutex::new(child)));
    if let Ok(mut state) = app.state::<Mutex<Option<LocalApiConfig>>>().lock() {
        *state = Some(LocalApiConfig { base_url: "http://127.0.0.1:3001".to_string(), token: api_token });
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            app.manage(Mutex::new(None::<LocalApiConfig>));
            #[cfg(all(windows, not(debug_assertions)))]
            if let Err(error) = start_local_api(app) {
                if let Ok(data_dir) = app.path().app_local_data_dir() {
                    let _ = std::fs::create_dir_all(&data_dir);
                    if let Ok(mut log) = OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(data_dir.join("startup.log"))
                    {
                        let _ = writeln!(log, "Local API startup failed: {error}");
                    }
                }
                eprintln!("Local API startup failed: {error}");
            }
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
            local_api_config_get,
            local_api_oauth_open,
            network_dns::network_dns_set,
            network_dns::network_proxy_set,
            network_dns::network_logs_get,
            network_dns::network_logs_clear,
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
