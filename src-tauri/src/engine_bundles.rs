//! Profilpakete der Engine im eigenen Datenordner vervollständigen.
//!
//! Die Engine kopiert ihre mitgelieferten Pakete beim ersten Start selbst. Wird sie dabei beendet (oder laufen beim ersten Start
//! mehrere Engine-Prozesse gleichzeitig), bleibt ein halbes Paket liegen. Sie repariert es nie, und danach stürzt jedes Slicen ab.
//! Deshalb ergänzt Simpliy fehlende oder abgeschnittene Dateien vor jedem Engine-Aufruf.

use std::{fs, path::Path, sync::Mutex};

static LOCK: Mutex<()> = Mutex::new(());

/// Fehlende Dateien aus `<Engine>/resources/presets` nach `<Datenordner>/presets/local` kopieren. Liefert die Anzahl.
/// Ein Paket mit anderem Versionsverzeichnis (.idx) bleibt unangetastet. Fehler werden übergangen: Die Engine meldet sich selbst.
pub fn complete(exe: &Path, data: &Path) -> usize {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(folder) = exe.parent() else { return 0 };
    let shipped = [folder.join("resources"), folder.join("..").join("resources")].into_iter().map(|p| p.join("presets")).find(|p| p.is_dir());
    let Some(shipped) = shipped else { return 0 };
    let Ok(vendors) = fs::read_dir(shipped) else { return 0 };
    let mut copied = 0;
    for vendor in vendors.flatten().filter(|v| v.path().is_dir()) {
        let target = data.join("presets").join("local").join(vendor.file_name());
        if same_version(&vendor.path(), &target) {
            copied += copy_missing(&vendor.path(), &target);
        }
    }
    copied
}

/// Nur Pakete mit Versionsverzeichnis; im Ziel muss es fehlen oder gleich sein.
fn same_version(source: &Path, target: &Path) -> bool {
    let Ok(entries) = fs::read_dir(source) else { return false };
    let indexes: Vec<_> = entries.flatten().filter(|e| e.path().extension().is_some_and(|x| x == "idx")).collect();
    !indexes.is_empty()
        && indexes.iter().all(|index| match fs::read(target.join(index.file_name())) {
            Ok(present) => fs::read(index.path()).is_ok_and(|shipped| shipped == present),
            Err(_) => true,
        })
}

fn copy_missing(source: &Path, target: &Path) -> usize {
    let Ok(entries) = fs::read_dir(source) else { return 0 };
    let mut copied = 0;
    for entry in entries.flatten() {
        let (from, to) = (entry.path(), target.join(entry.file_name()));
        if from.is_dir() {
            copied += copy_missing(&from, &to);
            continue;
        }
        let Ok(size) = entry.metadata().map(|m| m.len()) else { continue };
        if fs::metadata(&to).is_ok_and(|m| m.len() == size) {
            continue;
        }
        // Erst daneben schreiben, dann umbenennen: nie eine halbe Datei hinterlassen.
        let part = target.join(format!("{}.simpliy-teil", entry.file_name().to_string_lossy()));
        if fs::create_dir_all(target).is_ok() && fs::copy(&from, &part).is_ok() && fs::rename(&part, &to).is_ok() {
            copied += 1;
        } else {
            let _ = fs::remove_file(&part);
        }
    }
    copied
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(root: &Path, name: &str, text: &str) {
        let path = root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn setup(name: &str) -> (std::path::PathBuf, std::path::PathBuf, std::path::PathBuf) {
        let root = std::env::temp_dir().join(format!("simpliy-bundle-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let shipped = root.join("engine/resources/presets/maker");
        put(&shipped, "Maker.idx", "1.0");
        put(&shipped, "Maker/a.yaml", "eins");
        put(&shipped, "Maker/b.yaml", "zwei");
        (root.clone(), root.join("engine/PrusaSlicer.exe"), root.join("data"))
    }

    #[test]
    fn completes_a_partial_bundle() {
        let (root, exe, data) = setup("partial");
        let target = data.join("presets/local/maker");
        put(&target, "Maker.idx", "1.0");
        put(&target, "Maker/a.yaml", "ei"); // beim Kopieren abgeschnitten
        assert_eq!(complete(&exe, &data), 2);
        assert_eq!(fs::read_to_string(target.join("Maker/a.yaml")).unwrap(), "eins");
        assert_eq!(fs::read_to_string(target.join("Maker/b.yaml")).unwrap(), "zwei");
        assert_eq!(complete(&exe, &data), 0);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn leaves_another_version_alone() {
        let (root, exe, data) = setup("version");
        let target = data.join("presets/local/maker");
        put(&target, "Maker.idx", "2.0");
        assert_eq!(complete(&exe, &data), 0);
        assert!(!target.join("Maker").exists());
        let _ = fs::remove_dir_all(root);
    }
}
