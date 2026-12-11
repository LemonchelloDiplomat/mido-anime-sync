use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_FILE_BYTES: u64 = 5 * 1024 * 1024;
const MAX_READ_BYTES: u64 = 2 * 1024 * 1024;
const ROTATED_FILES: usize = 3;

static LOG_PATH: OnceLock<PathBuf> = OnceLock::new();
static FILE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static LOGGER: NativeFileLogger = NativeFileLogger;

struct NativeFileLogger;

impl log::Log for NativeFileLogger {
    fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
        metadata.level() <= log::Level::Trace
    }

    fn log(&self, record: &log::Record<'_>) {
        if !self.enabled(record.metadata()) { return; }
        let event = serde_json::json!({
            "timestamp": unix_timestamp(),
            "level": record.level().to_string(),
            "category": record.target(),
            "operation": "native-log",
            "message": format!("{}", record.args()),
        });
        if let Ok(line) = serde_json::to_string(&event) {
            let _ = append_json_line(&line);
        }
    }

    fn flush(&self) {}
}

pub fn initialize(path: PathBuf) -> io::Result<()> {
    if let Some(parent) = path.parent() { fs::create_dir_all(parent)?; }
    let _ = LOG_PATH.set(path);
    let _ = log::set_logger(&LOGGER);
    log::set_max_level(log::LevelFilter::Trace);
    Ok(())
}

pub fn append_event(event: &mut Value) -> Result<(), String> {
    redact_sensitive_fields(event);
    let line = serde_json::to_string(event)
        .map_err(|_| "Could not serialize diagnostic event.".to_string())?;
    if line.len() > 32 * 1024 {
        return Err("Diagnostic event exceeds the 32 KB limit.".into());
    }
    append_json_line(&line).map_err(|error| format!("Could not write diagnostic log: {error}"))
}

pub fn read_events() -> Result<String, String> {
    let path = LOG_PATH.get().ok_or_else(|| "Native diagnostic logger is not initialized.".to_string())?;
    let mut output = String::new();
    for index in (1..=ROTATED_FILES).rev() {
        let rotated = rotated_path(path, index);
        if rotated.exists() { output.push_str(&read_file_tail(&rotated)?); }
    }
    if path.exists() { output.push_str(&read_file_tail(path)?); }
    Ok(output)
}

fn read_file_tail(path: &PathBuf) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| format!("Could not read diagnostic log: {error}"))?;
    let length = file.metadata().map_err(|error| error.to_string())?.len();
    let offset = length.saturating_sub(MAX_READ_BYTES);
    use io::Seek;
    file.seek(io::SeekFrom::Start(offset)).map_err(|error| error.to_string())?;
    let mut content = String::new();
    file.take(MAX_READ_BYTES).read_to_string(&mut content).map_err(|error| error.to_string())?;
    if offset > 0 {
        if let Some(newline) = content.find('\\n') { content.drain(..=newline); }
    }
    Ok(content)
}

pub fn clear_events() -> Result<(), String> {
    let path = LOG_PATH.get().ok_or_else(|| "Native diagnostic logger is not initialized.".to_string())?;
    let _guard = FILE_LOCK.get_or_init(|| Mutex::new(())).lock()
        .map_err(|_| "Diagnostic log lock is unavailable.".to_string())?;
    File::create(path).map_err(|error| format!("Could not clear diagnostic log: {error}"))?;
    for index in 1..=ROTATED_FILES {
        let rotated = rotated_path(path, index);
        if rotated.exists() { fs::remove_file(rotated).map_err(|error| error.to_string())?; }
    }
    Ok(())
}

fn append_json_line(line: &str) -> io::Result<()> {
    let path = LOG_PATH.get().ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "logger not initialized"))?;
    let _guard = FILE_LOCK.get_or_init(|| Mutex::new(())).lock()
        .map_err(|_| io::Error::new(io::ErrorKind::Other, "diagnostic log lock is unavailable"))?;
    rotate_if_needed(path)?;
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(line.as_bytes())?;
    file.write_all(b"\n")?;
    file.flush()
}

fn rotate_if_needed(path: &PathBuf) -> io::Result<()> {
    if !path.exists() || fs::metadata(path)?.len() < MAX_FILE_BYTES { return Ok(()); }
    let oldest = rotated_path(path, ROTATED_FILES);
    if oldest.exists() { fs::remove_file(oldest)?; }
    for index in (1..ROTATED_FILES).rev() {
        let source = rotated_path(path, index);
        if source.exists() { fs::rename(source, rotated_path(path, index + 1))?; }
    }
    fs::rename(path, rotated_path(path, 1))
}

fn rotated_path(path: &PathBuf, index: usize) -> PathBuf {
    PathBuf::from(format!("{}.{}", path.display(), index))
}

fn redact_sensitive_fields(value: &mut Value) {
    match value {
        Value::Object(object) => {
            for (key, item) in object.iter_mut() {
                let normalized = key.to_ascii_lowercase();
                if ["authorization", "cookie", "token", "password", "secret", "credential", "csrf", "api_key"]
                    .iter().any(|needle| normalized.contains(needle)) {
                    *item = Value::String("[REDACTED]".into());
                } else {
                    redact_sensitive_fields(item);
                }
            }
        }
        Value::Array(items) => for item in items { redact_sensitive_fields(item); },
        _ => {}
    }
}

fn unix_timestamp() -> String {
    let millis = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    format!("unix-ms:{millis}")
}
