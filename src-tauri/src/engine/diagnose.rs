//! Engine-Ausgaben verstehen: verlorene Werte, Meldungen, Fortschrittsstufen.
use super::*;

pub(super) fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            let (x, y) = (x.as_f64().unwrap_or(0.0), y.as_f64().unwrap_or(0.0));
            (x - y).abs() <= 1e-5 * x.abs().max(1.0)
        }
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

pub(super) fn lost_values(sent: &Value, received: &Value, keys: &[String]) -> Vec<String> {
    const BOXES: [&str; 3] = ["print_settings", "printer_settings", "filament_settings"];
    keys.iter()
        .filter(|key| {
            BOXES.iter().any(|name| match sent["configuration"][name].get(key.as_str()) {
                Some(value) => !same(value, &received["configuration"][name][key.as_str()]),
                None => false,
            })
        })
        .cloned()
        .collect()
}

pub(super) fn without_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            for next in chars.by_ref() {
                if next.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Lesbare Meldung aus der Engine-Ausgabe, ohne Infozeilen und Stacktrace.
pub(super) fn explain(log: &str) -> String {
    let clean = without_ansi(log);
    #[cfg(test)]
    if std::env::var_os("SIMPLIY_ENGINE_RAW").is_some() { eprintln!("ENGINE-LOG>>>
{clean}
<<<"); }
    let mut lines: Vec<&str> = Vec::new();
    for line in clean.lines().map(str::trim) {
        let noise = line.is_empty()
            || line.contains("[info]")
            || line.contains("bed model")
            || line.contains("stl_open_count_facets")
            || line.contains("Physical Printer Configurations")
            || line.starts_with('#')
            || line.starts_with("at :");
        if !noise && !lines.contains(&line) {
            lines.push(line);
        }
    }
    lines.truncate(14);
    if lines.is_empty() {
        "PrusaSlicer hat kein Ergebnis geliefert (keine Fehlermeldung der Engine).".into()
    } else {
        let mut message = String::new();
        for (needle, hint) in HINTS {
            if lines.iter().any(|line| line.contains(needle)) {
                message.push_str(hint);
                message.push('\n');
            }
        }
        message.push_str("PrusaSlicer meldet:\n");
        message.push_str(&lines.join("\n"));
        message
    }
}

/// Haeufige Regeln der Engine, die in der Oberflaeche nicht offensichtlich sind.
pub(super) const HINTS: [(&str, &str); 6] = [
    ("Extrusion width is too large", "Eine Linienbreite ist zu groß für die Düse. Linienbreiten prüfen, auch die Abweichungen im Reiter „Düse“."),
    ("only supported with the relative extruder addressing", "Reinigungsturm braucht relative Extrusion: Ausgabe > G-Code, oder den Turm unter Ergänzungen ausschalten."),
    ("only supported for multiple objects if they", "Mit Reinigungsturm müssen alle Modelle gleiche Schichthöhen haben: Turm ausschalten oder Platten trennen."),
    ("Machine limits cannot be emitted", "Für diese Firmware unter Geschwindigkeiten > Maschinengrenzen „nur Zeitschätzung“ wählen."),
    ("too low to be printable at current layer height", "Die Schichthöhe ist für diese Extrusionsbreite zu groß."),
    ("outside of the print volume", "Das Teil liegt außerhalb des Bauraums."),
];

pub(super) fn growing_output(target: &Path) -> Option<u64> {
    let mut partial = target.as_os_str().to_owned();
    partial.push(".tmp");
    fs::metadata(&partial).or_else(|_| fs::metadata(target)).ok().map(|m| m.len()).filter(|bytes| *bytes > 0)
}

/// Engine-Meldung -> (Prozent, Anzeige). Das Spezifischere steht vor dem Allgemeinen.
pub(super) const STAGES: [(&str, u32, &str); 18] = [
    ("exporting g-code", 82, "G-Code wird geschrieben"),
    ("slicing process finished", 80, "Schichten sind fertig"),
    ("support generator - generating tool paths", 76, "Stützbahnen werden berechnet"),
    ("support generator - creating interfaces", 74, "Kontaktlagen werden berechnet"),
    ("support generator - creating base layers", 71, "Stützkörper werden berechnet"),
    ("support generator - creating bottom contacts", 68, "Auflagen werden berechnet"),
    ("support generator - start", 64, "Stützen werden berechnet"),
    ("filling layers", 60, "Füllung wird berechnet"),
    ("bridge over infill - end", 57, "Brücken sind berechnet"),
    ("bridge over infill - directions", 54, "Brückenrichtungen werden berechnet"),
    ("bridge over infill", 50, "Brücken werden berechnet"),
    ("processing external surfaces", 47, "Außenflächen werden berechnet"),
    ("discovering vertical shells", 44, "Schalen werden berechnet"),
    ("preparing fill surfaces", 41, "Füllflächen werden berechnet"),
    ("detecting solid surfaces", 38, "Deckflächen werden berechnet"),
    ("generating perimeters", 27, "Wände werden berechnet"),
    ("slicing volumes", 20, "Schichten werden berechnet"),
    ("starting the slicing process", 18, "Slicing gestartet"),
];

pub(super) fn stage_of(line: &str) -> Option<(u32, &'static str)> {
    let lower = line.to_lowercase();
    STAGES.iter().find(|(needle, _, _)| lower.contains(needle)).map(|(_, p, text)| (*p, *text))
}

pub(super) fn collect_log<R: Read>(reader: R) -> String {
    let mut log = String::new();
    for line in BufReader::new(reader).split(b'\n') {
        let Ok(raw) = line else { break };
        let line = String::from_utf8_lossy(&raw);
        if let Some((percent, text)) = stage_of(&line) {
            advance_progress(percent);
            set_job_status(text);
        }
        if log.len() < 32_000 {
            log.extend(line.chars().take(2000));
            log.push('\n');
        }
    }
    log
}
