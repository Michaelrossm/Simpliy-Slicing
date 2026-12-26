//! Dateien lesen und neu schreiben, ohne Vorhandenes zu ueberschreiben.
use super::*;

pub(super) fn read_json(path: &Path) -> Result<Value, String> {
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

pub(super) fn require_new(output: &Path, extensions: &[&str]) -> Result<(), String> {
    let extension = output.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !extensions.contains(&extension.as_str()) {
        return Err(format!("Die Ausgabedatei muss auf .{} enden.", extensions.join("/.")));
    }
    if output.exists() {
        return Err("Die Ausgabedatei existiert bereits. Bitte einen neuen Namen wählen.".into());
    }
    Ok(())
}

/// Schreibt bereits gelesene (geprüfte) Bytes als neue Datei, überschreibt nie.
pub(crate) fn write_new(bytes: &[u8], to: &Path) -> Result<(), String> {
    use std::io::Write;
    let mut target = fs::OpenOptions::new().write(true).create_new(true).open(to).map_err(|e| format!("Speichern fehlgeschlagen: {e}"))?;
    if let Err(e) = target.write_all(bytes).and_then(|_| target.sync_all()) {
        drop(target);
        let _ = fs::remove_file(to); // selbst angelegt, unvollstaendig
        return Err(format!("Speichern fehlgeschlagen: {e}"));
    }
    Ok(())
}

/// Veroeffentlicht erst das fertige Ergebnis und ueberschreibt nie.
pub(crate) fn copy_new(from: &Path, to: &Path) -> Result<(), String> {
    let mut source = fs::File::open(from).map_err(|e| e.to_string())?;
    let mut target = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)
        .map_err(|e| format!("Speichern fehlgeschlagen: {e}"))?;
    if let Err(e) = std::io::copy(&mut source, &mut target).and_then(|_| target.sync_all()) {
        drop(target);
        let _ = fs::remove_file(to); // selbst angelegt, unvollstaendig
        return Err(format!("Speichern fehlgeschlagen: {e}"));
    }
    Ok(())
}
