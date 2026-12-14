//! Zentrale Ausgabefreigabe. Jeder Weg, der druckfertigen G-Code herausgibt (Export, Editor, Upload, Druckstart,
//! Direktausgabe), fragt hier.
//!
//! Regeln:
//! * Der Prüfstand gehört zum Inhalt der Datei (SHA-256), nie zu einem Dateinamen oder zum Projektstand.
//! * G-Code mit eigener Stützprüfung trägt eine Kennzeile. Gibt es zu seinem Inhalt keinen Prüfstand (verändert,
//!   Prüfung abgebrochen), ist er nicht freigegeben.
//! * Jede Simpliy-Ausgabe trägt Kennzeile und Prüfstand (mit der Konfiguration für die Endkontrolle).
//! * G-Code ohne Prüfstand und ohne Kennzeile ist **ungeprüft** (`Status::Unchecked`): Er erhält nicht den Status einer geprüften
//!   Datei. Senden verlangt eine ausdrückliche Bestätigung; der Export einer Vorschau ohne Prüfstand ist gesperrt.
//! * Nach Änderungen im Editor laufen Temperaturgrenzen, Endkontrolle, Kollisionsprüfung und (bei Bahnänderungen) die Stützprüfung erneut.
use crate::supports::inspect::{self, Check};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, path::{Path, PathBuf}};

const MARKER: &str = "; simpliy-stuetzpruefung: ";
/// So viele Prüfstände bleiben gespeichert; ältere Dateien gelten danach als ungeprüft (gesperrt).
const KEEP: usize = 200;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Record {
    /// Auftragskennung, dieselbe wie in der Kennzeile.
    pub job: String,
    /// Leer: freigegeben. Sonst die Gründe der Sperre.
    pub problems: Vec<String>,
    pub checks: Vec<Check>,
    /// Konfiguration des Auftrags für die erneute Endkontrolle nach Editor-Änderungen (fehlt bei Prüfständen älterer Versionen).
    #[serde(default)]
    pub config: Option<serde_json::Value>,
}

/// Ergebnis einer erlaubten Ausgabe.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Status {
    /// Zu diesem Inhalt gibt es einen Prüfstand ohne Sperre.
    Checked,
    /// Kein Prüfstand und keine Kennzeile: nicht von Simpliy geprüft (fremde oder verändert ohne Kennzeile).
    Unchecked,
}

/// Anfang der Meldung, an der die Oberfläche eine ungeprüfte Datei erkennt und nachfragt.
pub const UNCHECKED: &str = "UNGEPRÜFT: ";

impl Record {
    fn verdict(&self) -> Result<(), String> {
        if self.problems.is_empty() { Ok(()) } else { Err(refusal(&self.problems.join(", "))) }
    }
}

fn refusal(reason: &str) -> String {
    format!("Nicht freigegeben: {reason}. Bitte die Stützen ändern und neu slicen.")
}

fn edit_refusal(reason: &str) -> String {
    format!("Nicht freigegeben: {reason}. Bitte die Änderung im Editor zurücknehmen oder neu slicen.")
}

pub fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn store_directory() -> Result<PathBuf, String> {
    // Tests schreiben nie in den Benutzerordner.
    #[cfg(test)]
    let dir = std::env::temp_dir().join(format!("simpliy-freigaben-test-{}", std::process::id()));
    #[cfg(not(test))]
    let dir = crate::data_path()?.parent().ok_or("Datenordner fehlt")?.join("freigaben");
    fs::create_dir_all(&dir).map_err(|e| format!("Freigabeordner nicht verfügbar: {e}"))?;
    Ok(dir)
}

fn load(hash: &str) -> Option<Record> {
    serde_json::from_slice(&fs::read(store_directory().ok()?.join(format!("{hash}.json"))).ok()?).ok()
}

fn store(hash: &str, record: &Record) -> Result<(), String> {
    let dir = store_directory()?;
    let temporary = dir.join(format!("{hash}.part"));
    fs::write(&temporary, serde_json::to_vec(record).map_err(|e| e.to_string())?).map_err(|e| format!("Prüfstand nicht gespeichert: {e}"))?;
    fs::rename(&temporary, dir.join(format!("{hash}.json"))).map_err(|e| format!("Prüfstand nicht gespeichert: {e}"))?;
    prune(&dir);
    Ok(())
}

fn prune(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut files: Vec<_> = entries.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    if files.len() <= KEEP { return; }
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    for (_, path) in files.into_iter().skip(KEEP) { let _ = fs::remove_file(path); }
}

/// Kennzeile an den Text-G-Code anhängen (vor Prüfsumme und Binärumwandlung).
pub fn mark(path: &Path, job: &str) -> Result<(), String> {
    use std::io::Write;
    let mut file = fs::OpenOptions::new().append(true).open(path).map_err(|e| format!("G-Code nicht beschreibbar: {e}"))?;
    write!(file, "\n{MARKER}{job}\n").map_err(|e| format!("G-Code nicht beschreibbar: {e}"))
}

/// Text ohne Kennzeile: Eine nicht erneut prüfbare Editor-Fassung gilt damit als ungeprüft statt als verändert-gesperrt.
pub fn without_marker(text: &str) -> String {
    text.lines().filter(|l| !l.trim_start().starts_with(MARKER.trim_end())).map(|l| format!("{l}\n")).collect()
}

/// Prüfstand genau dieses Dateiinhalts festhalten.
pub fn register(path: &Path, record: &Record) -> Result<(), String> {
    store(&digest(&fs::read(path).map_err(|e| format!("G-Code nicht lesbar: {e}"))?), record)
}

pub fn record_of(bytes: &[u8]) -> Option<Record> {
    load(&digest(bytes))
}

/// Der binäre Stand muss dieselben Befehle, Bahnkennzeichnungen und dieselbe Kennzeile enthalten wie der geprüfte Text.
/// Reine Kommentare (Konfiguration, Vorschaubilder) wandern beim Umwandeln in eigene Blöcke und zählen nicht.
pub fn same_print(text: &str, binary: &[u8]) -> Result<(), String> {
    fn content(t: &str) -> impl Iterator<Item = &str> {
        t.lines().map(str::trim).filter_map(|l| if structural(l) || l.starts_with(MARKER) { Some(l) } else { Some(code(l)).filter(|c| !c.is_empty()) })
    }
    let decoded = crate::bgcode::gcode_text(binary)?;
    if content(text).eq(content(&decoded)) { Ok(()) } else { Err(refusal("der binäre G-Code weicht vom geprüften Text ab")) }
}

/// Auftragskennung aus der Kennzeile, auch in binärem G-Code.
fn marked_job(bytes: &[u8]) -> Option<String> {
    let text = if bytes.starts_with(b"GCDE") { crate::bgcode::gcode_text(bytes).ok()?.into_bytes().into() } else { std::borrow::Cow::Borrowed(bytes) };
    let marker = MARKER.as_bytes();
    // Von hinten: Die Kennzeile steht am Dateiende.
    let at = text.windows(marker.len()).rposition(|w| w == marker)? + marker.len();
    let end = text[at..].iter().position(|&b| b == b'\n' || b == b'\r').map_or(text.len(), |n| at + n);
    Some(String::from_utf8_lossy(&text[at..end]).trim().to_owned())
}

/// Darf genau dieser Inhalt als druckfertige Datei herausgegeben werden? `Ok(Unchecked)` heißt: nicht beurteilt, nicht freigegeben
/// im Sinne einer Prüfung – der Aufrufer muss das ausdrücklich behandeln.
pub fn permit_bytes(bytes: &[u8]) -> Result<Status, String> {
    match record_of(bytes) {
        Some(record) => record.verdict().map(|()| Status::Checked),
        None if marked_job(bytes).is_some() => Err(refusal("der G-Code wurde nach der Prüfung verändert oder sein Prüfstand fehlt")),
        None => Ok(Status::Unchecked),
    }
}

/// Wie `permit_bytes`; gibt die geprüften Bytes zurück, damit genau sie weitergegeben werden.
pub fn permitted(path: &Path) -> Result<(Vec<u8>, Status), String> {
    let bytes = fs::read(path).map_err(|e| format!("G-Code nicht lesbar: {e}"))?;
    let status = permit_bytes(&bytes)?;
    Ok((bytes, status))
}

/// Höchste Temperatur je Befehlsart (Düse, Bett, Kammer) im Text.
fn temperatures(text: &str) -> [Option<f64>; 3] {
    let mut most = [None; 3];
    for line in text.lines() {
        let c = code(line);
        let class = match command(c) {
            "M104" | "M109" | "M568" | "G10" => 0,
            "M140" | "M190" => 1,
            "M141" | "M191" => 2,
            _ => continue,
        };
        for letter in [b'S', b'R'] {
            if let Some(t) = crate::gcode_motion::word(c, letter) {
                most[class] = Some(most[class].map_or(t, |m: f64| m.max(t)));
            }
        }
    }
    most
}

/// Höchstwert je Befehlsart aus der Konfiguration des Auftrags (Düse, Bett, Kammer).
fn configured(config: Option<&serde_json::Value>) -> [Option<f64>; 3] {
    let Some(config) = config else { return [None; 3] };
    let keys: [&[&str]; 3] = [&["temperature", "first_layer_temperature"], &["bed_temperature", "first_layer_bed_temperature"], &["chamber_temperature", "chamber_minimal_temperature"]];
    let numbers = |v: &serde_json::Value| -> Vec<f64> {
        match v {
            serde_json::Value::Array(a) => a.iter().filter_map(|x| x.as_f64().or_else(|| x.as_str()?.trim().parse().ok())).collect(),
            other => other.as_f64().or_else(|| other.as_str()?.trim().parse().ok()).into_iter().collect(),
        }
    };
    keys.map(|list| {
        list.iter()
            .flat_map(|key| ["print_settings", "printer_settings", "filament_settings", "toolprint_settings"].map(|part| config["configuration"][part].get(*key).map(numbers).unwrap_or_default()))
            .flatten()
            .fold(None, |m: Option<f64>, t| Some(m.map_or(t, |m| m.max(t))))
    })
}

/// Spielraum über dem höchsten geprüften oder konfigurierten Wert, den eine Editor-Änderung haben darf.
const TEMPERATURE_MARGIN: f64 = 10.0;

/// Temperaturen nach einer Editor-Änderung: nicht höher als der höchste Wert des geprüften Stands bzw. der Konfiguration (plus Spielraum).
fn check_temperatures(before: &str, after: &str, config: Option<&serde_json::Value>) -> Result<(), String> {
    let (old, set, new) = (temperatures(before), configured(config), temperatures(after));
    for (class, name) in ["Düsentemperatur", "Betttemperatur", "Kammertemperatur"].iter().enumerate() {
        let Some(t) = new[class] else { continue };
        let limit = [old[class], set[class]].into_iter().flatten().fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.max(v))));
        match limit {
            Some(limit) if t > limit + TEMPERATURE_MARGIN => {
                return Err(edit_refusal(&format!("{name} {t} °C liegt über dem geprüften Höchstwert {limit} °C (+{TEMPERATURE_MARGIN} °C)")))
            }
            None if t > 0.0 => return Err(edit_refusal(&format!("{name} {t} °C ohne geprüften Bezugswert"))),
            _ => {}
        }
    }
    Ok(())
}

#[derive(Debug, PartialEq)]
enum Change {
    /// Höchstens harmlose Kommentare, Temperaturen oder Lüfter.
    Harmless,
    /// Bewegungen oder Förderung geändert: neu prüfen.
    Motion,
    /// Nicht sicher beurteilbar.
    Unknown(&'static str),
}

/// Kommentare, an denen die Prüfung Bahnarten, Maße, Schichten und eigene Stützen erkennt.
fn structural(line: &str) -> bool {
    [";TYPE:", ";WIDTH:", ";HEIGHT:", ";LAYER_CHANGE", ";Z:", "; printing object", "; stop printing object"].iter().any(|p| line.starts_with(p))
}

fn code(line: &str) -> &str {
    line.split(';').next().unwrap_or("").trim()
}

fn command(code: &str) -> &str {
    code.split_whitespace().next().unwrap_or("")
}

fn classify(before: &str, after: &str) -> Change {
    let markers = |t: &'_ str| t.lines().map(str::trim).filter(|l| structural(l)).map(str::to_owned).collect::<Vec<_>>();
    if markers(before) != markers(after) {
        return Change::Unknown("die Kennzeichnung der Druckbahnen wurde geändert");
    }
    const THERMAL: [&str; 8] = ["M104", "M109", "M140", "M190", "M141", "M191", "M106", "M107"];
    const MOVES: [&str; 5] = ["G0", "G1", "G92", "G10", "G11"];
    fn stream<'a>(t: &'a str, keep: impl Fn(&str) -> bool + 'a) -> impl Iterator<Item = &'a str> + 'a {
        t.lines().map(code).filter(move |c| !c.is_empty() && keep(command(c)))
    }
    let relevant = |c: &str| !THERMAL.contains(&c);
    if stream(before, relevant).eq(stream(after, relevant)) {
        return Change::Harmless;
    }
    let other = |c: &str| !THERMAL.contains(&c) && !MOVES.contains(&c);
    if !stream(before, other).eq(stream(after, other)) {
        return Change::Unknown("andere Befehle als Bewegungen, Temperaturen und Lüfter wurden geändert");
    }
    Change::Motion
}

/// Beurteilt einen im Editor veränderten G-Code. `Ok(None)`: kein Stück einer Stützprüfung, nichts festzuhalten.
/// `Ok(Some)`: freigegeben, Prüfstand für die neue Datei. `Err`: darf nicht gespeichert werden.
pub fn assess_edit(source: Option<&str>, text: &str) -> Result<Option<Record>, String> {
    let original = source.filter(|s| !s.is_empty()).and_then(|s| fs::read(s).ok().map(|b| (s, b)));
    let known = original.as_ref().and_then(|(_, bytes)| record_of(bytes));
    let marked = original.as_ref().is_some_and(|(_, bytes)| marked_job(bytes).is_some()) || marked_job(text.as_bytes()).is_some();
    let Some(record) = known else {
        return if marked { Err(refusal("zur Ausgangsdatei gibt es keinen gültigen Prüfstand")) } else { Ok(None) };
    };
    let (path, _) = original.ok_or("Ausgangsdatei fehlt")?;
    let before = crate::gcode_edit::read_text(path)?;
    let change = classify(&before, text);
    if let Change::Unknown(why) = change {
        // Ohne eigene Stützen gibt es keine Stützprüfung zu umgehen: speicherbar, aber ungeprüft (ohne Kennzeile und Prüfstand).
        // Mit eigenen Stützen bleibt es gesperrt.
        return if record.checks.is_empty() { Ok(None) } else { Err(refusal(why)) };
    }
    record.verdict()?;
    // Alle betroffenen Prüfungen erneut: Temperaturgrenzen, Endkontrolle mit der Auftragskonfiguration, Kollisionsprüfung.
    check_temperatures(&before, text, record.config.as_ref())?;
    match &record.config {
        Some(config) => crate::endcheck::gcode(text, config).map_err(|e| edit_refusal(&e.replace('\n', "; ")))?,
        None if change == Change::Motion => return Err(edit_refusal("zu diesem älteren Prüfstand fehlen die Daten der Endkontrolle")),
        None => {}
    }
    crate::sequential::check(text).map_err(|e| edit_refusal(&e))?;
    if change == Change::Harmless || record.checks.is_empty() {
        return Ok(Some(record));
    }
    let preview = crate::gcode::parse(text, |_| {}).map_err(|e| refusal(&format!("Endkontrolle fehlgeschlagen: {e}")))?;
    let mut problems = inspect::inspect(&preview, &record.checks).blocking();
    if preview.arcs > 0 { problems.push("nicht auswertbare Bögen".into()); }
    let next = Record { problems, ..record };
    next.verdict().map(|()| Some(next))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn directory(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("simpliy-release-{name}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Eigene Stützsäule aus 20 Schichten mit Prüfpunkt an der Spitze.
    fn column() -> (String, Vec<Check>) {
        let mut text = String::from("M83\nG90\n;TYPE:Support material\n");
        for i in 1..=20 {
            let z = f64::from(i) * 0.2;
            text += &format!(";LAYER_CHANGE\n;Z:{z:.1}\n;HEIGHT:0.2\n;WIDTH:0.45\nG1 Z{z:.1} F600\nG1 X4 Y5\nG1 X6 Y5 E0.1\n");
        }
        let check = Check::Tip { x: 5.0, y: 5.0, surface: 4.2, z: 4.0, r: 0.9, layer: 0.2, width: 0.45, gap: 0.2, bottom_gap: 0.2, samples: vec![[5.0, 5.0, 4.0]], underside: vec![[5.0, 5.0, 4.2]] };
        (text, vec![check])
    }

    fn checked(dir: &Path, name: &str, problems: &[&str]) -> (PathBuf, String) {
        let (text, checks) = column();
        let path = dir.join(name);
        fs::write(&path, &text).unwrap();
        mark(&path, name).unwrap();
        let config = serde_json::json!({"configuration": {"printer_settings": {"bed_shape": [[0, 0], [200, 0], [200, 200], [0, 200]], "nozzle_diameter": [0.4]}, "filament_settings": {"temperature": [215], "bed_temperature": [60]}}});
        register(&path, &Record { job: name.into(), problems: problems.iter().map(|s| s.to_string()).collect(), checks, config: Some(config) }).unwrap();
        let marked = fs::read_to_string(&path).unwrap();
        (path, marked)
    }

    #[test]
    fn the_verdict_belongs_to_the_content_not_to_the_name() {
        let dir = directory("inhalt");
        let (good, text) = checked(&dir, "gut.gcode", &[]);
        assert!(permitted(&good).is_ok());
        let (bad, _) = checked(&dir, "schlecht.gcode", &["2 schwebende Stellen"]);
        assert!(permitted(&bad).unwrap_err().contains("schwebende"));
        // Gleicher Name, anderer Inhalt: nicht freigegeben. Gesperrter Inhalt unter gutem Namen: gesperrt.
        fs::copy(&bad, &good).unwrap();
        assert!(permitted(&good).is_err());
        fs::write(&good, text.replace("G1 X6 Y5 E0.1", "G1 X7 Y5 E0.1")).unwrap();
        assert!(permitted(&good).unwrap_err().contains("verändert"));
        // Fremder G-Code ohne Kennzeile wird nicht beurteilt und ausdrücklich als ungeprüft geführt.
        fs::write(&good, "G1 X1 E1\n").unwrap();
        assert_eq!(permitted(&good).unwrap().1, Status::Unchecked);
        assert_eq!(permitted(&dir.join("gut.gcode")).map(|p| p.1).ok(), Some(Status::Unchecked));
        // Binär: gleiche Regel.
        let binary = crate::bgcode::from_ascii(&text.replace("E0.1", "E0.2"));
        assert!(permit_bytes(&binary).is_err(), "Kennzeile muss im binären G-Code erkennbar bleiben");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_binary_file_must_carry_the_checked_commands() {
        let (text, _) = column();
        let text = format!("; thumbnail begin 16x16 8
; iVBORw0KGgo=
; thumbnail end
{text}; prusaslicer_config = begin
; layer_height = 0.2
; prusaslicer_config = end

{MARKER}a
");
        assert!(same_print(&text, &crate::bgcode::from_ascii(&text)).is_ok());
        for other in [text.replace("E0.1", "E0.2"), text.replacen(";TYPE:Support material", ";TYPE:Perimeter", 1), text.replace(&format!("{MARKER}a"), ""), format!("{text}G1 X9
")] {
            assert!(same_print(&text, &crate::bgcode::from_ascii(&other)).is_err());
        }
        let mut broken = crate::bgcode::from_ascii(&text);
        let last = broken.len() - 8;
        broken[last] ^= 1;
        assert!(same_print(&text, &broken).is_err(), "Prüfsumme");
    }

    #[test]
    fn upload_and_print_start_never_send_a_blocked_file() {
        let dir = directory("upload");
        let (bad, text) = checked(&dir, "gesperrt.gcode", &["1 schwebende Stellen"]);
        // Die Adresse ist nicht erreichbar: Die Sperre muss vor jeder Verbindung greifen.
        let target = crate::upload::Target { kind: crate::upload::Kind::Duet, address: "http://192.0.2.1".into(), secret: String::new() };
        for start in [false, true] {
            assert!(crate::upload::send(&target, &bad, "teil.gcode", start, true, &|_, _| {}).unwrap_err().contains("Nicht freigegeben"));
        }
        let changed = dir.join("veraendert.gcode");
        fs::write(&changed, format!("{text}G1 X1
")).unwrap();
        assert!(crate::upload::send(&target, &changed, "teil.gcode", false, true, &|_, _| {}).unwrap_err().contains("verändert"));
        // fremde Datei ohne Prüfstand: ohne Bestätigung nicht gesendet, die Meldung ist als ungeprüft erkennbar
        let foreign = dir.join("fremd.gcode");
        fs::write(&foreign, "G1 X1 E1\n").unwrap();
        assert!(crate::upload::send(&target, &foreign, "teil.gcode", false, false, &|_, _| {}).unwrap_err().starts_with(UNCHECKED));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn thumbnails_keep_the_verdict_of_the_checked_content() {
        let dir = directory("bilder");
        for (name, problems) in [("frei.gcode", &[][..]), ("zu.gcode", &["1 schwebende Stellen"][..])] {
            let (path, text) = checked(&dir, name, problems);
            let binary = dir.join(name.replace("gcode", "bgcode"));
            fs::write(&binary, crate::bgcode::from_ascii(&text)).unwrap();
            register(&binary, &record_of(&fs::read(&path).unwrap()).unwrap()).unwrap();
            for file in [&path, &binary] {
                let before = fs::read(file).unwrap();
                let image = serde_json::from_value(serde_json::json!({"width": 16, "height": 16, "png": "iVBORw0KGgo="})).unwrap();
                assert_eq!(tauri::async_runtime::block_on(crate::thumbnails::add_thumbnails(file.to_string_lossy().into_owned(), vec![image])).unwrap(), 1);
                assert_ne!(fs::read(file).unwrap(), before);
                assert_eq!(permitted(file).is_ok(), problems.is_empty(), "{name}");
            }
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn edits_keep_the_release_only_when_it_can_be_shown_again() {
        let dir = directory("editor");
        let (path, text) = checked(&dir, "teil.gcode", &[]);
        let source = path.to_str();
        assert!(assess_edit(source, &format!("; nur ein Kommentar\n{text}")).unwrap().is_some());
        assert!(assess_edit(source, &text.replace("M83\n", "M83\nM104 S210\nM106 S128\n")).unwrap().is_some(), "Temperatur und Lüfter");
        // Temperatur über dem geprüften Höchstwert: gesperrt, auch wenn nur ein Temperaturbefehl geändert wurde
        assert!(assess_edit(source, &text.replace("M83\n", "M83\nM104 S300\n")).unwrap_err().contains("Düsentemperatur"));
        assert!(assess_edit(source, &text.replace("M83\n", "M83\nM140 S110\n")).unwrap_err().contains("Betttemperatur"));
        assert!(assess_edit(source, &text.replace("M83\n", "M83\nM141 S60\n")).unwrap_err().contains("ohne geprüften Bezugswert"));
        // Bahn außerhalb des Druckbetts: die Endkontrolle läuft erneut
        assert!(assess_edit(source, &text.replacen("G1 X6 Y5 E0.1", "G1 X260 Y5 E0.1", 1)).unwrap_err().contains("außerhalb"));
        // Eine Bahn versetzt, Stütze bleibt getragen: nach neuer Prüfung frei.
        assert!(assess_edit(source, &text.replacen("G1 X6 Y5 E0.1", "G1 X6.05 Y5 E0.1", 1)).unwrap().is_some());
        // Schichten darunter gelöscht: die Bahnen darüber schweben.
        let hole: String = text.lines().scan(0, |n, l| { if l.starts_with(";LAYER_CHANGE") { *n += 1; } Some((*n, l)) })
            .map(|(n, l)| if (8..12).contains(&n) && l.contains(" E") { String::new() } else { format!("{l}\n") }).collect();
        assert!(assess_edit(source, &hole).unwrap_err().contains("schwebende"));
        assert!(assess_edit(source, &text.replacen(";TYPE:Support material", ";TYPE:Perimeter", 1)).unwrap_err().contains("Kennzeichnung"));
        assert!(assess_edit(source, &text.replace("M83\n", "M83\nM221 S150\n")).unwrap_err().contains("andere Befehle"));
        // Ohne Ausgangsdatei oder mit entfernter Kennzeile gibt es keine alte Freigabe.
        assert!(assess_edit(None, &text).is_err());
        let (bad, bad_text) = checked(&dir, "gesperrt.gcode", &["1 verschmolzene Bahnen"]);
        assert!(assess_edit(bad.to_str(), &format!("; x\n{bad_text}")).is_err(), "Kommentar hebt keine Sperre auf");
        assert!(assess_edit(None, "G1 X1\n").unwrap().is_none());
        // Ausgabe ohne eigene Stützen: nicht erneut prüfbare Änderung wird gespeichert, aber ohne Prüfstand und ohne Kennzeile (ungeprüft)
        let plain = dir.join("ohne-stuetzen.gcode");
        fs::write(&plain, &text).unwrap();
        mark(&plain, "ohne").unwrap();
        register(&plain, &Record { job: "ohne".into(), problems: vec![], checks: vec![], config: None }).unwrap();
        let plain_text = fs::read_to_string(&plain).unwrap();
        let edited = plain_text.replacen(";TYPE:Support material", ";TYPE:Perimeter", 1);
        assert!(assess_edit(plain.to_str(), &edited).unwrap().is_none());
        let stripped = without_marker(&edited);
        assert!(!stripped.contains(MARKER.trim_end()) && stripped.contains(";TYPE:Perimeter"));
        assert_eq!(permit_bytes(stripped.as_bytes()).unwrap(), Status::Unchecked);
        let _ = fs::remove_dir_all(&dir);
    }
}
