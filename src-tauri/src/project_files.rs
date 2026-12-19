use crate::storage;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};

const MAX_PROJECT_BYTES: usize = 128 * 1024 * 1024;

#[derive(Default)]
pub struct ProjectFiles {
    tokens: AtomicU64,
    paths: Mutex<HashMap<u64, PathBuf>>,
    writes: Arc<Mutex<()>>,
}

impl ProjectFiles {
    fn register(&self, path: PathBuf) -> Result<u64, String> {
        let token = self.tokens.fetch_add(1, Ordering::Relaxed) + 1;
        self.paths.lock().map_err(io_error)?.insert(token, path);
        Ok(token)
    }

    fn get(&self, token: u64) -> Result<PathBuf, String> {
        self.paths
            .lock()
            .map_err(io_error)?
            .get(&token)
            .cloned()
            .ok_or_else(|| "本地文件关联已过期，请重新打开项目文件".into())
    }
}

#[derive(Serialize)]
pub struct OpenedProject {
    token: u64,
    name: String,
    fingerprint: String,
    text: String,
}

#[derive(Serialize)]
pub struct SaveTarget {
    token: u64,
    name: String,
    fingerprint: String,
}

fn io_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}
fn fingerprint(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn check_extension(path: &Path) -> Result<(), String> {
    if path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
    {
        Ok(())
    } else {
        Err("请选择 JSON 项目文件".into())
    }
}

fn contents(path: &Path, allow_missing: bool) -> Result<Vec<u8>, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if allow_missing && error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Vec::new())
        }
        Err(error) => return Err(io_error(error)),
    };
    let mut bytes = Vec::new();
    file.take((MAX_PROJECT_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    if bytes.len() > MAX_PROJECT_BYTES {
        return Err("项目文件超过 128 MB".into());
    }
    Ok(bytes)
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

#[tauri::command]
pub async fn open_desktop_project(
    window: tauri::WebviewWindow,
    files: tauri::State<'_, ProjectFiles>,
) -> Result<Option<OpenedProject>, String> {
    let selected = tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = rfd::FileDialog::new()
            .set_parent(&window)
            .add_filter("ToyCreator JSON", &["json"])
            .pick_file()
        else {
            return Ok::<_, String>(None);
        };
        check_extension(&path)?;
        let bytes = contents(&path, false)?;
        let hash = fingerprint(&bytes);
        let text = String::from_utf8(bytes).map_err(|_| "项目文件必须为 UTF-8 JSON")?;
        Ok(Some((
            path,
            hash,
            text.trim_start_matches('\u{feff}').to_owned(),
        )))
    })
    .await
    .map_err(io_error)??;
    let Some((path, fingerprint, text)) = selected else {
        return Ok(None);
    };
    let name = file_name(&path);
    let token = files.register(path)?;
    Ok(Some(OpenedProject {
        token,
        name,
        fingerprint,
        text,
    }))
}

#[tauri::command]
pub async fn select_desktop_save(
    window: tauri::WebviewWindow,
    files: tauri::State<'_, ProjectFiles>,
    suggested_name: String,
) -> Result<Option<SaveTarget>, String> {
    let selected = tauri::async_runtime::spawn_blocking(move || {
        let Some(mut path) = rfd::FileDialog::new()
            .set_parent(&window)
            .add_filter("ToyCreator JSON", &["json"])
            .set_file_name(suggested_name)
            .save_file()
        else {
            return Ok::<_, String>(None);
        };
        if path.extension().is_none() {
            path.set_extension("json");
        }
        check_extension(&path)?;
        let hash = fingerprint(&contents(&path, true)?);
        Ok(Some((path, hash)))
    })
    .await
    .map_err(io_error)??;
    let Some((path, fingerprint)) = selected else {
        return Ok(None);
    };
    let name = file_name(&path);
    let token = files.register(path)?;
    Ok(Some(SaveTarget {
        token,
        name,
        fingerprint,
    }))
}

#[tauri::command]
pub async fn write_desktop_project(
    app: tauri::AppHandle,
    files: tauri::State<'_, ProjectFiles>,
    token: u64,
    expected: String,
    text: String,
) -> Result<String, String> {
    let path = files.get(token)?;
    let writes = files.writes.clone();
    let temporary = storage::configured_temporary(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = writes.lock().map_err(io_error)?;
        write_project(&path, &expected, text.as_bytes(), temporary.as_deref())
    })
    .await
    .map_err(io_error)?
}

fn write_project(
    path: &Path,
    expected: &str,
    bytes: &[u8],
    temporary: Option<&Path>,
) -> Result<String, String> {
    if bytes.len() > MAX_PROJECT_BYTES {
        return Err("项目文件超过 128 MB".into());
    }
    let parent = path.parent().ok_or("目标文件夹无效")?;
    let temp = storage::stage_file(parent, temporary, bytes).map_err(io_error)?;
    if fingerprint(&contents(path, true)?) != expected {
        return Err("磁盘文件已被其他程序修改，请重新打开或另存".into());
    }
    temp.persist(path).map_err(io_error)?;
    Ok(fingerprint(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_revision_can_be_replaced_but_external_changes_are_preserved() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("project.json");
        let scratch = tempfile::tempdir().unwrap();
        let first = write_project(
            &path,
            &fingerprint(b""),
            br#"{"name":"one"}"#,
            Some(scratch.path()),
        )
        .unwrap();
        let next = write_project(&path, &first, br#"{"name":"two"}"#, None).unwrap();
        assert_ne!(first, next);
        assert!(write_project(&path, &first, b"stale", Some(scratch.path())).is_err());
        assert_eq!(contents(&path, false).unwrap(), br#"{"name":"two"}"#);
    }
}
