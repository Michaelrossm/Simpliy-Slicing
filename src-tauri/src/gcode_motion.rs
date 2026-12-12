//! Gemeinsame Bewegungsauswertung für die G-Code-Prüfungen (Endkontrolle, Kollisionsprüfung beim sequentiellen Druck).
//! Beachtet G90/G91 (Positionierung absolut/relativ), M82/M83 (Extrusion absolut/relativ), G92 (Position setzen), G28 (Referenzfahrt)
//! und Kreisbögen G2/G3 (Mittelpunkt über I/J oder Radius R). G90/G91 ändern nur X/Y/Z; die Extrusionsart setzen allein M82/M83
//! (wie die Engine sie schreibt). Unbekannte Positionen sind NaN; Aufrufer prüfen dann nichts, statt zu raten.

/// Eine Bewegung: Start- und Endpunkt in XY, Z am Ende, geförderte Länge (positiv = Extrusion), Zwischenpunkte eines Bogens, Vorschub.
pub struct Move {
    pub from: [f64; 2],
    pub to: [f64; 2],
    pub z: f64,
    pub extruded: f64,
    pub arc: Vec<[f64; 2]>,
    pub feed: Option<f64>,
    pub rapid: bool,
}

impl Move {
    /// Alle Punkte der Bahn nach dem Startpunkt (Bogen-Zwischenpunkte und Endpunkt).
    pub fn points(&self) -> impl Iterator<Item = [f64; 2]> + '_ {
        self.arc.iter().copied().chain(std::iter::once(self.to))
    }
}

pub struct Motion {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub e: f64,
    relative_xyz: bool,
    relative_e: bool,
}

impl Default for Motion {
    fn default() -> Self {
        Motion { x: f64::NAN, y: f64::NAN, z: 0.0, e: 0.0, relative_xyz: false, relative_e: false }
    }
}

/// Zahl nach dem Buchstaben (z. B. `X12.5`), Kommentar bereits entfernt.
pub fn word(code: &str, letter: u8) -> Option<f64> {
    code.split_ascii_whitespace().skip(1).find(|w| w.as_bytes().first() == Some(&letter)).and_then(|w| w[1..].parse().ok()).filter(|v: &f64| v.is_finite())
}

/// Befehl ohne Kommentar und ohne Zeilennummer, z. B. `G1 X1 Y2`.
pub fn code(line: &str) -> &str {
    let code = line.split(';').next().unwrap_or("").trim();
    match code.strip_prefix('N') {
        Some(rest) if rest.starts_with(|c: char| c.is_ascii_digit()) => rest.trim_start_matches(|c: char| c.is_ascii_digit()).trim_start(),
        _ => code,
    }
}

impl Motion {
    fn axis(&self, current: f64, value: Option<f64>) -> f64 {
        match value {
            Some(v) if self.relative_xyz => current + v,
            Some(v) => v,
            None => current,
        }
    }

    /// Wertet einen Befehl (ohne Kommentar) aus; Bewegungen werden zurückgegeben.
    pub fn step(&mut self, code: &str) -> Option<Move> {
        let command = code.split_ascii_whitespace().next().unwrap_or("");
        match command {
            "G90" => self.relative_xyz = false,
            "G91" => self.relative_xyz = true,
            "M82" => self.relative_e = false,
            "M83" => self.relative_e = true,
            "G92" => {
                let any = [b'X', b'Y', b'Z', b'E'].iter().any(|l| word(code, *l).is_some());
                if let Some(v) = word(code, b'X') { self.x = v; }
                if let Some(v) = word(code, b'Y') { self.y = v; }
                if let Some(v) = word(code, b'Z') { self.z = v; }
                if let Some(v) = word(code, b'E') { self.e = v; }
                if !any { self.e = 0.0; }
            }
            "G28" => {
                // Referenzfahrt: die Endlage hängt vom Drucker ab, also unbekannt
                let named: Vec<u8> = [b'X', b'Y', b'Z'].into_iter().filter(|l| code.split_ascii_whitespace().skip(1).any(|w| w.as_bytes().first() == Some(l))).collect();
                let all = named.is_empty();
                if all || named.contains(&b'X') { self.x = f64::NAN; }
                if all || named.contains(&b'Y') { self.y = f64::NAN; }
                if all || named.contains(&b'Z') { self.z = f64::NAN; }
            }
            "G0" | "G1" | "G2" | "G3" | "G00" | "G01" | "G02" | "G03" => {
                let kind = command.trim_start_matches('G').trim_start_matches('0');
                let from = [self.x, self.y];
                let to = [self.axis(self.x, word(code, b'X')), self.axis(self.y, word(code, b'Y'))];
                self.z = self.axis(self.z, word(code, b'Z'));
                let extruded = match word(code, b'E') {
                    Some(v) if self.relative_e => { self.e += v; v }
                    Some(v) => { let d = v - self.e; self.e = v; d }
                    None => 0.0,
                };
                let arc = if kind == "2" || kind == "3" { arc_points(from, to, code, kind == "2") } else { Vec::new() };
                self.x = to[0];
                self.y = to[1];
                return Some(Move { from, to, z: self.z, extruded, arc, feed: word(code, b'F'), rapid: kind.is_empty() });
            }
            _ => {}
        }
        None
    }
}

/// Zwischenpunkte eines Bogens alle ~5° (der Bogen kann über Start und Ende hinausragen). Leer, wenn nicht bestimmbar.
fn arc_points(from: [f64; 2], to: [f64; 2], code: &str, clockwise: bool) -> Vec<[f64; 2]> {
    if !(from[0].is_finite() && from[1].is_finite() && to[0].is_finite() && to[1].is_finite()) {
        return Vec::new();
    }
    let center = match (word(code, b'I'), word(code, b'J'), word(code, b'R')) {
        (i, j, _) if i.is_some() || j.is_some() => [from[0] + i.unwrap_or(0.0), from[1] + j.unwrap_or(0.0)],
        (_, _, Some(r)) => {
            // Radiusform: Mittelpunkt auf der Mittelsenkrechten; negatives R = Bogen über 180°
            let (dx, dy) = (to[0] - from[0], to[1] - from[1]);
            let chord = dx.hypot(dy);
            if chord < 1e-9 || chord > 2.0 * r.abs() + 1e-9 {
                return Vec::new();
            }
            let h = (r * r - chord * chord / 4.0).max(0.0).sqrt();
            let side = if clockwise == (r > 0.0) { -1.0 } else { 1.0 };
            [from[0] + dx / 2.0 - side * h * dy / chord, from[1] + dy / 2.0 + side * h * dx / chord]
        }
        _ => return Vec::new(),
    };
    let radius = (from[0] - center[0]).hypot(from[1] - center[1]);
    if radius < 1e-9 {
        return Vec::new();
    }
    let start = (from[1] - center[1]).atan2(from[0] - center[0]);
    let end = (to[1] - center[1]).atan2(to[0] - center[0]);
    let mut sweep = end - start;
    if clockwise && sweep >= 0.0 { sweep -= std::f64::consts::TAU; }
    if !clockwise && sweep <= 0.0 { sweep += std::f64::consts::TAU; }
    let steps = ((sweep.abs() / 0.0873).ceil() as usize).clamp(1, 80);
    (1..steps).map(|k| {
        let a = start + sweep * k as f64 / steps as f64;
        [center[0] + radius * a.cos(), center[1] + radius * a.sin()]
    }).collect()
}

/// Liegt der Punkt in der Fläche (Polygon) oder höchstens `margin` von ihrem Rand entfernt?
pub fn on_area(p: [f64; 2], polygon: &[[f64; 2]], margin: f64) -> bool {
    let n = polygon.len();
    let mut odd = false;
    for i in 0..n {
        let (a, b) = (polygon[i], polygon[(i + 1) % n]);
        if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] {
            odd = !odd;
        }
    }
    odd || (0..n).any(|i| {
        let (a, b) = (polygon[i], polygon[(i + 1) % n]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let l2 = dx * dx + dy * dy;
        let t = if l2 == 0.0 { 0.0 } else { (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2).clamp(0.0, 1.0) };
        (p[0] - a[0] - t * dx).hypot(p[1] - a[1] - t * dy) <= margin
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(text: &str) -> (Motion, Vec<Move>) {
        let mut m = Motion::default();
        let moves = text.lines().filter_map(|l| m.step(code(l))).collect();
        (m, moves)
    }

    #[test]
    fn relative_positioning_and_extrusion_are_followed() {
        let (m, moves) = run("G90\nM83\nG1 X10 Y10 Z0.2\nG91\nG1 X5 Y-2 E1 ; Kommentar\nG1 Z1\nG90\nG1 X0\n");
        assert_eq!(moves[1].to, [15.0, 8.0]);
        assert_eq!(moves[1].extruded, 1.0);
        assert!((moves[2].z - 1.2).abs() < 1e-9);
        assert_eq!([m.x, m.y], [0.0, 8.0]);
        // absolute Extrusion mit G92 und Rückzug
        let (_, moves) = run("M82\nG92 E0\nG1 X1 Y1 E2\nG1 X2 Y1 E1.5\nG92 E10\nG1 X3 Y1 E10.5\n");
        assert_eq!(moves.iter().map(|m| m.extruded).collect::<Vec<_>>(), vec![2.0, -0.5, 0.5]);
        // G92 setzt auch XY; G28 macht die Position unbekannt; Zeilennummern
        let (m, _) = run("G92 X50 Y60\nG91\nG1 X1\n");
        assert_eq!([m.x, m.y], [51.0, 60.0]);
        let (m, _) = run("G1 X5 Y5\nG28 X\nN12 G1 Y7\n");
        assert!(m.x.is_nan() && m.y == 7.0);
    }

    #[test]
    fn arcs_with_center_or_radius_reach_beyond_their_end_points() {
        // Halbkreis gegen den Uhrzeigersinn von (10,0) nach (-10,0) um (0,0): höchster Punkt Y 10
        for arc in ["G3 X-10 Y0 I-10 J0 E1", "G3 X-10 Y0 R10 E1"] {
            let (_, moves) = run(&format!("G1 X10 Y0\n{arc}\n"));
            let top = moves[1].points().map(|p| p[1]).fold(f64::MIN, f64::max);
            assert!((top - 10.0).abs() < 0.1, "{arc}: {top}");
        }
        // Viertelkreis mit Radius: Mittelpunkt (0,0), Bogen bleibt auf dem Kreis
        let (_, moves) = run("G1 X10 Y0\nG3 X0 Y10 R10 E1\n");
        assert!(moves[1].points().all(|p| (p[0].hypot(p[1]) - 10.0).abs() < 1e-6) && moves[1].arc.len() > 5);
        // im Uhrzeigersinn: unten herum
        let (_, moves) = run("G1 X10 Y0\nG2 X-10 Y0 I-10 J0 E1\n");
        assert!(moves[1].points().map(|p| p[1]).fold(f64::MAX, f64::min) < -9.9);
    }

    #[test]
    fn area_uses_the_real_shape_not_its_bounding_box() {
        // runde Fläche Radius 100 um (0,0)
        let circle: Vec<[f64; 2]> = (0..64).map(|k| { let a = k as f64 * std::f64::consts::TAU / 64.0; [100.0 * a.cos(), 100.0 * a.sin()] }).collect();
        assert!(on_area([0.0, 0.0], &circle, 1.0));
        assert!(on_area([99.0, 0.0], &circle, 1.0));
        assert!(!on_area([90.0, 90.0], &circle, 1.0), "Ecke des umschließenden Rechtecks liegt außerhalb");
        assert!(on_area([100.5, 0.0], &circle, 1.0), "innerhalb der Toleranz");
    }
}
