//! Zugehörigkeit der Bahnen eigener Stützkörper: Kontaktlage oder normales Stützmaterial.
//!
//! Die Engine kennt die Kontaktlage eigener Körper nicht und meldet sie als Füllung oder Wand. Entschieden wird deshalb
//! allein nach der Geometrie, die Simpliy selbst an die Engine übergeben hat (Kontaktquader des Stützenplans): Liegt eine
//! Bahn eines eigenen Stützkörpers in ihrer Schicht in diesen Quadern, ist sie Kontaktlage. Liegt sie nur teilweise darin,
//! ist das nicht eindeutig; sie bleibt normales Stützmaterial und wird gezählt. Bahnbefehle werden hier nie verändert.
use crate::util::FastMap;

type Block = [f64; 6]; // x0, y0, z0, x1, y1, z1 (wie supports::context::Block)

const STEP: f64 = 0.2; // mm zwischen den Proben auf einer Bahn
const TOLERANCE: f64 = 0.02;
const CELL: f64 = 2.0;
/// Ab diesem Anteil der Proben innerhalb der Quader gehört eine Bahn dazu, bis `OUTSIDE` sicher nicht.
const INSIDE: f64 = 0.8;
const OUTSIDE: f64 = 0.2;

#[derive(Default)]
struct Boxes {
    list: Vec<Block>,
    cells: FastMap<(i32, i32), Vec<u32>>,
}

impl Boxes {
    fn new(list: Vec<Block>) -> Self {
        let mut cells: FastMap<(i32, i32), Vec<u32>> = FastMap::default();
        for (at, b) in list.iter().enumerate() {
            for x in cell(b[0] - TOLERANCE)..=cell(b[3] + TOLERANCE) {
                for y in cell(b[1] - TOLERANCE)..=cell(b[4] + TOLERANCE) {
                    cells.entry((x, y)).or_default().push(at as u32);
                }
            }
        }
        Boxes { list, cells }
    }

    fn contains(&self, x: f64, y: f64, z: f64) -> bool {
        self.cells.get(&(cell(x), cell(y))).is_some_and(|list| {
            list.iter().any(|&at| {
                let b = &self.list[at as usize];
                x >= b[0] - TOLERANCE && x <= b[3] + TOLERANCE && y >= b[1] - TOLERANCE && y <= b[4] + TOLERANCE && z > b[2] && z < b[5]
            })
        })
    }
}

fn cell(v: f64) -> i32 {
    (v / CELL).floor() as i32
}

/// Kontaktgeometrie eines eigenen Stützkörpers (Bettkoordinaten).
pub struct Body {
    /// Name des Stützkörpers im Auftrag (steht in der Objektmarke des G-Codes).
    name: String,
    /// Nummer des gestützten Bauteils im Auftrag: Dessen Prozesszonen gelten für die Kontaktlage.
    owner: usize,
    /// Kontaktlagen oben / unten laut Prozess; 0 = keine Kontaktlage gewünscht, nichts wird als solche geführt.
    top_layers: f64,
    bottom_layers: f64,
    /// Kontaktkörper an den Spitzen (und alle übrigen Kontaktquader des Plans).
    heads: Boxes,
    /// Füße auf dem Bauteil. Nur ihre untersten `bottom_layers` Schichten sind Kontaktlage.
    feet: Boxes,
}

impl Body {
    pub fn new(name: String, owner: usize, top_layers: f64, bottom_layers: f64, heads: Vec<Block>, feet: Vec<Block>) -> Self {
        Body { name, owner, top_layers, bottom_layers, heads: Boxes::new(heads), feet: Boxes::new(feet) }
    }

    /// `z`: Schnittebene (Schichtmitte), `layer`: Schichthöhe.
    fn contact(&self, x: f64, y: f64, z: f64, layer: f64) -> bool {
        if self.feet.contains(x, y, z) {
            // Unterhalb der untersten gewünschten Kontaktlagen endet der Fuß.
            return self.bottom_layers >= 1.0 && !self.feet.contains(x, y, z - self.bottom_layers.round() * layer);
        }
        self.top_layers >= 1.0 && self.heads.contains(x, y, z)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Mark {
    pub owner: usize,
    pub contact: bool,
}

#[derive(Default)]
pub struct Marks {
    /// Je Zeile des G-Codes: gesetzt nur für Extrusionsbewegungen eigener Stützkörper.
    pub lines: Vec<Option<Mark>>,
    /// Bahnen, die nur teilweise in der Kontaktgeometrie liegen.
    pub unsure: usize,
}

impl Marks {
    pub fn get(&self, line: usize) -> Option<Mark> {
        self.lines.get(line).copied().flatten()
    }
}

fn word(code: &str, letter: char) -> Option<f64> {
    code.split_whitespace().skip(1).find_map(|w| w.strip_prefix(letter).and_then(|v| v.parse().ok()))
}

/// Proben entlang der Bewegung (Gerade oder Bogen G2/G3 mit I/J).
fn probes(from: (f64, f64), to: (f64, f64), arc: Option<(bool, f64, f64)>) -> Vec<(f64, f64)> {
    if let Some((clockwise, i, j)) = arc {
        let (cx, cy) = (from.0 + i, from.1 + j);
        let radius = i.hypot(j);
        let start = (from.1 - cy).atan2(from.0 - cx);
        let mut sweep = (to.1 - cy).atan2(to.0 - cx) - start;
        let turn = std::f64::consts::TAU;
        if clockwise { while sweep >= -1e-9 { sweep -= turn; } } else { while sweep <= 1e-9 { sweep += turn; } }
        let count = ((radius * sweep.abs()) / STEP).ceil().clamp(2.0, 2000.0) as usize;
        return (0..count).map(|k| { let a = start + sweep * (k as f64 + 0.5) / count as f64; (cx + radius * a.cos(), cy + radius * a.sin()) }).collect();
    }
    let count = ((to.0 - from.0).hypot(to.1 - from.1) / STEP).ceil().clamp(2.0, 2000.0) as usize;
    (0..count).map(|k| { let t = (k as f64 + 0.5) / count as f64; (from.0 + (to.0 - from.0) * t, from.1 + (to.1 - from.1) * t) }).collect()
}

/// Ordnet jede Extrusionsbewegung eigener Stützkörper zu. Der Text bleibt unverändert.
pub fn classify(text: &str, bodies: &[&Body]) -> Marks {
    let mut marks = Marks::default();
    if bodies.is_empty() {
        return marks;
    }
    // Werkzeugversatz: Bettposition = G-Code-Position + Versatz.
    let offsets = crate::sequential::tool_offsets(text);
    let find = |name: &str| bodies.iter().position(|b| b.name == name);
    let mut ids = FastMap::<String, usize>::default(); // RepRapFirmware: M486 S<n> A"Name"
    let (mut body, mut tool) = (None::<usize>, 0usize);
    let (mut x, mut y, mut e_now, mut relative) = (0.0f64, 0.0f64, 0.0f64, false);
    let (mut z, mut layer, mut fresh) = (0.0f64, 0.0f64, false);
    for raw in text.lines() {
        let line = raw.trim_end();
        let mut mark = None;
        if let Some(rest) = line.strip_prefix("; printing object ") {
            body = rest.rfind(" id:").and_then(|at| find(&rest[..at]));
        } else if line.starts_with("; stop printing object") {
            body = None;
        } else if let Some(rest) = line.strip_prefix("M486 ") {
            if let Some(id) = rest.strip_prefix('S').and_then(|s| s.split_whitespace().next()) {
                if let Some(name) = rest.split_once("A\"").and_then(|(_, n)| n.split('"').next()) {
                    if let Some(at) = find(name) { ids.insert(id.to_owned(), at); }
                }
                body = ids.get(id).copied();
            }
        } else if line == ";LAYER_CHANGE" {
            fresh = true;
        } else if let Some(v) = line.strip_prefix(";Z:") {
            z = v.trim().parse().unwrap_or(z);
        } else if let Some(v) = line.strip_prefix(";HEIGHT:") {
            // Die erste Angabe nach dem Schichtwechsel ist die Schichthöhe; spätere gelten einzelnen Bahnen (z. B. Brücken).
            if fresh { layer = v.trim().parse().unwrap_or(layer); fresh = false; }
        } else if line.starts_with("M82") {
            relative = false;
        } else if line.starts_with("M83") {
            relative = true;
        } else {
            let code = line.split(';').next().unwrap_or("").trim();
            let command = code.split_whitespace().next().unwrap_or("");
            if command == "G92" {
                e_now = word(code, 'E').unwrap_or(e_now);
            } else if let Some(t) = code.strip_prefix('T').and_then(|n| n.trim().parse().ok()) {
                tool = t;
            } else if matches!(command, "G0" | "G1" | "G2" | "G3") {
                let (nx, ny) = (word(code, 'X'), word(code, 'Y'));
                let to = (nx.unwrap_or(x), ny.unwrap_or(y));
                let delta = word(code, 'E').map_or(0.0, |e| { let d = if relative { e } else { e - e_now }; if !relative { e_now = e; } d });
                if let Some(at) = body.filter(|_| delta > 0.0 && (nx.is_some() || ny.is_some()) && layer > 0.0) {
                    let arc = matches!(command, "G2" | "G3").then(|| (command == "G2", word(code, 'I').unwrap_or(0.0), word(code, 'J').unwrap_or(0.0)));
                    let (ox, oy) = offsets.get(tool).copied().map_or((0.0, 0.0), |p| (p.0, p.1));
                    let list = probes((x, y), to, arc);
                    let hit = list.iter().filter(|p| bodies[at].contact(p.0 + ox, p.1 + oy, z - layer / 2.0, layer)).count();
                    let share = hit as f64 / list.len() as f64;
                    marks.unsure += usize::from(share > OUTSIDE && share < INSIDE);
                    mark = Some(Mark { owner: bodies[at].owner, contact: share >= INSIDE });
                }
                (x, y) = to;
            }
        }
        marks.lines.push(mark);
    }
    marks
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(top: f64, bottom: f64) -> Body {
        // Kontaktkörper X 0..4, Y 0..4, Z 1,0..1,4; Fuß X 10..14 von Z 2,0 bis 2,8
        Body::new("Simpliy-Stuetze a".into(), 3, top, bottom, vec![[0.0, 0.0, 1.0, 4.0, 4.0, 1.4]], vec![[10.0, 0.0, 2.0, 14.0, 4.0, 2.8]])
    }

    fn marks(body: &Body, text: &str) -> (Vec<(bool, usize)>, usize) {
        let found = classify(text, &[body]);
        (found.lines.iter().flatten().map(|m| (m.contact, m.owner)).collect(), found.unsure)
    }

    fn layer(z: f64, moves: &str) -> String {
        format!(";LAYER_CHANGE\n;Z:{z}\n;HEIGHT:0.2\n; printing object Simpliy-Stuetze a id:1 copy 0\n;HEIGHT:0.4\n{moves}; stop printing object Simpliy-Stuetze a id:1 copy 0\n")
    }

    #[test]
    fn only_paths_inside_the_contact_geometry_in_their_layer_are_contact_whatever_the_role() {
        let moves = ";TYPE:Internal infill\nG1 X0.2 Y1 F9000\nG1 X3.8 Y1 E1\n;TYPE:External perimeter\nG1 X5 Y5 F9000\nG1 X8 Y5 E2\n";
        let text = format!("M83\n{}{}", layer(1.2, moves), layer(2.0, "G1 X0.2 Y1 F9000\nG1 X3.8 Y1 E1\n"));
        assert_eq!(marks(&body(2.0, 0.0), &text).0, vec![(true, 3), (false, 3), (false, 3)]);
        assert_eq!(marks(&body(0.0, 0.0), &text).0.iter().filter(|m| m.0).count(), 0, "ohne gewünschte Kontaktlagen keine Kontaktlage");
    }

    #[test]
    fn partly_inside_is_reported_as_unsure_and_not_relabelled() {
        let text = format!("M83\n{}", layer(1.2, "G1 X2 Y1 F9000\nG1 X6 Y1 E1\n"));
        assert_eq!(marks(&body(2.0, 0.0), &text), (vec![(false, 3)], 1));
    }

    #[test]
    fn foot_contact_is_only_the_lowest_layers() {
        let moves = "G1 X10.2 Y1 F9000\nG1 X13.8 Y1 E1\n";
        let text = format!("M83\n{}{}", layer(2.2, moves), layer(2.4, moves));
        assert_eq!(marks(&body(2.0, 1.0), &text).0.iter().map(|m| m.0).collect::<Vec<_>>(), vec![true, false]);
        assert_eq!(marks(&body(2.0, 2.0), &text).0.iter().map(|m| m.0).collect::<Vec<_>>(), vec![true, true]);
        assert_eq!(marks(&body(2.0, 0.0), &text).0.iter().map(|m| m.0).collect::<Vec<_>>(), vec![false, false]);
    }

    #[test]
    fn absolute_extrusion_arcs_tool_offsets_and_m486_are_understood() {
        // Werkzeug 1 mit Versatz 10|0: G-Code-Position -8 liegt auf dem Bett bei X 2. Bogen um (-8|2), Radius 1.
        let text = "M82\nG92 E0\n;LAYER_CHANGE\n;Z:1.2\n;HEIGHT:0.2\nT1\nM486 S4 A\"Simpliy-Stuetze a\"\nM486 S4\nG1 X-7 Y2 F9000\nG3 X-9 Y2 I-1 J0 E1\nG1 E0.2\nG1 X-9 Y3 E0.2\nM486 S-1\nG1 X-8 Y2 E2\n; extruder_offset = 0x0,10x0\n";
        let found = classify(text, &[&body(1.0, 0.0)]);
        assert_eq!(found.lines.iter().flatten().map(|m| m.contact).collect::<Vec<_>>(), vec![true], "{:?}", found.lines);
    }
}
