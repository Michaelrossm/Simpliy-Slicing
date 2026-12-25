//! Betriebssystem-Unterschiede an einer Stelle: Datenordner, Engine-Dateinamen, Engine-Suche und Download-Pakete.
//! Windows, Linux (und macOS) nutzen dieselbe Programmlogik; nur diese Datei kennt die Unterschiede.
use std::{
    env,
    path::{Path, PathBuf},
};

/// Ordner für Arbeitsbereich und Programmdaten (Windows: %APPDATA%, Linux: $XDG_DATA_HOME oder ~/.local/share, macOS: ~/Library/Application Support).
pub fn data_root() -> Option<PathBuf> {
    if cfg!(windows) {
        env::var_os("APPDATA").or_else(|| env::var_os("LOCALAPPDATA")).map(PathBuf::from)
    } else {
        unix_data_home()
    }
}

/// Ordner für große, wiederherstellbare Daten wie die installierten Engines (Windows: %LOCALAPPDATA%, sonst wie `data_root`).
pub fn local_root() -> Option<PathBuf> {
    if cfg!(windows) {
        env::var_os("LOCALAPPDATA").map(PathBuf::from)
    } else {
        unix_data_home()
    }
}

fn unix_data_home() -> Option<PathBuf> {
    let home = env::var_os("HOME").filter(|h| !h.is_empty()).map(PathBuf::from);
    if cfg!(target_os = "macos") {
        return home.map(|h| h.join("Library").join("Application Support"));
    }
    env::var_os("XDG_DATA_HOME").filter(|d| !d.is_empty()).map(PathBuf::from).or_else(|| home.map(|h| h.join(".local").join("share")))
}

/// Ordner für Arbeitsdateien, die auch die Engine lesen muss. Windows: Temp-Ordner. Linux/macOS: unterhalb von Simpliys Datenordner,
/// weil eine Flatpak-Engine /tmp nicht sieht (der Sandkasten bekommt nur Simpliys Datenordner freigegeben).
pub fn temp_dir() -> PathBuf {
    if cfg!(windows) {
        return env::temp_dir();
    }
    let dir = local_root().map(|r| r.join("SimpliySlicing").join("tmp")).unwrap_or_else(env::temp_dir);
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Dateinamen der Engine-Programmdatei in einem Installationsordner, in Suchreihenfolge.
fn exe_names() -> &'static [&'static str] {
    if cfg!(windows) {
        &["PrusaSlicer.exe"]
    } else if cfg!(target_os = "macos") {
        &["PrusaSlicer.app/Contents/MacOS/PrusaSlicer", "PrusaSlicer.app/Contents/MacOS/prusa-slicer"]
    } else {
        &["bin/prusa-slicer", "bin/PrusaSlicer", "prusa-slicer", "PrusaSlicer"]
    }
}

/// Programmdatei der Engine in einem Installationsordner (Windows: PrusaSlicer.exe; Linux: bin/prusa-slicer, prusa-slicer oder ein *.AppImage).
pub fn find_engine_exe(dir: &Path) -> Option<PathBuf> {
    for name in exe_names() {
        let path = dir.join(name);
        if path.is_file() {
            return Some(path);
        }
    }
    if !cfg!(windows) {
        let mut images: Vec<PathBuf> = std::fs::read_dir(dir)
            .ok()?
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| is_appimage(p) && p.is_file())
            .collect();
        images.sort();
        return images.into_iter().next();
    }
    None
}

pub fn is_appimage(path: &Path) -> bool {
    path.file_name().is_some_and(|n| n.to_string_lossy().to_ascii_lowercase().ends_with(".appimage"))
}

/// Download-Paket der Engine für dieses System aus den Dateien eines GitHub-Releases (`plain` = Version ohne Vorsatz, z. B. „3.0.0-alpha15“).
pub fn pick_engine_asset<'a>(assets: &'a [serde_json::Value], plain: &str) -> Option<&'a serde_json::Value> {
    let name_of = |a: &serde_json::Value| a["name"].as_str().unwrap_or("").to_owned();
    if cfg!(windows) {
        let wanted = format!("PrusaSlicer-{plain}.zip");
        return assets.iter().find(|a| name_of(a) == wanted);
    }
    if cfg!(target_os = "macos") {
        let wanted = format!("PrusaSlicer-{plain}.dmg");
        return assets.iter().find(|a| name_of(a) == wanted);
    }
    let arch = if cfg!(target_arch = "aarch64") { ["aarch64", "arm64"] } else { ["x64", "x86_64"] };
    assets.iter().find(|a| {
        let name = name_of(a).to_ascii_lowercase();
        name.contains("linux") && arch.iter().any(|x| name.contains(x)) && name.contains(&plain.to_ascii_lowercase()) && (name.ends_with(".appimage") || name.ends_with(".zip"))
    })
}

/// Hinweis, wenn für dieses System kein Engine-Paket veröffentlicht ist.
pub fn no_package_note() -> &'static str {
    if cfg!(windows) {
        "Für Windows ist keine 3.x-Version verfügbar."
    } else if cfg!(target_os = "macos") {
        "Für macOS ist keine 3.x-Version verfügbar."
    } else {
        "Prusa veröffentlicht für dieses System derzeit kein PrusaSlicer-3.x-Paket. Eine selbst gebaute oder anderweitig beschaffene 3.x-Engine \
         kann unter „Pfad“ eingetragen werden (Programmdatei prusa-slicer oder .AppImage), oder mit der Umgebungsvariable SIMPLIY_ENGINE angegeben werden. \
         Die in Linux-Distributionen übliche Version 2.x ist nicht verwendbar."
    }
}

/// Orte, an denen auf diesem System eine Engine liegen kann (nur bestehende Dateien werden von der Erkennung übernommen).
pub fn engine_candidates() -> Vec<PathBuf> {
    let mut list: Vec<PathBuf> = Vec::new();
    if let Some(path) = env::var_os("SIMPLIY_ENGINE").filter(|p| !p.is_empty()) {
        list.push(PathBuf::from(path));
    }
    if cfg!(windows) {
        for root in ["PROGRAMFILES", "PROGRAMFILES(X86)"] {
            if let Some(base) = env::var_os(root) {
                for rel in ["Prusa3D/PrusaSlicer/prusa-slicer-console.exe", "Prusa3D/PrusaSlicer/prusa-slicer.exe", "Prusa3D/PrusaSlicer/PrusaSlicer.exe"] {
                    list.push(PathBuf::from(&base).join(rel));
                }
            }
        }
    } else {
        if cfg!(target_os = "macos") {
            const PROGRAM: &str = "PrusaSlicer.app/Contents/MacOS/PrusaSlicer";
            list.push(PathBuf::from("/Applications").join(PROGRAM));
            if let Some(home) = env::var_os("HOME") {
                list.push(PathBuf::from(home).join("Applications").join(PROGRAM));
            }
        }
        for dir in env::var_os("PATH").iter().flat_map(env::split_paths) {
            for name in ["prusa-slicer", "PrusaSlicer"] {
                list.push(dir.join(name));
            }
        }
        for fixed in ["/usr/local/bin/prusa-slicer", "/usr/bin/prusa-slicer", "/opt/PrusaSlicer/bin/prusa-slicer", "/opt/prusa-slicer/bin/prusa-slicer"] {
            list.push(PathBuf::from(fixed));
        }
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            for dir in [home.join("Applications"), home.join(".local").join("bin"), home.join("bin")] {
                list.push(dir.join("prusa-slicer"));
                if let Ok(entries) = std::fs::read_dir(&dir) {
                    let mut images: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| is_appimage(p) && p.to_string_lossy().to_ascii_lowercase().contains("prusaslicer")).collect();
                    images.sort();
                    list.extend(images);
                }
            }
        }
    }
    list
}

/// Ordner mit Schriftdateien des Systems (Linux: auch Unterordner, siehe `fonts.rs`).
pub fn font_folders() -> Vec<PathBuf> {
    let mut folders = Vec::new();
    if cfg!(windows) {
        if let Some(root) = env::var_os("WINDIR") {
            folders.push(PathBuf::from(root).join("Fonts"));
        }
        if let Some(root) = env::var_os("LOCALAPPDATA") {
            folders.push(PathBuf::from(root).join("Microsoft").join("Windows").join("Fonts"));
        }
    } else if cfg!(target_os = "macos") {
        folders.extend(["/System/Library/Fonts", "/Library/Fonts"].map(PathBuf::from));
        if let Some(home) = env::var_os("HOME") {
            folders.push(PathBuf::from(home).join("Library").join("Fonts"));
        }
    } else {
        folders.extend(["/usr/share/fonts", "/usr/local/share/fonts"].map(PathBuf::from));
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            folders.push(home.join(".fonts"));
            folders.push(home.join(".local").join("share").join("fonts"));
        }
    }
    folders
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn data_folders_exist_for_this_system() {
        assert!(data_root().is_some() && local_root().is_some());
    }

    #[test]
    fn engine_package_is_chosen_per_system() {
        let assets = vec![
            json!({"name": "PrusaSlicer-3.0.0-alpha15.dmg"}),
            json!({"name": "PrusaSlicer-3.0.0-alpha15.zip"}),
            json!({"name": "PrusaSlicer-3.0.0-alpha15+linux-x64-GTK3-2026.AppImage"}),
        ];
        let picked = pick_engine_asset(&assets, "3.0.0-alpha15").and_then(|a| a["name"].as_str().map(str::to_owned));
        if cfg!(windows) {
            assert_eq!(picked.as_deref(), Some("PrusaSlicer-3.0.0-alpha15.zip"));
        } else if cfg!(target_os = "macos") {
            assert_eq!(picked.as_deref(), Some("PrusaSlicer-3.0.0-alpha15.dmg"));
        } else {
            assert!(picked.is_some_and(|n| n.ends_with(".AppImage")));
        }
        // Ein fremdes Paket allein wird nie genommen
        let foreign = usize::from(cfg!(target_os = "macos"));
        assert!(pick_engine_asset(&assets[foreign..foreign + 1], "3.0.0-alpha15").is_none());
    }

    #[test]
    fn engine_exe_is_found_in_install_folder() {
        let dir = std::env::temp_dir().join(crate::uid("simpliy-platform"));
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        assert!(find_engine_exe(&dir).is_none());
        let name = if cfg!(windows) { "PrusaSlicer.exe" } else if cfg!(target_os = "macos") { "PrusaSlicer.app/Contents/MacOS/PrusaSlicer" } else { "bin/prusa-slicer" };
        std::fs::create_dir_all(dir.join(name).parent().unwrap()).unwrap();
        std::fs::write(dir.join(name), b"x").unwrap();
        assert_eq!(find_engine_exe(&dir), Some(dir.join(name)));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
