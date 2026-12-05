//! Hinweis auf ausgelassene Schichten: Hat eine Schicht keinen druckbaren Inhalt (z. B. Wände dünner als die Linienbreite), lässt die Engine sie
//! aus und rechnet ihre Höhe zur nächsten gedruckten Schicht (`;HEIGHT:` wird größer). Simpliy meldet das, statt es erst im Ergebnis sichtbar zu machen.
//!
//! Erkennung: Gruppen aus mindestens 4 aufeinanderfolgenden Schichten gleicher Höhe sind „reguläre“ Höhen (auch Zonen mit anderer Schichthöhe).
//! Eine Schicht, die höher ist als das 1,5-Fache der größten regulären Höhe und nicht zu einer Gruppe von mindestens 3 gleich hohen Schichten
//! gehört, ist eine Sprunghöhe. Übergangsschichten zwischen Zonen bleiben unter dieser Schwelle. Die erste Schicht zählt nicht.

#[derive(Debug, PartialEq)]
pub struct Gaps {
    /// Anzahl der Schichten mit Sprunghöhe.
    pub layers: usize,
    /// Größte Sprunghöhe (mm).
    pub largest: f64,
    /// Größte reguläre Schichthöhe (mm).
    pub usual: f64,
    /// Geschätzte Zahl ausgelassener Schichten.
    pub skipped: usize,
}

pub fn find(text: &str) -> Option<Gaps> {
    // Schichthöhe = erste `;HEIGHT:`-Zeile nach `;LAYER_CHANGE`. Weitere `;HEIGHT:`-Zeilen innerhalb einer Schicht (z. B. Brückenfüllung mit
    // angepasster Linienhöhe) sind keine Schichthöhen.
    let mut heights: Vec<f64> = Vec::new();
    let mut waiting = false;
    for line in text.lines() {
        if line.starts_with(";LAYER_CHANGE") {
            waiting = true;
        } else if waiting {
            if let Some(value) = line.strip_prefix(";HEIGHT:") {
                if let Ok(h) = value.trim().parse() {
                    heights.push(h);
                }
                waiting = false;
            }
        }
    }
    if heights.len() < 6 {
        return None;
    }
    let heights = &heights[1..]; // erste Schicht ausgenommen
    // Gruppen gleicher Höhe
    let mut runs: Vec<(f64, usize, usize)> = Vec::new(); // (Höhe, Beginn, Länge)
    for (i, &h) in heights.iter().enumerate() {
        match runs.last_mut() {
            Some((value, _, length)) if (h - *value).abs() <= 0.003 + 0.01 * *value => *length += 1,
            _ => runs.push((h, i, 1)),
        }
    }
    let usual = runs.iter().filter(|r| r.2 >= 4).map(|r| r.0).fold(0.0f64, f64::max);
    if usual <= 0.0 {
        return None;
    }
    let (mut layers, mut largest, mut skipped) = (0usize, 0.0f64, 0usize);
    for &(height, _, length) in &runs {
        if length < 3 && height > usual * 1.5 {
            layers += length;
            skipped += length * ((height / usual).round().max(2.0) as usize - 1);
            largest = largest.max(height);
        }
    }
    (layers > 0).then_some(Gaps { layers, largest, usual, skipped })
}

/// Meldung für den Nutzer oder `None`, wenn keine Lücken gefunden wurden.
pub fn note(text: &str) -> Option<String> {
    let g = find(text)?;
    // kleine Einzelfälle (eine Stelle, höchstens 3 Schichten) sind bei Rundungen an Polen und Kuppen normal
    if g.layers < 2 && g.skipped <= 3 {
        return None;
    }
    Some(format!(
        "Hinweis: Die Engine hat etwa {} Schichten ohne druckbaren Inhalt ausgelassen ({} Stellen, größte Lücke {:.2} mm bei üblich {:.2} mm Schichthöhe). Häufige Ursache: Wände dünner als die Linienbreite. Abhilfe: Modell größer skalieren oder dicker modellieren, „Dünne Wände erkennen“ (thin_walls) einschalten oder eine kleinere Düse wählen.",
        g.skipped, g.layers, g.largest, g.usual
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gcode(heights: &[f64]) -> String {
        heights.iter().map(|h| format!(";LAYER_CHANGE\n;Z:1\n;HEIGHT:{h}\nG1 X1 Y1 E1\n")).collect()
    }

    #[test]
    fn uniform_layers_and_zone_transitions_are_not_gaps() {
        assert_eq!(find(&gcode(&[0.2, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1])), None);
        // Zone mit anderer Schichthöhe: 0.1 … 0.2 (Übergang) … 0.3
        assert_eq!(find(&gcode(&[0.2, 0.1, 0.1, 0.1, 0.1, 0.2, 0.3, 0.3, 0.3, 0.3, 0.3])), None);
        assert_eq!(find("; ohne Höhen\nG1 X1\n"), None);
        assert_eq!(find(&gcode(&[0.2, 0.7, 0.8, 0.9, 1.0, 1.2])), None, "ohne reguläre Höhe keine Aussage");
    }

    #[test]
    fn isolated_and_consecutive_tall_layers_are_reported() {
        let text = gcode(&[0.2, 0.1, 0.1, 0.1, 0.1, 0.4, 0.1, 0.1, 0.1, 0.1, 1.2, 0.1, 0.1, 0.1, 0.1]);
        let g = find(&text).unwrap();
        assert_eq!((g.layers, g.largest, g.usual), (2, 1.2, 0.1));
        assert_eq!(g.skipped, 3 + 11);
        // Aufeinanderfolgende ausgelassene Schichten mit verschiedenen Höhen (hohle dünne Kugel)
        let ball = gcode(&[3.7, 0.1, 0.1, 0.1, 0.1, 0.7, 0.8, 0.9, 1.0, 1.2, 0.1, 0.1, 0.1, 0.1]);
        let g2 = find(&ball).unwrap();
        assert_eq!((g2.layers, g2.largest), (5, 1.2));
        let note = note(&ball).unwrap();
        assert!(note.contains("thin_walls") && note.contains("1.20 mm") && note.contains("0.10 mm"), "{note}");
    }

    #[test]
    fn bridge_line_heights_inside_a_layer_are_not_layer_heights() {
        // Echter Fund (Linux-Lauf, 20-mm-Würfel): Brückenfüllung schreibt ;HEIGHT:0.507445 mitten in der Schicht
        let mut text = gcode(&[0.2, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]);
        text = text.replacen("G1 X1 Y1 E1
", "G1 X1 Y1 E1
;TYPE:Bridge infill
;WIDTH:0.51
;HEIGHT:0.507445
G1 X2 Y2 E1
", 4);
        assert_eq!(find(&text), None);
        assert_eq!(note(&text), None);
    }

    #[test]
    fn a_single_small_gap_is_not_worth_a_warning() {
        assert_eq!(note(&gcode(&[0.2, 0.1, 0.1, 0.1, 0.1, 0.2, 0.1, 0.1, 0.1, 0.1])), None);
    }
}
