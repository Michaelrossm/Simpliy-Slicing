//! G-Code-Editor (Grundlage): Text laden, prüfen und als neue Datei speichern.
//!
//! Regeln:
//! * Die Originaldatei wird nie überschrieben: Das Speichern erzeugt eine neue Datei, die als „manuell bearbeitet“ gekennzeichnet ist.
//! * Gelesen werden `.gcode` und unkomprimiertes `.bgcode` bis 30 MB (größere Dateien sind für die Bearbeitung im Fenster zu groß).
//! * Die Prüfung meldet nur eindeutig Fehlerhaftes (Zahlen, doppelte Achsen, Bögen ohne Mittelpunkt) und Hinweise auf unbekannte
//!   Befehle; sie ersetzt keine Prüfung der Firmware.

use serde::Serialize;
use std::{fs, path::Path};

pub const MAX_EDIT_BYTES: u64 = 30 * 1024 * 1024;
const MAX_ISSUES: usize = 200;

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Issue {
    /// Zeilennummer ab 1.
    pub line: usize,
    /// "Fehler" oder "Hinweis".
    pub level: &'static str,
    pub message: String,
}

pub fn read_text(path: &str) -> Result<String, String> {
    let file = Path::new(path);
    let extension = file.extension().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
    if extension != "gcode" && extension != "bgcode" {
        return Err("Nur G-Code-Dateien (.gcode, .bgcode) können bearbeitet werden".into());
    }
    let size = fs::metadata(file).map_err(|e| e.to_string())?.len();
    if size > MAX_EDIT_BYTES {
        return Err(format!("Die Datei ist {:.1} MB groß; im Editor werden Dateien bis 30 MB bearbeitet.", size as f64 / 1_048_576.0));
    }
    let bytes = fs::read(file).map_err(|e| format!("G-Code konnte nicht gelesen werden: {e}"))?;
    if bytes.starts_with(b"GCDE") {
        crate::bgcode::gcode_text(&bytes)
    } else {
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }
}

const KNOWN_G: [u32; 18] = [0, 1, 2, 3, 4, 10, 11, 17, 18, 19, 20, 21, 28, 29, 30, 80, 90, 91];

fn is_number(text: &str) -> bool {
    !text.is_empty() && text.parse::<f64>().is_ok_and(f64::is_finite)
}

/// Prüft den Text zeilenweise. Es werden höchstens 200 Meldungen geliefert.
pub fn validate(text: &str) -> Vec<Issue> {
    scan(text, MAX_ISSUES)
}

/// Alle Fehler (ohne Höchstzahl): Grundlage der Pflichtprüfung beim Speichern.
pub fn errors(text: &str) -> Vec<Issue> {
    scan(text, usize::MAX).into_iter().filter(|i| i.level == "Fehler").collect()
}

fn scan(text: &str, limit: usize) -> Vec<Issue> {
    let mut issues: Vec<Issue> = Vec::new();
    let push = |issues: &mut Vec<Issue>, line: usize, level: &'static str, message: String| {
        if issues.len() < limit {
            issues.push(Issue { line, level, message });
        }
    };
    for (index, raw) in text.lines().enumerate() {
        let line = index + 1;
        if raw.len() > 2000 {
            push(&mut issues, line, "Hinweis", "Sehr lange Zeile (über 2000 Zeichen)".into());
        }
        let code = raw.split(';').next().unwrap_or("").trim();
        if code.is_empty() {
            continue;
        }
        let mut words = code.split_whitespace();
        let first = words.next().unwrap_or("");
        let letter = first.chars().next().unwrap_or(' ');
        let rest = &first[letter.len_utf8().min(first.len())..];
        match letter {
            'G' | 'M' | 'T' => {
                if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_digit() || c == '.') {
                    push(&mut issues, line, "Fehler", format!("Ungültiger Befehl „{first}“"));
                    continue;
                }
                if letter == 'G' {
                    let number: u32 = rest.split('.').next().unwrap_or("").parse().unwrap_or(u32::MAX);
                    if !KNOWN_G.contains(&number) && number != 92 {
                        push(&mut issues, line, "Hinweis", format!("Unbekannter G-Befehl „{first}“ (nicht geprüft)"));
                    }
                    if matches!(number, 0..=3) {
                        let mut seen: Vec<char> = Vec::new();
                        let (mut has_center, mut has_radius) = (false, false);
                        for word in words {
                            let w = word.chars().next().unwrap_or(' ');
                            let value = &word[w.len_utf8().min(word.len())..];
                            if !w.is_ascii_uppercase() || !is_number(value) {
                                push(&mut issues, line, "Fehler", format!("Ungültiger Wert „{word}“"));
                                continue;
                            }
                            if seen.contains(&w) {
                                push(&mut issues, line, "Fehler", format!("Achse {w} kommt mehrfach vor"));
                            }
                            seen.push(w);
                            has_center |= w == 'I' || w == 'J';
                            has_radius |= w == 'R';
                            if w == 'F' && value.parse::<f64>().is_ok_and(|f| f <= 0.0) {
                                push(&mut issues, line, "Fehler", "Vorschub F muss größer als 0 sein".into());
                            }
                            if matches!(w, 'X' | 'Y' | 'Z') && value.parse::<f64>().is_ok_and(|v| v.abs() > 10000.0) {
                                push(&mut issues, line, "Hinweis", format!("Sehr großer Wert {word}"));
                            }
                        }
                        if (number == 2 || number == 3) && !has_center && !has_radius {
                            push(&mut issues, line, "Fehler", "Bogen ohne Mittelpunkt (I/J) oder Radius (R)".into());
                        }
                    }
                }
            }
            _ if first.chars().all(|c| "XYZEFIJKRSPDH".contains(c) || c.is_ascii_digit() || c == '.' || c == '-') => {
                push(&mut issues, line, "Fehler", format!("Zeile beginnt mit einem Parameter statt einem Befehl: „{first}“"));
            }
            c if c.is_ascii_uppercase() || c == '_' => {
                // Makros und erweiterte Befehle (z. B. Klipper): nicht geprüft
                if first.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_') {
                    continue;
                }
                push(&mut issues, line, "Hinweis", format!("Unbekannter Befehl „{first}“ (nicht geprüft)"));
            }
            _ => push(&mut issues, line, "Fehler", format!("Zeile beginnt nicht mit einem Befehl: „{}“", first.chars().take(20).collect::<String>())),
        }
    }
    issues
}

/// Speichert den Text als NEUE Datei. Die Quelldatei wird nie überschrieben; der Kopf kennzeichnet den Inhalt als manuell bearbeitet.
pub fn save_new(text: &str, target: &str, source: Option<&str>) -> Result<String, String> {
    let target_path = Path::new(target);
    let extension = target_path.extension().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
    if extension != "gcode" {
        return Err("Gespeichert wird als .gcode".into());
    }
    // Pflichtprüfung im Backend, unabhängig von der Bedienung der Oberfläche
    let wrong = errors(text);
    if let Some(first) = wrong.first() {
        return Err(format!("Nicht gespeichert: {} Syntaxfehler im G-Code, zuerst Zeile {}: {}", wrong.len(), first.line, first.message));
    }
    if let Some(source) = source.filter(|s| !s.is_empty()) {
        let same = match (fs::canonicalize(source), fs::canonicalize(target)) {
            (Ok(a), Ok(b)) => a == b,
            _ => Path::new(source) == target_path,
        };
        if same {
            return Err("Die Originaldatei wird nicht überschrieben. Bitte einen anderen Dateinamen wählen.".into());
        }
    }
    let origin = source.and_then(|s| Path::new(s).file_name()).and_then(|n| n.to_str()).unwrap_or("unbekannt");
    let marker = format!("; MANUELL BEARBEITET mit Simpliy Slicing (Original: {origin}); nicht von der Slicing-Engine erzeugt\n");
    let body = match text.split_once('\n') {
        Some((first, rest)) if first.starts_with(';') => format!("{first}\n{marker}{rest}"),
        _ => format!("{marker}{text}"),
    };
    let temporary = target_path.with_extension("gcode.part");
    fs::write(&temporary, body.as_bytes()).map_err(|e| format!("Datei konnte nicht geschrieben werden: {e}"))?;
    fs::rename(&temporary, target_path).map_err(|e| {
        let _ = fs::remove_file(&temporary);
        format!("Datei konnte nicht gespeichert werden: {e}")
    })?;
    Ok(target.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_gcode_has_no_errors_and_unknown_commands_are_only_hints() {
        let text = "; kopf\nG90\nM83\nG1 X10 Y10 E.5 F1800 ; kommentar\nG3 X0 Y10 I-5 J0 E1\nSET_PRESSURE_ADVANCE ADVANCE=0.04\nG999\n";
        let issues = validate(text);
        assert!(issues.iter().all(|i| i.level == "Hinweis"), "{issues:?}");
        assert!(issues.iter().any(|i| i.line == 7 && i.message.contains("G999")));
    }

    #[test]
    fn clear_errors_are_reported_with_their_line() {
        let issues = validate("G1 X1.2.3 Y1\nG1 X1 X2\nG2 X5 Y5\nG1 F0\nXYZ\nG1 X5 Y5 E1\n");
        let errors: Vec<(usize, &str)> = issues.iter().filter(|i| i.level == "Fehler").map(|i| (i.line, i.message.as_str())).collect();
        assert_eq!(errors.iter().map(|e| e.0).collect::<Vec<_>>(), vec![1, 2, 3, 4, 5]);
        assert!(errors[1].1.contains("mehrfach") && errors[2].1.contains("Mittelpunkt") && errors[3].1.contains("größer als 0"));
    }

    #[test]
    fn saving_never_overwrites_the_source_and_marks_the_result() {
        let dir = std::env::temp_dir().join(format!("simpliy-edit-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (source, target) = (dir.join("a.gcode"), dir.join("b.gcode"));
        fs::write(&source, "; x\nG1 X1\n").unwrap();
        let err = save_new("G1 X2\n", source.to_str().unwrap(), Some(source.to_str().unwrap())).unwrap_err();
        assert!(err.contains("nicht überschrieben"));
        assert_eq!(fs::read_to_string(&source).unwrap(), "; x\nG1 X1\n");
        save_new("; x\nG1 X2\n", target.to_str().unwrap(), Some(source.to_str().unwrap())).unwrap();
        let written = fs::read_to_string(&target).unwrap();
        assert!(written.starts_with("; x\n; MANUELL BEARBEITET mit Simpliy Slicing (Original: a.gcode)") && written.ends_with("G1 X2\n"), "{written}");
        assert!(!dir.join("b.gcode.part").exists());
        assert!(save_new("x", dir.join("c.txt").to_str().unwrap(), None).is_err());
        // Syntaxfehler: nicht gespeichert, auch wenn die Oberfläche nicht geprüft hat – auch nach über 200 Hinweisen
        let hints = "G999\n".repeat(250);
        let err = save_new(&format!("{hints}G1 X1 X2\n"), dir.join("d.gcode").to_str().unwrap(), None).unwrap_err();
        assert!(err.contains("Syntaxfehler") && err.contains("Zeile 251"), "{err}");
        assert!(!dir.join("d.gcode").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reading_refuses_other_files_and_reads_binary_gcode() {
        let dir = std::env::temp_dir().join(format!("simpliy-edit-read-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("a.txt"), "G1").unwrap();
        assert!(read_text(dir.join("a.txt").to_str().unwrap()).is_err());
        fs::write(dir.join("b.bgcode"), crate::bgcode::from_ascii("G1 X1 E1\n")).unwrap();
        assert!(read_text(dir.join("b.bgcode").to_str().unwrap()).unwrap().contains("G1 X1 E1"));
        let _ = fs::remove_dir_all(&dir);
    }
}
