//! Arbeitsbereich (`workspace.json`): sicher schreiben (atomar, mit Sicherung), bei Beschädigung wiederherstellen, lesen und
//! vor dem Öffnen eines Projekts sichern. Die Oberfläche darf nur überschreiben, was sie vorher bekommen hat.
//! Enthält außerdem die Prüfung von Profil-Archiven (`validate_bundle`), die dieselbe Speicherlogik nutzt.
use super::*;

pub(crate) const MAX_WORKSPACE: usize = 64 * 1024 * 1024;
pub(crate) static WORKSPACE: instance::Guard = instance::Guard::new();
pub(crate) const INITIAL: &str = include_str!("../../frontend/initial_state.json");

pub fn ensure_workspace(ws: &Value) -> Result<(), String> {
    let object = ws.as_object().ok_or("Arbeitsbereich ist kein JSON-Objekt")?;
    if object.get("schema").and_then(Value::as_i64) != Some(1) {
        return Err("Unbekannte Arbeitsbereich-Version".into());
    }
    let profiles = object.get("profiles").and_then(Value::as_array).ok_or("Profile fehlen")?;
    if profiles.is_empty() || profiles.len() > 500 { return Err("Ungültige Anzahl an Profilen".into()); }
    for bundle in profiles { validate_bundle(bundle)?; }
    // Neu seit 0.13: optional, aeltere Arbeitsbereiche haben sie nicht.
    for field in ["presets", "process_library"] {
        if object.get(field).is_some_and(|v| v.as_array().is_none_or(|a| a.len() > 2000)) {
            return Err(format!("Ungültige Liste: {field}"));
        }
    }
    for field in ["processes", "printers", "filaments", "models"] {
        if object.get(field).and_then(Value::as_array).is_none_or(|a|a.len()>2000) {
            return Err(format!("Ungültige Liste: {field}"));
        }
    }
    let len = serde_json::to_vec(ws).map_err(|e|e.to_string())?.len();
    if len > MAX_WORKSPACE { return Err("Arbeitsbereich zu groß".into()); }
    Ok(())
}
pub(crate) fn validate_bundle(bundle: &Value) -> Result<(), String> {
    let m = bundle.get("manifest").ok_or("Profil-Manifest fehlt")?;
    if m.get("format").and_then(Value::as_str) != Some("SimpliyProfile")
        || m.get("schema_version").and_then(Value::as_u64) != Some(1) {
        return Err("Kein kompatibles Simpliy-Profil".into());
    }
    let p = bundle.get("profile").ok_or("Profilinhalt fehlt")?;
    if !p.get("base_parameters").is_some_and(Value::is_object)
        || !p.get("categories").is_some_and(Value::is_array) {
        return Err("Profileinstellungen ungültig".into());
    }
    Ok(())
}
pub fn atomic_write(path: &Path, content: &[u8]) -> Result<(), String> {
    let folder = path.parent().ok_or("Zielverzeichnis fehlt")?;
    fs::create_dir_all(folder).map_err(|e|e.to_string())?;
    let tmp = folder.join(format!(".workspace-{}.tmp", uid("simpliy")));
    {
        let mut f = fs::OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(|e|e.to_string())?;
        f.write_all(content).map_err(|e|e.to_string())?;
        f.sync_all().map_err(|e|e.to_string())?;
    }
    // Die alte Datei bleibt bis zum Ersetzen an ihrem Platz (Kopie als .bak, kein Verschieben):
    // Bricht das Programm ab, existiert immer eine vollstaendige workspace.json.
    let backup = path.with_extension("json.bak");
    if path.exists() {
        let _ = fs::copy(path, &backup);
    }
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Speichern fehlgeschlagen: {e}"));
    }
    Ok(())
}
/// Arbeitsbereich aus der Sicherung holen. Eine beschaedigte Datei bleibt als .defekt-<Zeit> erhalten.
pub fn restore_backup(path: &Path) -> Option<Value> {
    let backup = path.with_extension("json.bak");
    let buf = fs::read(&backup).ok()?;
    if buf.len() > MAX_WORKSPACE { return None; }
    let ws: Value = serde_json::from_slice(&buf).ok()?;
    ensure_workspace(&ws).ok()?;
    if path.exists() {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let _ = fs::rename(path, path.with_extension(format!("json.defekt-{stamp}")));
    }
    atomic_write(path, &buf).ok()?;
    Some(ws)
}
pub fn read_or_create() -> Result<Value, String> {
    let path = data_path()?;
    if path.is_file() {
        let buf = fs::read(&path).map_err(|e|e.to_string())?;
        if buf.len()>MAX_WORKSPACE { return Err("Arbeitsbereich zu groß".into()); }
        match serde_json::from_slice::<Value>(&buf) {
            Ok(ws) => {
                // Gültiges JSON mit ungültigem Aufbau: ebenfalls die Sicherung versuchen (die defekte Datei bleibt als .defekt erhalten).
                if let Err(e) = ensure_workspace(&ws) {
                    if let Some(ws) = restore_backup(&path) { return Ok(ws); }
                    return Err(format!("Arbeitsbereich ungültig (nicht verändert, keine brauchbare Sicherung): {e}"));
                }
                return Ok(ws);
            }
            Err(e) => {
                if let Some(ws) = restore_backup(&path) { return Ok(ws); }
                return Err(format!("Arbeitsbereich beschädigt (nicht verändert, keine brauchbare Sicherung): {e}"));
            }
        }
    }
    // Datei fehlt (z. B. Absturz beim Speichern): zuerst die Sicherung versuchen, nie gleich neu anlegen.
    if let Some(ws) = restore_backup(&path) { return Ok(ws); }
    let ws: Value = serde_json::from_str(INITIAL).map_err(|e|e.to_string())?;
    ensure_workspace(&ws)?;
    let bytes = serde_json::to_vec_pretty(&ws).map_err(|e|e.to_string())?;
    atomic_write(&path, &bytes)?;
    WORKSPACE.remember(&bytes);
    Ok(ws)
}
pub fn write_state(ws: &Value) -> Result<(), String> {
    ensure_workspace(ws)?;
    let bytes = serde_json::to_vec_pretty(ws).map_err(|e|e.to_string())?;
    let path = data_path()?;
    WORKSPACE.replace(&path, &bytes, || atomic_write(&path, &bytes))
}
#[tauri::command]
pub fn get_workspace() -> Result<Value, String> {
    static STARTED: AtomicBool = AtomicBool::new(false);
    let mut workspace = read_or_create()?;
    // Nur was die Oberflaeche bekommt, darf sie spaeter ueberschreiben.
    WORKSPACE.remember(&fs::read(data_path()?).map_err(|e| e.to_string())?);
    // Neu nummeriert wird nur beim Programmstart, nicht bei jedem Lesen.
    if !STARTED.swap(true, Ordering::AcqRel) {
        clean_previews(true);
        plates::renumber(&mut workspace);
    }
    Ok(workspace)
}
#[tauri::command]
pub fn save_workspace(workspace: Value) -> Result<Value, String> {
    write_state(&workspace)?;
    Ok(json!({"ok":true, "active_profile_id":workspace["active_profile_id"]}))
}

/// Vor dem Oeffnen eines Projekts: der bisherige Arbeitsbereich bleibt erhalten.
#[tauri::command]
pub fn backup_workspace() -> Result<(), String> {
    let source = data_path()?;
    if !source.is_file() {
        return Ok(());
    }
    let folder = source.with_file_name("backups");
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    fs::copy(&source, folder.join(format!("{}.json", uid("workspace")))).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod workspace_recovery_tests {
    use super::*;
    use crate::{uid};

    fn folder() -> PathBuf {
        let dir = env::temp_dir().join(uid("ws-test"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn saving_keeps_a_complete_file_and_a_backup() {
        let dir = folder();
        let path = dir.join("workspace.json");
        atomic_write(&path, b"{\"a\":1}").unwrap();
        atomic_write(&path, b"{\"a\":2}").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"{\"a\":2}");
        assert_eq!(fs::read(path.with_extension("json.bak")).unwrap(), b"{\"a\":1}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn missing_or_broken_file_is_restored_from_the_backup() {
        let dir = folder();
        let path = dir.join("workspace.json");
        let good = INITIAL.as_bytes();
        fs::write(path.with_extension("json.bak"), good).unwrap();
        assert!(restore_backup(&path).is_some(), "fehlende Datei");
        assert!(path.is_file());
        fs::write(&path, b"{kaputt").unwrap();
        assert!(restore_backup(&path).is_some(), "beschaedigte Datei");
        assert!(serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).is_ok());
        assert!(fs::read_dir(&dir).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains("defekt")));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn valid_json_with_a_broken_structure_is_restored_too() {
        // read_or_create nutzt data_path(); hier über APPDATA in einen Testordner gelenkt ist zu riskant (globaler Zustand) –
        // geprüft wird die Entscheidung: ensure_workspace lehnt ab, restore_backup stellt her.
        let dir = folder();
        let path = dir.join("workspace.json");
        fs::write(path.with_extension("json.bak"), INITIAL.as_bytes()).unwrap();
        fs::write(&path, b"{\"schema\":1,\"profiles\":[]}").unwrap();
        let broken: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(ensure_workspace(&broken).is_err());
        assert!(restore_backup(&path).is_some());
        assert!(ensure_workspace(&serde_json::from_slice(&fs::read(&path).unwrap()).unwrap()).is_ok());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn check_write_and_remember_are_one_step() {
        let dir = folder();
        let path = dir.join("workspace.json");
        let guard = crate::instance::Guard::new();
        guard.replace(&path, b"a", || atomic_write(&path, b"a")).unwrap();
        // fremder Schreiber dazwischen: abgelehnt, nichts geschrieben
        fs::write(&path, b"fremd").unwrap();
        let mut wrote = false;
        assert!(guard.replace(&path, b"b", || { wrote = true; Ok(()) }).is_err());
        assert!(!wrote);
        // fehlgeschlagenes Schreiben merkt sich nichts Neues
        fs::write(&path, b"a").unwrap();
        assert!(guard.replace(&path, b"c", || Err("voll".into())).is_err());
        assert!(guard.check(&path).is_ok());
        let _ = fs::remove_dir_all(dir);
    }
}
