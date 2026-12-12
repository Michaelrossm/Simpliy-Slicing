//! Offizielle PrusaSlicer-3.x-Version als Flatpak (Flathub-Beta) als externe Engine unter Linux.
//! Simpliy startet PrusaSlicer weiter als eigenen, unveränderten Prozess. Ein kleines Startskript im Engine-Ordner
//! (`engines/<Version>/prusa-slicer`) ruft `flatpak run` auf; dadurch funktionieren Erkennung, Versionsprüfung und CLI-Aufruf
//! wie bei jeder anderen Engine. Dateizugriff: Der Flatpak-Sandkasten sieht nur die ausdrücklich freigegebenen Ordner
//! (Simpliys Datenordner mit Arbeits- und Datenverzeichnis der Engine).
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

pub const APP_ID: &str = "com.prusa3d.PrusaSlicer";
pub const BRANCH: &str = "beta";
const REMOTE: &str = "flathub-beta";
const REPO_FILE: &str = "https://flathub.org/beta-repo/flathub-beta.flatpakrepo";
/// Die Laufzeitumgebung (org.gnome.Platform) kommt aus dem normalen Flathub, nicht aus Flathub-Beta.
const STABLE_REMOTE: &str = "flathub";
const STABLE_REPO_FILE: &str = "https://dl.flathub.org/repo/flathub.flatpakrepo";
/// Kennung der „Download-Adresse“ in der Versionsliste.
pub const URL: &str = "flatpak:beta";

fn flatpak() -> Command {
    Command::new("flatpak")
}

fn text(command: &mut Command) -> Option<String> {
    let out = command.output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Ist Flatpak auf diesem System vorhanden? (Nur Linux.)
pub fn available() -> bool {
    cfg!(target_os = "linux") && text(flatpak().arg("--version")).is_some()
}

fn reference() -> String {
    format!("{APP_ID}//{BRANCH}")
}

/// Ist der Beta-Zweig installiert (Benutzer oder System)?
pub fn is_installed() -> bool {
    available() && text(flatpak().args(["info", "--show-ref", &reference()])).is_some()
}

/// Vorhandenes Startskript dieser Flatpak-Engine unter `engines/<Version>/` (Skripte tragen die App-Kennung).
pub fn existing_launcher(engines: &Path) -> Option<(String, PathBuf)> {
    for entry in fs::read_dir(engines).ok()?.flatten() {
        let exe = entry.path().join("prusa-slicer");
        if fs::read_to_string(&exe).is_ok_and(|t| t.contains(APP_ID)) {
            return Some((entry.file_name().to_string_lossy().into_owned(), exe));
        }
    }
    None
}

/// Startskript anlegen und die tatsächliche Engine-Version abfragen (Flatpak-Metadaten nennen nur „3.0.0“; die Engine meldet z. B. „3.0.0-alpha15“).
/// Das Skript liegt danach unter `engines/<gemeldete Version>/prusa-slicer`.
pub fn provision(engines: &Path) -> Result<(String, PathBuf), String> {
    fs::create_dir_all(engines).map_err(|e| e.to_string())?;
    let staging = engines.join("flatpak.neu");
    let _ = fs::remove_dir_all(&staging);
    let probe = write_launcher(&staging)?;
    let version = match crate::engine::version_of_exe(&probe.to_string_lossy()) {
        Ok(v) => v,
        Err(e) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(format!("Die Flatpak-Engine meldet keine 3.x-Version: {e}"));
        }
    };
    if !version.chars().all(|c| c.is_ascii_alphanumeric() || ".-".contains(c)) {
        let _ = fs::remove_dir_all(&staging);
        return Err("Version der Flatpak-Engine ungültig.".into());
    }
    let target = engines.join(&version);
    // Vorhandenen Ordner nicht löschen, sondern zur Seite legen und bei Fehler zurückholen.
    let backup = engines.join(format!("{version}.alt"));
    let _ = fs::remove_dir_all(&backup);
    let had_old = target.exists();
    if had_old {
        fs::rename(&target, &backup).map_err(|e| format!("Vorhandene Engine konnte nicht gesichert werden: {e}"))?;
    }
    if let Err(e) = fs::rename(&staging, &target) {
        if had_old {
            let _ = fs::rename(&backup, &target);
        }
        let _ = fs::remove_dir_all(&staging);
        return Err(e.to_string());
    }
    if had_old {
        let _ = fs::remove_dir_all(&backup);
    }
    Ok((version, target.join("prusa-slicer")))
}

/// Einfache Anführungszeichen für /bin/sh.
fn quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', r"'\''"))
}

/// Inhalt des Startskripts. `share` sind die Ordner, die der Sandkasten lesen und schreiben darf.
pub fn launcher_script(share: &[PathBuf]) -> String {
    let grants: String = share.iter().map(|p| format!(" --filesystem={}", quote(p))).collect();
    format!("#!/bin/sh\n# Von Simpliy Slicing erzeugt: startet die offizielle PrusaSlicer-Flatpak-Version ({APP_ID}, Zweig {BRANCH}).\nexec flatpak run --branch={BRANCH}{grants} {APP_ID} \"$@\"\n")
}

/// Startskript in `folder` anlegen (ausführbar) und dessen Pfad liefern.
pub fn write_launcher(folder: &Path) -> Result<PathBuf, String> {
    let data = crate::platform::data_root().ok_or("Kein Benutzerdatenverzeichnis gefunden")?.join("SimpliySlicing");
    fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let path = folder.join("prusa-slicer");
    fs::write(&path, launcher_script(&[data])).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    Ok(path)
}

/// Flathub-Beta einrichten (nur für den Benutzer) und PrusaSlicer installieren oder aktualisieren.
pub fn install() -> Result<(), String> {
    if !available() {
        return Err("Flatpak ist nicht installiert. Debian/Ubuntu: sudo apt install flatpak (danach neu anmelden).".into());
    }
    let run = |args: &[&str]| -> Result<(), String> {
        let out = flatpak().args(args).output().map_err(|e| format!("flatpak startet nicht: {e}"))?;
        if out.status.success() {
            Ok(())
        } else {
            Err(format!("flatpak {} fehlgeschlagen: {}", args.first().unwrap_or(&""), String::from_utf8_lossy(&out.stderr).trim()))
        }
    };
    run(&["remote-add", "--user", "--if-not-exists", STABLE_REMOTE, STABLE_REPO_FILE])?;
    run(&["remote-add", "--user", "--if-not-exists", REMOTE, REPO_FILE])?;
    run(&["install", "--user", "--noninteractive", "-y", REMOTE, &reference()])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_launcher_is_found_by_app_id() {
        let dir = std::env::temp_dir().join(crate::uid("simpliy-flatpak"));
        fs::create_dir_all(dir.join("3.0.0-alpha15")).unwrap();
        fs::create_dir_all(dir.join("3.0.0-alpha14")).unwrap();
        fs::write(dir.join("3.0.0-alpha14").join("prusa-slicer"), "#!/bin/sh
exec echo fremd
").unwrap();
        assert!(existing_launcher(&dir).is_none());
        fs::write(dir.join("3.0.0-alpha15").join("prusa-slicer"), launcher_script(&[])).unwrap();
        assert_eq!(existing_launcher(&dir).map(|(v, _)| v).as_deref(), Some("3.0.0-alpha15"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn launcher_runs_flatpak_with_shared_folders() {
        let script = launcher_script(&[PathBuf::from("/home/a b/it's")]);
        assert!(script.starts_with("#!/bin/sh\n"));
        assert!(script.contains("flatpak run --branch=beta"));
        assert!(script.contains(r"--filesystem='/home/a b/it'\''s'"));
        assert!(script.trim_end().ends_with(r#"com.prusa3d.PrusaSlicer "$@""#));
    }
}
