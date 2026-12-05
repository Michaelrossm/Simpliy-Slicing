//! Zentrale Ausgabefreigabe. Jeder Weg, der druckfertigen G-Code herausgibt (Export, Editor, Upload, Druckstart,
//! Direktausgabe), fragt hier.
//!
//! Regeln:
//! * Der Prüfstand gehört zum Inhalt der Datei (SHA-256), nie zu einem Dateinamen oder zum Projektstand.
//! * G-Code mit eigener Stützprüfung trägt eine Kennzeile. Gibt es zu seinem Inhalt keinen Prüfstand (verändert,
//!   Prüfung abgebrochen), ist er nicht freigegeben.
//! * G-Code ohne Prüfstand und ohne Kennzeile stammt nicht aus einer Stützprüfung und wird nicht beurteilt.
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
}

impl Record {
    fn verdict(&self) -> Result<(), String> {
        if self.problems.is_empty() { Ok(()) } else { Err(refusal(&self.problems.join(", "))) }
    }
}

fn refusal(reason: &str) -> String {
    format!("Nicht freigegeben: {reason}. Bitte die Stützen ändern und neu slicen.")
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
    files.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in files.into_iter().skip(KEEP) { let _ = fs::remove_file(path); }
}

/// Kennzeile an den Text-G-Code anhängen (vor Prüfsumme und Binärumwandlung).
pub fn mark(path: &Path, job: &str) -> Result<(), String> {
    use std::io::Write;
    let mut file = fs::OpenOptions::new().append(true).open(path).map_err(|e| format!("G-Code nicht beschreibbar: {e}"))?;
    write!(file, "\n{MARKER}{job}\n").map_err(|e| format!("G-Code nicht beschreibbar: {e}"))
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

/// Darf genau dieser Inhalt als druckfertige Datei herausgegeben werden?
pub fn permit_bytes(bytes: &[u8]) -> Result<(), String> {
    match record_of(bytes) {
        Some(record) => record.verdict(),
        None if marked_job(bytes).is_some() => Err(refusal("der G-Code wurde nach der Stützprüfung verändert oder sein Prüfstand fehlt")),
        None => Ok(()),
    }
}

/// Wie `permit_bytes`; gibt die geprüften Bytes zurück, damit genau sie weitergegeben werden.
pub fn permitted(path: &Path) -> Result<Vec<u8>, String> {
    let bytes = fs::read(path).map_err(|e| format!("G-Code nicht lesbar: {e}"))?;
    permit_bytes(&bytes)?;
    Ok(bytes)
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
    match classify(&before, text) {
        Change::Unknown(why) => Err(refusal(why)),
        Change::Harmless => record.verdict().map(|()| Some(record)),
        Change::Motion => {
            if record.checks.is_empty() { return Err(refusal("die geänderten Bahnen können nicht erneut geprüft werden")); }
            let preview = crate::gcode::parse(text, |_| {}).map_err(|e| refusal(&format!("Endkontrolle fehlgeschlagen: {e}")))?;
            let mut problems = inspect::inspect(&preview, &record.checks).blocking();
            if preview.arcs > 0 { problems.push("nicht auswertbare Bögen".into()); }
            let next = Record { problems, ..record };
            next.verdict().map(|()| Some(next))
        }
    }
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
        register(&path, &Record { job: name.into(), problems: problems.iter().map(|s| s.to_string()).collect(), checks }).unwrap();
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
        // Fremder G-Code ohne Kennzeile wird nicht beurteilt.
        fs::write(&good, "G1 X1 E1\n").unwrap();
        assert!(permitted(&good).is_ok());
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
            assert!(crate::upload::send(&target, &bad, "teil.gcode", start, &|_, _| {}).unwrap_err().contains("Nicht freigegeben"));
        }
        let changed = dir.join("veraendert.gcode");
        fs::write(&changed, format!("{text}G1 X1
")).unwrap();
        assert!(crate::upload::send(&target, &changed, "teil.gcode", false, &|_, _| {}).unwrap_err().contains("verändert"));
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
        let _ = fs::remove_dir_all(&dir);
    }
}
