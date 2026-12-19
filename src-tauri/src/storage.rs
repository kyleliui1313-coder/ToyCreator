use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Seek, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{ipc, Manager};

#[derive(Default)]
pub struct StorageLock(Mutex<()>);

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Preferences {
    export: Option<PathBuf>,
    temporary: Option<PathBuf>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Location {
    Export,
    Temporary,
}

impl Preferences {
    fn folder(&mut self, location: Location) -> &mut Option<PathBuf> {
        match location {
            Location::Export => &mut self.export,
            Location::Temporary => &mut self.temporary,
        }
    }

    fn view(self) -> Locations {
        Locations {
            export: self.export.map(display_path),
            default_temporary: display_path(std::env::temp_dir()),
            temporary: self.temporary.map(display_path),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Locations {
    export: Option<String>,
    temporary: Option<String>,
    default_temporary: String,
}

fn display_path(path: PathBuf) -> String {
    path.to_string_lossy().into_owned()
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join("storage-locations.json"))
}

fn read_preferences(path: &Path) -> Result<Preferences, String> {
    match fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|error| format!("无法读取存储位置设置：{error}"))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Preferences::default()),
        Err(error) => Err(format!("无法读取存储位置设置：{error}")),
    }
}

pub(crate) fn configured_temporary(app: &tauri::AppHandle) -> Result<Option<PathBuf>, String> {
    Ok(read_preferences(&settings_path(app)?)?.temporary)
}

fn change_location(
    app: &tauri::AppHandle,
    lock: &StorageLock,
    location: Location,
    folder: Option<PathBuf>,
) -> Result<Locations, String> {
    let _guard = lock.0.lock().map_err(|error| error.to_string())?;
    let path = settings_path(app)?;
    let mut preferences = read_preferences(&path)?;
    *preferences.folder(location) = folder;
    let parent = path.parent().ok_or("设置目录无效")?;
    let save = || -> Result<(), Box<dyn std::error::Error>> {
        fs::create_dir_all(parent)?;
        let mut staged = tempfile::NamedTempFile::new_in(parent)?;
        serde_json::to_writer_pretty(&mut staged, &preferences)?;
        staged.as_file().sync_all()?;
        staged.persist(&path)?;
        Ok(())
    };
    save().map_err(|error| format!("无法保存存储位置：{error}"))?;
    Ok(preferences.view())
}

#[tauri::command]
pub fn desktop_storage_locations(app: tauri::AppHandle) -> Result<Locations, String> {
    Ok(read_preferences(&settings_path(&app)?)?.view())
}

#[tauri::command]
pub async fn choose_desktop_storage(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    lock: tauri::State<'_, StorageLock>,
    location: Location,
) -> Result<Option<Locations>, String> {
    let mut preferences = read_preferences(&settings_path(&app)?)?;
    let initial = preferences.folder(location).clone();
    let folder = tauri::async_runtime::spawn_blocking(move || {
        let mut picker = rfd::FileDialog::new().set_parent(&window);
        if let Some(initial) = initial.filter(|path| path.is_dir()) {
            picker = picker.set_directory(initial);
        }
        let Some(folder) = picker.pick_folder() else {
            return Ok::<_, String>(None);
        };
        tempfile::tempfile_in(&folder).map_err(|error| format!("无法写入所选文件夹：{error}"))?;
        Ok(Some(folder))
    })
    .await
    .map_err(|error| error.to_string())??;
    folder
        .map(|folder| change_location(&app, &lock, location, Some(folder)))
        .transpose()
}

#[tauri::command]
pub fn reset_desktop_storage(
    app: tauri::AppHandle,
    lock: tauri::State<'_, StorageLock>,
    location: Location,
) -> Result<Locations, String> {
    change_location(&app, &lock, location, None)
}

fn export_extension(name: &str) -> Result<&str, String> {
    if name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
        || name.encode_utf16().count() > 220
    {
        return Err("导出文件名无效".into());
    }
    let path = Path::new(name);
    if path.file_stem().is_none() {
        return Err("导出文件名无效".into());
    }
    match path.extension().and_then(|value| value.to_str()) {
        Some(extension @ ("json" | "glb" | "png" | "stl" | "svg" | "tcx" | "csv" | "html" | "mp4" | "webm")) => Ok(extension),
        _ => Err("导出格式无效".into()),
    }
}

pub(crate) fn stage_file(
    destination: &Path,
    temporary: Option<&Path>,
    bytes: &[u8],
) -> io::Result<tempfile::NamedTempFile> {
    // The final staged file stays on the destination volume for an atomic publish.
    let mut staged = tempfile::NamedTempFile::new_in(destination)?;
    if let Some(folder) = temporary.filter(|folder| *folder != destination) {
        let mut scratch = tempfile::tempfile_in(folder).map_err(|error| {
            io::Error::new(
                error.kind(),
                format!("无法写入临时文件夹，请检查存储位置：{error}"),
            )
        })?;
        scratch.write_all(bytes)?;
        scratch.rewind()?;
        io::copy(&mut scratch, &mut staged)?;
    } else {
        staged.write_all(bytes)?;
    }
    staged.as_file().sync_all()?;
    Ok(staged)
}

fn write_export(
    target: &Path,
    temporary: &Path,
    bytes: &[u8],
    replace: bool,
) -> io::Result<PathBuf> {
    let parent = target
        .parent()
        .ok_or_else(|| io::Error::other("目标文件夹无效"))?;
    let mut staged = stage_file(parent, Some(temporary), bytes)?;
    if replace {
        staged.persist(target)?;
        return Ok(target.to_owned());
    }

    let stem = target
        .file_stem()
        .and_then(|value| value.to_str())
        .ok_or_else(|| io::Error::other("导出文件名无效"))?;
    let extension = target
        .extension()
        .and_then(|value| value.to_str())
        .ok_or_else(|| io::Error::other("导出格式无效"))?;
    for copy in 0..1000 {
        let candidate = if copy == 0 {
            target.to_owned()
        } else {
            parent.join(format!("{stem} ({copy}).{extension}"))
        };
        match staged.persist_noclobber(&candidate) {
            Ok(_) => return Ok(candidate),
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => staged = error.file,
            Err(error) => return Err(error.error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "同名导出文件过多",
    ))
}

#[tauri::command]
pub async fn export_desktop_file(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: ipc::Request<'_>,
) -> Result<Option<String>, String> {
    let encoded = request
        .headers()
        .get("x-toycreator-export-name")
        .and_then(|value| value.to_str().ok())
        .ok_or("缺少导出文件名")?;
    let name = percent_decode_str(encoded)
        .decode_utf8()
        .map_err(|_| "导出文件名无效")?
        .into_owned();
    let extension = export_extension(&name)?.to_owned();
    let ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("导出数据格式无效".into());
    };
    let bytes = bytes.clone();
    let preferences = read_preferences(&settings_path(&app)?)?;
    tauri::async_runtime::spawn_blocking(move || {
        let temporary = preferences.temporary.unwrap_or_else(std::env::temp_dir);
        if !temporary.is_dir() {
            return Err("临时文件夹已不存在，请在设置中更改或恢复默认".into());
        }
        let (target, replace) = if let Some(folder) = preferences.export {
            if !folder.is_dir() {
                return Err("默认导出文件夹已不存在，请在设置中更改或恢复默认".into());
            }
            (folder.join(&name), false)
        } else {
            let Some(mut target) = rfd::FileDialog::new()
                .set_parent(&window)
                .add_filter(extension.to_uppercase(), &[extension.as_str()])
                .set_file_name(&name)
                .save_file()
            else {
                return Ok(None);
            };
            if target.extension().is_none() {
                target.set_extension(&extension);
            }
            if !target
                .extension()
                .and_then(|value| value.to_str())
                .is_some_and(|value| value.eq_ignore_ascii_case(&extension))
            {
                return Err(format!("请选择 .{extension} 文件"));
            }
            (target, true)
        };
        let written = write_export(&target, &temporary, &bytes, replace)
            .map_err(|error| format!("无法导出文件：{error}"))?;
        Ok(Some(display_path(written)))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exports_keep_existing_files_and_remove_scratch_files() {
        let output = tempfile::tempdir().unwrap();
        let scratch = tempfile::tempdir().unwrap();
        let target = output.path().join("试装.png");
        fs::write(&target, b"original").unwrap();
        let written = write_export(&target, scratch.path(), b"new", false).unwrap();
        assert_eq!(written.file_name().unwrap(), "试装 (1).png");
        assert_eq!(fs::read(&written).unwrap(), b"new");
        assert_eq!(fs::read(&target).unwrap(), b"original");
        assert_eq!(fs::read_dir(scratch.path()).unwrap().count(), 0);
        assert!(write_export(&target, &scratch.path().join("missing"), b"invalid", false).is_err());
        assert_eq!(fs::read_dir(output.path()).unwrap().count(), 2);
    }

    #[test]
    fn only_supported_export_names_can_be_joined_to_selected_folder() {
        assert_eq!(export_extension("涂装方案.json").unwrap(), "json");
        assert_eq!(export_extension("教程.mp4").unwrap(), "mp4");
        assert_eq!(export_extension("教程.webm").unwrap(), "webm");
        for name in [
            "..\\test.json",
            "../test.glb",
            "C:abc.png",
            "test.exe",
            ".json",
        ] {
            assert!(export_extension(name).is_err(), "{name}");
        }
    }
}
