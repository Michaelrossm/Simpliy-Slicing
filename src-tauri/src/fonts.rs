//! Schriftdateien des Systems fuer den Text-Werkzeug-Dialog.
use super::*;

/// Alle Schriftdateien (.ttf/.otf) der Systemordner; Unterordner bis Tiefe 5 (unter Linux liegen Schriften in Unterordnern).
fn font_files() -> Vec<PathBuf> {
    fn walk(folder: &Path, depth: usize, out: &mut Vec<PathBuf>) {
        let Ok(entries) = fs::read_dir(folder) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                if depth > 0 { walk(&path, depth - 1, out); }
            } else if path.file_name().and_then(|n| n.to_str()).is_some_and(|n| { let l = n.to_lowercase(); l.ends_with(".ttf") || l.ends_with(".otf") }) {
                out.push(path);
            }
        }
    }
    let mut files = Vec::new();
    for folder in platform::font_folders() { walk(&folder, 5, &mut files); }
    files
}

#[tauri::command]
pub fn list_fonts() -> Vec<String> {
    let mut names: Vec<String> = font_files().iter().filter_map(|p| p.file_name()?.to_str().map(str::to_owned)).collect();
    names.sort_by_key(|name| name.to_lowercase());
    names.dedup();
    names
}

#[tauri::command]
pub fn read_font(name: String) -> Result<tauri::ipc::Response, String> {
    let lower = name.to_lowercase();
    if name.contains(['/', '\\', ':']) || name.contains("..") || !(lower.ends_with(".ttf") || lower.ends_with(".otf")) {
        return Err("Ungültige Schriftdatei".into());
    }
    let path = font_files().into_iter().find(|p| p.file_name().is_some_and(|n| n.to_string_lossy() == name)).ok_or("Schrift nicht gefunden")?;
    if fs::metadata(&path).map_err(|e| e.to_string())?.len() > 40 * 1024 * 1024 {
        return Err("Schriftdatei zu groß".into());
    }
    Ok(tauri::ipc::Response::new(fs::read(path).map_err(|e| e.to_string())?))
}
