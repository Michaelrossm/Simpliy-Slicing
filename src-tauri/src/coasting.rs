//! Coasting (experimentell, standardmäßig aus): Die letzten Millimeter einer Extrusionsbahn werden ohne Vorschub gefahren,
//! der Restdruck in der Düse füllt die Strecke. Die Prusa-Engine kennt kein Coasting; Simpliy kürzt deshalb nach dem Slicen die Extrusion.
//!
//! Sicherheitsregeln (nichts wird geraten):
//! * Nur ASCII-G-Code mit relativer Extrusion (`M83` / `use_relative_e_distances = 1`) und absoluten Koordinaten (`G90`).
//!   Andernfalls wird abgebrochen und der Grund genannt.
//! * Bahnen mit Bögen (`G2`/`G3`) bleiben unverändert (Zählung im Bericht).
//! * Eine Bahn ist die ununterbrochene Folge von Extrusionsbewegungen derselben Rolle (`;TYPE:`); Rückzug, Wipe, Leerfahrt,
//!   Werkzeugwechsel und Schichtwechsel beenden sie. Nur gewählte Rollen mit genügend Länge werden gekürzt.
//! * Die Geometrie bleibt exakt: Eine Bewegung, die nur teilweise gekürzt wird, wird in zwei Bewegungen auf derselben Linie geteilt.
//! * Materialangaben im G-Code-Fuß (`filament used`) werden um die entfernte Menge verringert; der Kopf nennt die Änderung.

use serde::Deserialize;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Coasting {
    #[serde(default)]
    pub enabled: bool,
    /// Strecke am Bahnende ohne Vorschub (mm).
    #[serde(default)]
    pub distance: f64,
    /// Kürzere Bahnen bleiben unverändert (mm). Wirksam mindestens das Doppelte der Coasting-Strecke.
    #[serde(default)]
    pub min_length: f64,
    /// Rollen im G-Code (`;TYPE:`), die gekürzt werden.
    #[serde(default)]
    pub roles: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Report {
    pub paths: usize,
    pub skipped_arcs: usize,
    /// Entfernte Filamentlänge (mm Filament, relative E-Werte).
    pub removed: f64,
}

#[derive(Clone, Debug)]
struct Move {
    /// Index der Zeile im Text.
    line: usize,
    start: (f64, f64),
    end: (f64, f64),
    e: f64,
}

fn number(token: &str) -> Option<f64> {
    token.get(1..)?.parse::<f64>().ok()
}

/// (X, Y, E) einer Bewegungszeile `G0/G1`; `None`, wenn kein G0/G1.
fn parse_move(line: &str) -> Option<(Option<f64>, Option<f64>, Option<f64>)> {
    let code = line.split(';').next()?.trim();
    let mut tokens = code.split_whitespace();
    let first = tokens.next()?;
    if first != "G1" && first != "G0" {
        return None;
    }
    let (mut x, mut y, mut e) = (None, None, None);
    for token in tokens {
        match token.as_bytes().first() {
            Some(b'X') => x = number(token),
            Some(b'Y') => y = number(token),
            Some(b'E') => e = number(token),
            _ => {}
        }
    }
    Some((x, y, e))
}

fn format_xy(value: f64) -> String {
    let text = format!("{value:.3}");
    let text = text.trim_end_matches('0').trim_end_matches('.').to_owned();
    if text.is_empty() || text == "-" { "0".into() } else { text }
}

fn format_e(value: f64) -> String {
    let text = format!("{value:.5}");
    let text = text.trim_end_matches('0').trim_end_matches('.').to_owned();
    let text = if let Some(rest) = text.strip_prefix("0.") { format!(".{rest}") } else { text };
    if text.is_empty() { "0".into() } else { text }
}

/// Zeile ohne E-Wort (Rest bleibt erhalten, auch F und Kommentar).
fn without_e(line: &str) -> String {
    let (code, comment) = match line.split_once(';') {
        Some((code, comment)) => (code, Some(comment)),
        None => (line, None),
    };
    let kept: Vec<&str> = code.split_whitespace().filter(|t| !t.starts_with('E')).collect();
    let mut out = kept.join(" ");
    if let Some(comment) = comment {
        out.push_str(" ;");
        out.push_str(comment);
    }
    out
}

/// Zeile mit neuem Ziel und neuem E (F-Wort und Kommentar bleiben).
fn with_target(line: &str, x: f64, y: f64, e: Option<f64>) -> String {
    let (code, comment) = match line.split_once(';') {
        Some((code, comment)) => (code, Some(comment)),
        None => (line, None),
    };
    let mut out: Vec<String> = Vec::new();
    for token in code.split_whitespace() {
        match token.as_bytes().first() {
            Some(b'X') => out.push(format!("X{}", format_xy(x))),
            Some(b'Y') => out.push(format!("Y{}", format_xy(y))),
            Some(b'E') => {
                if let Some(e) = e {
                    out.push(format!("E{}", format_e(e)));
                }
            }
            _ => out.push(token.to_owned()),
        }
    }
    let mut text = out.join(" ");
    if let Some(comment) = comment {
        text.push_str(" ;");
        text.push_str(comment);
    }
    text
}

/// Wendet Coasting auf den G-Code an. Ohne `enabled` (oder ohne Strecke) wird der Text unverändert zurückgegeben.
pub fn apply(text: &str, coasting: &Coasting) -> Result<(String, Report), String> {
    if !coasting.enabled || !(coasting.distance > 0.0) {
        return Ok((text.to_owned(), Report::default()));
    }
    let relative = text.lines().any(|l| l.trim() == "M83" || l.starts_with("M83 ")) || text.contains("\n; use_relative_e_distances = 1");
    if !relative || text.lines().any(|l| l.trim() == "M82" || l.starts_with("M82 ")) {
        return Err("Coasting braucht relative Extrusion (M83). Dieser G-Code verwendet absolute Extrusion oder wechselt den Modus; Coasting wurde nicht angewendet.".into());
    }
    if text.lines().any(|l| l.trim() == "G91" || l.starts_with("G91 ")) {
        return Err("Coasting braucht absolute Koordinaten (G90). Dieser G-Code verwendet relative Koordinaten; Coasting wurde nicht angewendet.".into());
    }
    let distance = coasting.distance;
    let minimum = coasting.min_length.max(2.0 * distance);
    let mut lines: Vec<String> = text.lines().map(str::to_owned).collect();
    let mut report = Report::default();
    // Änderungen: Zeile -> Ersatz (eine oder zwei Zeilen)
    let mut replacements: Vec<(usize, Vec<String>)> = Vec::new();

    let (mut x, mut y) = (0.0f64, 0.0f64);
    let mut role = String::new();
    let mut path: Vec<Move> = Vec::new();
    let mut path_has_arc = false;

    let mut finish = |path: &mut Vec<Move>, role: &str, has_arc: &mut bool, lines: &Vec<String>, report: &mut Report, replacements: &mut Vec<(usize, Vec<String>)>| {
        if path.is_empty() {
            *has_arc = false;
            return;
        }
        let take = coasting.roles.iter().any(|r| r == role);
        if take {
            if *has_arc {
                report.skipped_arcs += 1;
            } else {
                let lengths: Vec<f64> = path.iter().map(|m| ((m.end.0 - m.start.0).powi(2) + (m.end.1 - m.start.1).powi(2)).sqrt()).collect();
                let total: f64 = lengths.iter().sum();
                if total >= minimum {
                    let mut remaining = distance;
                    for (index, m) in path.iter().enumerate().rev() {
                        if remaining <= 1e-9 {
                            break;
                        }
                        let length = lengths[index];
                        if length <= 1e-9 {
                            continue;
                        }
                        let original = &lines[m.line];
                        if length <= remaining + 1e-9 {
                            replacements.push((m.line, vec![without_e(original)]));
                            report.removed += m.e;
                            remaining -= length;
                        } else {
                            let share = remaining / length; // gekürzter Anteil
                            let split = (m.start.0 + (m.end.0 - m.start.0) * (1.0 - share), m.start.1 + (m.end.1 - m.start.1) * (1.0 - share));
                            let kept = m.e * (1.0 - share);
                            let first = with_target(original, split.0, split.1, Some(kept));
                            // Zweite Bewegung: gleiches Ziel wie das Original, ohne E und ohne F (Vorschub bleibt)
                            let second = format!("G1 X{} Y{}", format_xy(m.end.0), format_xy(m.end.1));
                            replacements.push((m.line, vec![first, second]));
                            report.removed += m.e * share;
                            remaining = 0.0;
                        }
                    }
                    report.paths += 1;
                }
            }
        }
        path.clear();
        *has_arc = false;
    };

    for (index, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if let Some(name) = trimmed.strip_prefix(";TYPE:") {
            finish(&mut path, &role, &mut path_has_arc, &lines, &mut report, &mut replacements);
            role = name.trim().to_owned();
            continue;
        }
        if trimmed.starts_with(';') {
            // Kommentare setzen die Bahn fort, außer Schicht-/Wipe-Markierungen
            if trimmed.starts_with(";LAYER_CHANGE") || trimmed.starts_with(";WIPE") || trimmed.starts_with(";BEFORE_LAYER_CHANGE") || trimmed.starts_with(";AFTER_LAYER_CHANGE") || trimmed.starts_with(";TOOLCHANGE") {
                finish(&mut path, &role, &mut path_has_arc, &lines, &mut report, &mut replacements);
            }
            continue;
        }
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with("G2") || trimmed.starts_with("G3") {
            // Bogen: bleibt unverändert; die Position danach ist das Ziel des Bogens
            path_has_arc = true;
            for token in trimmed.split(';').next().unwrap_or("").split_whitespace() {
                match token.as_bytes().first() {
                    Some(b'X') => x = number(token).unwrap_or(x),
                    Some(b'Y') => y = number(token).unwrap_or(y),
                    _ => {}
                }
            }
            continue;
        }
        match parse_move(trimmed) {
            Some((nx, ny, ne)) => {
                let end = (nx.unwrap_or(x), ny.unwrap_or(y));
                let extruding = matches!(ne, Some(e) if e > 0.0) && (nx.is_some() || ny.is_some());
                if extruding {
                    path.push(Move { line: index, start: (x, y), end, e: ne.unwrap_or(0.0) });
                } else {
                    finish(&mut path, &role, &mut path_has_arc, &lines, &mut report, &mut replacements);
                }
                x = end.0;
                y = end.1;
            }
            None => {
                // Jeder andere Befehl (T, M…, G92, G28 …) beendet die Bahn
                finish(&mut path, &role, &mut path_has_arc, &lines, &mut report, &mut replacements);
            }
        }
    }
    finish(&mut path, &role, &mut path_has_arc, &lines, &mut report, &mut replacements);

    for (line, new) in replacements {
        let mut iterator = new.into_iter();
        lines[line] = iterator.next().unwrap_or_default();
        if let Some(second) = iterator.next() {
            lines[line].push('\n');
            lines[line].push_str(&second);
        }
    }
    let mut out = lines.join("\n");
    out.push('\n');
    out = adjust_summary(&out, report.removed);
    let note = format!(
        "; Coasting (Simpliy, experimentell): {} mm am Bahnende ohne Vorschub, {} Bahnen gekürzt, {} Bahnen mit Bögen unverändert, {:.2} mm Filament weniger\n",
        distance, report.paths, report.skipped_arcs, report.removed
    );
    // Hinweis nach der ersten Kommentarzeile (Kopf des G-Codes)
    let out = match out.split_once('\n') {
        Some((first, rest)) if first.starts_with(';') => format!("{first}\n{note}{rest}"),
        _ => format!("{note}{out}"),
    };
    Ok((out, report))
}

/// Materialangaben im Fuß um die entfernte Länge verringern (nur bei einem Wert; mehrere Werkzeuge bleiben unverändert und werden vermerkt).
fn adjust_summary(text: &str, removed_mm: f64) -> String {
    if removed_mm <= 0.0 {
        return text.to_owned();
    }
    let value_of = |key: &str| -> Option<f64> {
        let marker = format!("\n; {key} = ");
        let start = text.rfind(&marker)? + marker.len();
        text[start..].lines().next()?.trim().parse().ok()
    };
    let diameter = value_of("filament_diameter").unwrap_or(1.75);
    let area = std::f64::consts::PI * diameter * diameter / 4.0;
    let density = value_of("filament_density").unwrap_or(0.0);
    let removed_cm3 = removed_mm * area / 1000.0;
    let removed_g = removed_cm3 * density;
    let mut out = String::with_capacity(text.len());
    let mut old_g = None;
    for line in text.lines() {
        let mut replaced = None;
        for (key, subtract, decimals) in [
            ("; filament used [mm] = ", removed_mm, 2usize),
            ("; filament used [cm3] = ", removed_cm3, 2),
            ("; filament used [g] = ", removed_g, 2),
            ("; total filament used [g] = ", removed_g, 2),
        ] {
            if let Some(rest) = line.strip_prefix(key) {
                if let Ok(old) = rest.trim().parse::<f64>() {
                    if key.contains("[g]") && key.starts_with("; total") {
                        old_g = Some(old);
                    }
                    let new = (old - subtract).max(0.0);
                    replaced = Some(format!("{key}{new:.decimals$}"));
                }
            }
        }
        if replaced.is_none() {
            if let Some(rest) = line.strip_prefix("; total filament cost = ") {
                if let (Ok(cost), Some(before)) = (rest.trim().parse::<f64>(), old_g) {
                    if before > 0.0 {
                        let new = cost * ((before - removed_g).max(0.0) / before);
                        replaced = Some(format!("; total filament cost = {new:.2}"));
                    }
                }
            }
        }
        out.push_str(&replaced.unwrap_or_else(|| line.to_owned()));
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn on(roles: &[&str]) -> Coasting {
        Coasting { enabled: true, distance: 0.5, min_length: 1.0, roles: roles.iter().map(|r| (*r).to_owned()).collect() }
    }

    const BASE: &str = "; generated by PrusaSlicer\n; filament_diameter = 1.75\n; filament_density = 1.24\nG90\nM83\n;LAYER_CHANGE\n;TYPE:External perimeter\nG1 X10 Y0 F6000\nG1 X20 Y0 E1 F1800\nG1 X30 Y0 E1\n;WIPE_START\nG1 X30 Y0 E-.8\n;TYPE:Internal infill\nG1 X40 Y0 E1\n\n; filament used [mm] = 100.00\n; filament used [cm3] = 0.24\n; filament used [g] = 0.30\n; total filament used [g] = 0.30\n; total filament cost = 0.03\n";

    fn extruded(text: &str) -> f64 {
        text.lines().filter(|l| l.starts_with("G1 ")).filter_map(|l| parse_move(l)).filter_map(|(_, _, e)| e).filter(|e| *e > 0.0).sum()
    }

    #[test]
    fn off_by_default_and_without_distance_the_text_is_unchanged() {
        assert_eq!(apply(BASE, &Coasting::default()).unwrap().0, BASE);
        let mut c = on(&["External perimeter"]);
        c.distance = 0.0;
        assert_eq!(apply(BASE, &c).unwrap().0, BASE);
    }

    #[test]
    fn the_end_of_a_selected_path_loses_exactly_the_coasting_distance_of_extrusion() {
        let (out, report) = apply(BASE, &on(&["External perimeter"])).unwrap();
        // Bahn: 2 Bewegungen à 10 mm mit je 1 mm Filament = 0,1 mm/mm; 0,5 mm Coasting = 0,05 mm weniger
        assert!((report.removed - 0.05).abs() < 1e-9, "{report:?}");
        assert_eq!(report.paths, 1);
        assert!((extruded(BASE) - extruded(&out) - 0.05).abs() < 1e-6, "{out}");
        // geteilte Bewegung auf derselben Linie: erst bis X29.5, dann ohne Vorschub bis X30
        assert!(out.contains("G1 X29.5 Y0 E.95"), "{out}");
        assert!(out.contains("\nG1 X30 Y0\n"), "{out}");
        // Rückzug und andere Rollen bleiben unverändert
        assert!(out.contains("G1 X30 Y0 E-.8") && out.contains("G1 X40 Y0 E1"), "{out}");
        assert!(out.contains("; Coasting (Simpliy, experimentell): 0.5 mm"), "{out}");
        assert!(out.contains("; filament used [mm] = 99.95"), "{out}");
    }

    #[test]
    fn only_selected_roles_and_long_enough_paths_are_changed() {
        assert_eq!(apply(BASE, &on(&["Top solid infill"])).unwrap().1.paths, 0);
        let mut short = on(&["External perimeter"]);
        short.min_length = 100.0;
        assert_eq!(apply(BASE, &short).unwrap().1.paths, 0);
    }

    #[test]
    fn whole_moves_inside_the_coasting_distance_lose_their_extrusion() {
        // vier Bewegungen à 10 mm mit je 1 mm Filament; 12 mm Coasting = die letzte ganz (1,0) und 2 mm der vorletzten (0,2)
        let text = "; x
G90
M83
;LAYER_CHANGE
;TYPE:External perimeter
G1 X10 Y0 F6000
G1 X20 Y0 E1 F1800
G1 X30 Y0 E1
G1 X40 Y0 E1
G1 X50 Y0 E1
";
        let mut c = on(&["External perimeter"]);
        c.distance = 12.0;
        let (out, report) = apply(text, &c).unwrap();
        assert!((report.removed - 1.2).abs() < 1e-9, "{report:?}");
        assert!(out.contains("
G1 X50 Y0
"), "letzte Bewegung ohne E: {out}");
        assert!(out.contains("G1 X38 Y0 E.8"), "vorletzte Bewegung bis X38 mit 80 % E: {out}");
        assert!((extruded(text) - extruded(&out) - 1.2).abs() < 1e-6);
    }

    #[test]
    fn unsafe_gcode_is_refused_with_a_reason_and_arcs_are_left_alone() {
        assert!(apply(&BASE.replace("M83", "M82"), &on(&["External perimeter"])).unwrap_err().contains("relative Extrusion"));
        assert!(apply(&BASE.replace("G90", "G91"), &on(&["External perimeter"])).unwrap_err().contains("absolute Koordinaten"));
        let arc = BASE.replace("G1 X30 Y0 E1\n", "G3 X30 Y10 I0 J5 E1\n");
        let (out, report) = apply(&arc, &on(&["External perimeter"])).unwrap();
        assert_eq!((report.paths, report.skipped_arcs), (0, 1));
        assert!(out.contains("G3 X30 Y10 I0 J5 E1"));
    }
}
