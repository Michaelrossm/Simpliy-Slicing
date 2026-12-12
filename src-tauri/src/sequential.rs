//! Kollisionsprüfung für „Objekte nacheinander drucken“ (complete_objects) nach dem Slicen.
//!
//! Es werden nur Werte verwendet, die die Engine selbst in den G-Code schreibt: die Footprints der Objekte (`objects_info`),
//! der Räumungsradius und die Räumungshöhe des Druckers (`extruder_clearance_*`), die tatsächlich gedruckten Höhen je Objekt und
//! die **tatsächlich gedruckten Bahnen** je Objekt (Extrusionsbewegungen zwischen den `M486`-Markierungen, auch Bögen, mit halber
//! Linienbreite; dadurch sind Brim, Stützen und Maßkorrekturen wie `xy_size_compensation` erfasst, nicht nur der Netz-Umriss).
//! Werkzeugversatz (`extruder_offset`): Prusa rechnet den Versatz in die Koordinaten des G-Codes (Bettposition = G-Code-Position + Versatz);
//! die Bahnen werden entsprechend zurückgerechnet. Liegen die zurückgerechneten Bahnen unplausibel weit vom Footprint des Objekts, wird für
//! dieses Objekt nur der Footprint geprüft (keine Scheinsicherheit durch geratene Versätze).
//! Regeln wie bei Prusa: Der Abstand der Footprints muss mindestens dem Räumungsradius entsprechen; alle Objekte außer dem zuletzt
//! gedruckten dürfen nicht höher sein als die Räumungshöhe. Fehlt ein Wert, wird nichts geraten und nicht geprüft.

use serde_json::Value;

type Point = (f64, f64);

fn hull(mut points: Vec<Point>) -> Vec<Point> {
    points.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    points.dedup();
    if points.len() < 3 {
        return points;
    }
    let cross = |o: Point, a: Point, b: Point| (a.0 - o.0) * (b.1 - o.1) - (a.1 - o.1) * (b.0 - o.0);
    let mut lower: Vec<Point> = Vec::new();
    for &p in &points {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], p) <= 0.0 {
            lower.pop();
        }
        lower.push(p);
    }
    let mut upper: Vec<Point> = Vec::new();
    for &p in points.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], p) <= 0.0 {
            upper.pop();
        }
        upper.push(p);
    }
    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

fn point_segment(p: Point, a: Point, b: Point) -> f64 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let length2 = dx * dx + dy * dy;
    let t = if length2 == 0.0 { 0.0 } else { (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / length2).clamp(0.0, 1.0) };
    ((p.0 - (a.0 + t * dx)).powi(2) + (p.1 - (a.1 + t * dy)).powi(2)).sqrt()
}

fn segments_cross(a: Point, b: Point, c: Point, d: Point) -> bool {
    let side = |p: Point, q: Point, r: Point| (q.0 - p.0) * (r.1 - p.1) - (q.1 - p.1) * (r.0 - p.0);
    side(a, b, c) * side(a, b, d) < 0.0 && side(c, d, a) * side(c, d, b) < 0.0
}

fn inside(p: Point, polygon: &[Point]) -> bool {
    let mut odd = false;
    for i in 0..polygon.len() {
        let (a, b) = (polygon[i], polygon[(i + 1) % polygon.len()]);
        if (a.1 > p.1) != (b.1 > p.1) && p.0 < (b.0 - a.0) * (p.1 - a.1) / (b.1 - a.1) + a.0 {
            odd = !odd;
        }
    }
    odd
}

/// Kürzester Abstand zweier Footprints (0 bei Überlappung).
pub fn distance(a: &[Point], b: &[Point]) -> f64 {
    let (a, b) = (hull(a.to_vec()), hull(b.to_vec()));
    if a.is_empty() || b.is_empty() {
        return f64::INFINITY;
    }
    let edges = |p: &[Point]| (0..p.len()).map(|i| (p[i], p[(i + 1) % p.len()])).collect::<Vec<_>>();
    let (ea, eb) = (edges(&a), edges(&b));
    if ea.iter().any(|&(p, q)| eb.iter().any(|&(r, s)| segments_cross(p, q, r, s))) || inside(a[0], &b) || inside(b[0], &a) {
        return 0.0;
    }
    let mut best = f64::INFINITY;
    for &p in &a {
        for &(r, s) in &eb {
            best = best.min(point_segment(p, r, s));
        }
    }
    for &p in &b {
        for &(r, s) in &ea {
            best = best.min(point_segment(p, r, s));
        }
    }
    best
}

/// Die Engine kennzeichnet Objekte je nach `gcode_label_objects` mit `M486` (firmware) oder mit Kommentaren (`; printing object NAME id:N copy K`,
/// octoprint). Die Zonen-Nachbearbeitung braucht die Kommentare; die Auswertung hier rechnet sie in gleichwertige `M486`-Marken um.
fn with_m486(text: &str) -> std::borrow::Cow<'_, str> {
    if text.contains("
M486 S") || !text.contains("; printing object ") {
        return std::borrow::Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len() + 1024);
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("; printing object ") {
            if let Some(at) = rest.rfind(" id:") {
                let id: String = rest[at + 4..].chars().take_while(|c| c.is_ascii_digit()).collect();
                if !id.is_empty() {
                    out.push_str(&format!("M486 S{id} A\"{}\"
M486 S{id}
", &rest[..at]));
                    continue;
                }
            }
        } else if line.starts_with("; stop printing object ") {
            out.push_str("M486 S-1
");
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    std::borrow::Cow::Owned(out)
}

fn config_number(text: &str, key: &str) -> Option<f64> {
    let marker = format!("\n; {key} = ");
    let start = text.rfind(&marker)? + marker.len();
    text[start..].lines().next()?.trim().parse().ok()
}

fn footprints(text: &str) -> Vec<(String, Vec<Point>)> {
    let Some(start) = text.find("; objects_info = ") else { return Vec::new() };
    let Some(line) = text[start + "; objects_info = ".len()..].lines().next() else { return Vec::new() };
    let Ok(json) = serde_json::from_str::<Value>(line) else { return Vec::new() };
    json["objects"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|o| {
            let name = o["name"].as_str().unwrap_or("Objekt").to_string();
            let points = o["polygon"].as_array().into_iter().flatten().filter_map(|p| Some((p[0].as_f64()?, p[1].as_f64()?))).collect();
            (name, points)
        })
        .collect()
}

/// Höhen der nacheinander gedruckten Objekte: Das Z fällt, wenn das nächste Objekt beginnt.
fn printed_heights(text: &str) -> Vec<f64> {
    let mut heights: Vec<f64> = Vec::new();
    let mut previous = f64::NEG_INFINITY;
    for line in text.lines() {
        let Some(z) = line.strip_prefix(";Z:").and_then(|v| v.trim().parse::<f64>().ok()) else { continue };
        if z < previous - 1e-6 || heights.is_empty() {
            heights.push(z);
        } else if let Some(last) = heights.last_mut() {
            *last = last.max(z);
        }
        previous = z;
    }
    heights
}

/// Tatsächliche Druckreihenfolge der Objekte beim sequentiellen Druck (Namen aus den M486-Markierungen der Engine in der Reihenfolge, in der sie
/// gedruckt werden). Leer ohne sequentiellen Druck oder ohne Markierungen.
pub fn print_order(text: &str) -> Vec<String> {
    let text = &*with_m486(text);
    let on = text.rfind("\n; complete_objects = ").is_some_and(|i| text[i + "\n; complete_objects = ".len()..].starts_with('1'));
    if !on {
        return Vec::new();
    }
    let mut names: std::collections::HashMap<u32, String> = std::collections::HashMap::new();
    let mut order: Vec<String> = Vec::new();
    for line in text.lines() {
        let Some(rest) = line.strip_prefix("M486 S") else { continue };
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        let Ok(index) = digits.parse::<u32>() else { continue };
        let after = rest[digits.len()..].trim();
        if let Some(name) = after.strip_prefix("A\"").and_then(|n| n.strip_suffix('"')) {
            names.insert(index, name.to_string());
        } else if after.is_empty() {
            if let Some(name) = names.get(&index) {
                if order.last() != Some(name) {
                    order.push(name.clone());
                }
            }
        }
    }
    order
}

/// Gedrucktes Objekt: Name, Hülle der Bahnpunkte (Bettkoordinaten), größte Linienbreite.
pub struct Printed {
    pub name: String,
    pub hull: Vec<Point>,
    pub width: f64,
}

pub(crate) fn tool_offsets(text: &str) -> Vec<Point> {
    let Some(start) = text.rfind("\n; extruder_offset = ") else { return Vec::new() };
    let line = text[start + "\n; extruder_offset = ".len()..].lines().next().unwrap_or("");
    line.split(',')
        .filter_map(|item| {
            let (x, y) = item.trim().split_once('x')?;
            Some((x.trim().parse().ok()?, y.trim().parse().ok()?))
        })
        .collect()
}

/// Gedruckte Bahnen je Objekt (Hülle der Extrusionsbewegungen, auch Bögen und relative Positionierung).
pub fn printed_paths(text: &str) -> Vec<Printed> {
    use std::collections::HashMap;
    let text = &*with_m486(text);
    let offsets = tool_offsets(text);
    let mut names: HashMap<u32, String> = HashMap::new();
    let mut paths: HashMap<u32, (Vec<Point>, f64)> = HashMap::new();
    let mut order: Vec<u32> = Vec::new();
    let mut motion = crate::gcode_motion::Motion::default();
    let (mut object, mut width, mut tool) = (None::<u32>, 0.45f64, 0usize);
    // Skirt/Brim steht im G-Code der Engine vor den Objekten, ohne Objektmarkierung; die Punkte werden unten dem nächstgelegenen Objekt zugeordnet
    let (mut brim_active, mut loose, mut loose_width): (bool, Vec<Point>, f64) = (false, Vec::new(), 0.0);
    let reduce = |points: &mut Vec<Point>| {
        if points.len() > 20_000 {
            *points = hull(std::mem::take(points));
        }
    };
    for raw in text.lines() {
        let code = raw.split(';').next().unwrap_or("").trim();
        if code.is_empty() {
            if let Some(w) = raw.strip_prefix(";WIDTH:").and_then(|v| v.trim().parse::<f64>().ok()) {
                width = w;
            }
            if let Some(kind) = raw.strip_prefix(";TYPE:") {
                brim_active = kind.trim() == "Skirt/Brim";
            }
            continue;
        }
        let code = crate::gcode_motion::code(code);
        let command = code.split_whitespace().next().unwrap_or("");
        match command {
            "M486" => {
                let rest = code["M486".len()..].trim();
                let digits: String = rest.trim_start_matches('S').chars().take_while(|c| c.is_ascii_digit() || *c == '-').collect();
                if let Ok(index) = digits.parse::<i64>() {
                    if let Some(position) = rest.find("A\"") {
                        let name = &rest[position + 2..];
                        if index >= 0 { names.insert(index as u32, name.strip_suffix('"').unwrap_or(name).to_string()); }
                    } else if index < 0 {
                        object = None;
                    } else {
                        object = Some(index as u32);
                        if !order.contains(&(index as u32)) { order.push(index as u32); }
                    }
                }
            }
            "G0" | "G1" | "G2" | "G3" | "G90" | "G91" | "G92" | "G28" | "M82" | "M83" => {
                let Some(m) = motion.step(code) else { continue };
                let finite = |p: &[f64; 2]| p[0].is_finite() && p[1].is_finite();
                if m.extruded > 0.0 && !m.rapid && finite(&m.from) && finite(&m.to) {
                    let (ox, oy) = offsets.get(tool).copied().unwrap_or((0.0, 0.0));
                    let bahn = std::iter::once(m.from).chain(m.points()).map(|p| (p[0] + ox, p[1] + oy));
                    if let Some(index) = object {
                        let entry = paths.entry(index).or_insert_with(|| (Vec::new(), 0.0));
                        entry.1 = entry.1.max(width);
                        entry.0.extend(bahn);
                        reduce(&mut entry.0);
                    } else if brim_active {
                        loose_width = loose_width.max(width);
                        loose.extend(bahn);
                    }
                }
            }
            c if c.starts_with('T') && c.len() > 1 && c[1..].chars().all(|d| d.is_ascii_digit()) => tool = c[1..].parse().unwrap_or(0),
            _ => {}
        }
    }
    // Brim/Skirt: jeder Punkt gehört zum nächstgelegenen Objekt (Prusa rechnet den Brim in die Hülle des Objekts)
    if !loose.is_empty() && !paths.is_empty() {
        let hulls: Vec<(u32, Vec<Point>)> = paths.iter().map(|(index, (points, _))| (*index, hull(points.clone()))).collect();
        // alle Brim-Punkte (keine Hülle: sonst ginge die zum Nachbarn zeigende Seite verloren)
        loose.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        loose.dedup_by(|a, b| (a.0 - b.0).abs() < 0.05 && (a.1 - b.1).abs() < 0.05);
        for point in std::mem::take(&mut loose) {
            let nearest = hulls.iter().min_by(|a, b| distance(&[point], &a.1).partial_cmp(&distance(&[point], &b.1)).unwrap_or(std::cmp::Ordering::Equal));
            if let Some((index, _)) = nearest {
                if let Some(entry) = paths.get_mut(index) {
                    entry.0.push(point);
                    entry.1 = entry.1.max(loose_width);
                }
            }
        }
    }
    let mut out = Vec::new();
    for index in order {
        if let Some((points, width)) = paths.remove(&index) {
            let name = names.get(&index).cloned().unwrap_or_else(|| format!("Objekt {index}"));
            out.push(Printed { name, hull: hull(points), width });
        }
    }
    out
}

fn mm(value: f64) -> String {
    format!("{:.1}", value).replace('.', ",")
}

/// Ergebnis der Kollisionsprüfung. „Nicht prüfbar“ ist ausdrücklich kein Bestehen.
#[derive(Debug, PartialEq)]
pub enum Outcome {
    /// Kein sequentieller Druck oder alle Prüfungen bestanden.
    Passed,
    Collision(String),
    /// Nötige Engine-Werte fehlen; die Prüfung konnte nicht vollständig laufen.
    Unverifiable(String),
}

/// `Err(Meldung)` bei Kollision und wenn die Prüfung mangels Engine-Werten nicht vollständig möglich war; `Ok` nur nach bestandener Prüfung
/// oder ohne sequentiellen Druck.
pub fn check(text: &str) -> Result<(), String> {
    match assess(text) {
        Outcome::Passed => Ok(()),
        Outcome::Collision(message) | Outcome::Unverifiable(message) => Err(message),
    }
}

pub fn assess(text: &str) -> Outcome {
    let on = text.rfind("\n; complete_objects = ").is_some_and(|i| text[i + "\n; complete_objects = ".len()..].starts_with('1'));
    if !on {
        return Outcome::Passed;
    }
    let mut problems: Vec<String> = Vec::new();
    let objects = footprints(text);
    let parts = printed_heights(text).len();
    let several = objects.len() > 1 || parts > 1;
    let mut missing: Vec<&str> = Vec::new();
    if objects.is_empty() && parts > 1 {
        missing.push("Objekt-Footprints (objects_info)");
    }
    if several && config_number(text, "extruder_clearance_radius").is_none() {
        missing.push("Räumungsradius (extruder_clearance_radius)");
    }
    if several && config_number(text, "extruder_clearance_height").is_none() {
        missing.push("Räumungshöhe (extruder_clearance_height)");
    }
    if !missing.is_empty() {
        return Outcome::Unverifiable(format!(
            "Sequentieller Druck nicht prüfbar – der G-Code wurde nicht übernommen. Im G-Code der Engine fehlt: {}. Ohne diese Werte kann eine Kollision des Druckkopfs nicht ausgeschlossen werden.",
            missing.join(", ")
        ));
    }
    if let Some(radius) = config_number(text, "extruder_clearance_radius") {
        for i in 0..objects.len() {
            for j in i + 1..objects.len() {
                let gap = distance(&objects[i].1, &objects[j].1);
                if gap + 1e-6 < radius {
                    problems.push(format!(
                        "„{}“ und „{}“ sind nur {} mm voneinander entfernt, der Räumungsradius des Druckers beträgt {} mm: Der Druckkopf würde das fertige Bauteil streifen.",
                        objects[i].0, objects[j].0, mm(gap), mm(radius)
                    ));
                }
            }
        }
    }
    if let Some(radius) = config_number(text, "extruder_clearance_radius") {
        // Tatsächlich gedruckte Bahnen (Brim, Stützen, Maßkorrektur, Werkzeugversatz). Je Objekt nur, wenn sie zum Footprint passen.
        let printed: Vec<Printed> = printed_paths(text).into_iter().filter(|p| objects.iter().any(|(name, polygon)| name == &p.name && distance(&p.hull, polygon) < 15.0 + p.width)).collect();
        for i in 0..printed.len() {
            for j in i + 1..printed.len() {
                let gap = distance(&printed[i].hull, &printed[j].hull) - (printed[i].width + printed[j].width) / 2.0;
                let by_footprint = objects.iter().find(|o| o.0 == printed[i].name).zip(objects.iter().find(|o| o.0 == printed[j].name)).map(|(a, b)| distance(&a.1, &b.1));
                // schon als Footprint-Verstoß gemeldet: nicht doppelt
                if gap + 1e-6 < radius && by_footprint.is_none_or(|f| f + 1e-6 >= radius) {
                    problems.push(format!(
                        "Die gedruckten Bahnen von „{}“ und „{}“ (mit Brim, Stützen und Maßkorrektur) sind nur {} mm voneinander entfernt, der Räumungsradius des Druckers beträgt {} mm.",
                        printed[i].name, printed[j].name, mm(gap), mm(radius)
                    ));
                }
            }
        }
    }
    if let Some(limit) = config_number(text, "extruder_clearance_height") {
        let heights = printed_heights(text);
        if heights.len() > 1 {
            for (index, height) in heights[..heights.len() - 1].iter().enumerate() {
                if *height > limit + 1e-6 {
                    problems.push(format!(
                        "Das {}. gedruckte Bauteil ist {} mm hoch, die Räumungshöhe des Druckers beträgt {} mm: Nur das zuletzt gedruckte Bauteil darf höher sein, sonst stößt der Druckkopf oder die Düsenhalterung daran.",
                        index + 1, mm(*height), mm(limit)
                    ));
                }
            }
        }
    }
    if problems.is_empty() {
        Outcome::Passed
    } else {
        Outcome::Collision(format!(
            "Sequentieller Druck nicht sicher – der G-Code wurde nicht übernommen. {} Bauteile weiter auseinander stellen, niedriger skalieren oder kontinuierlich drucken. Die Druckkopf-Werte (Räumungsradius/-höhe) stehen im Drucker.",
            problems.join(" ")
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(x: f64, size: f64) -> String {
        format!("[[{x},0],[{},0],[{},{size}],[{x},{size}]]", x + size, x + size)
    }
    fn gcode(complete: u8, radius: f64, height: f64, gap: f64, heights: &[f64]) -> String {
        let mut text = format!("; objects_info = {{\"objects\":[{{\"name\":\"A\",\"polygon\":{}}},{{\"name\":\"B\",\"polygon\":{}}}]}}\n", square(0.0, 30.0), square(30.0 + gap, 30.0));
        for h in heights {
            for z in [0.2, *h] {
                text.push_str(&format!(";Z:{z}\n"));
            }
        }
        text.push_str(&format!("\n; complete_objects = {complete}\n; extruder_clearance_height = {height}\n; extruder_clearance_radius = {radius}\n"));
        text
    }

    #[test]
    fn distance_of_squares() {
        let a = [(0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)];
        let b = [(15.0, 0.0), (25.0, 0.0), (25.0, 10.0), (15.0, 10.0)];
        assert!((distance(&a, &b) - 5.0).abs() < 1e-9);
        let c = [(5.0, 5.0), (20.0, 5.0), (20.0, 20.0), (5.0, 20.0)];
        assert_eq!(distance(&a, &c), 0.0);
        let inner = [(2.0, 2.0), (3.0, 2.0), (3.0, 3.0), (2.0, 3.0)];
        assert_eq!(distance(&a, &inner), 0.0);
    }

    #[test]
    fn corner_distance_is_euclidean_and_the_height_limit_is_inclusive() {
        // Prusa vergrößert beide Hüllen um den halben Räumungsradius (rund): Sie überlappen genau dann, wenn der euklidische Abstand < Radius ist.
        let a = [(0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)];
        let diagonal = [(13.0, 14.0), (23.0, 14.0), (23.0, 24.0), (13.0, 24.0)]; // Ecke gegenüber: dx 3, dy 4 → 5
        assert!((distance(&a, &diagonal) - 5.0).abs() < 1e-9);
        let beside = [(10.0, 20.0), (20.0, 20.0), (20.0, 30.0), (10.0, 30.0)]; // dy 10, x überlappt → 10
        assert!((distance(&a, &beside) - 10.0).abs() < 1e-9);
        // Räumungshöhe: genau gleich hoch ist erlaubt, knapp darüber nicht
        assert!(check(&gcode(1, 20.0, 20.0, 30.0, &[20.0, 30.0])).is_ok());
        assert!(check(&gcode(1, 20.0, 20.0, 30.0, &[20.01, 30.0])).is_err());
    }

    #[test]
    fn octoprint_object_comments_give_the_same_order_and_paths_as_m486() {
        // Zonen-Nachbearbeitung verlangt gcode_label_objects=octoprint; die Prüfung muss dann dasselbe sehen wie bei M486
        let firmware = object_gcode(20.0, 12.0, None, false);
        let octoprint = firmware
            .replace("M486 S0 A\"A\"
M486 S-1
M486 S1 A\"B\"
M486 S-1
", "")
            .replace("M486 S0
", "; printing object A id:0 copy 0
")
            .replace("M486 S1
", "; printing object B id:1 copy 0
")
            .replace("M486 S-1
", "; stop printing object X id:0 copy 0
");
        assert!(!octoprint.contains("M486"));
        let (a, b) = (printed_paths(&firmware), printed_paths(&octoprint));
        assert_eq!(a.len(), 2);
        assert_eq!(a.iter().map(|p| (&p.name, p.width)).collect::<Vec<_>>(), b.iter().map(|p| (&p.name, p.width)).collect::<Vec<_>>());
        assert_eq!(a.iter().map(|p| p.hull.clone()).collect::<Vec<_>>(), b.iter().map(|p| p.hull.clone()).collect::<Vec<_>>());
        let mark = |t: &str| format!("{t}\n; complete_objects = 1\n");
        assert_eq!(print_order(&mark(&octoprint)), print_order(&mark(&firmware)));
        assert_eq!(print_order(&mark(&octoprint)).first().map(String::as_str), Some("A"));
    }

    #[test]
    fn continuous_printing_is_not_checked() {
        assert!(check(&gcode(0, 20.0, 20.0, 1.0, &[50.0, 50.0])).is_ok());
    }

    #[test]
    fn too_close_objects_are_refused_with_the_printer_radius() {
        let error = check(&gcode(1, 20.0, 50.0, 10.0, &[15.0, 15.0])).unwrap_err();
        assert!(error.contains("10,0 mm") && error.contains("20,0 mm") && error.contains("„A“") && error.contains("„B“"), "{error}");
        assert!(check(&gcode(1, 20.0, 50.0, 20.0, &[15.0, 15.0])).is_ok(), "genau der Radius reicht");
    }

    #[test]
    fn only_the_last_printed_object_may_be_taller_than_the_clearance_height() {
        assert!(check(&gcode(1, 20.0, 20.0, 30.0, &[15.0, 30.0])).is_ok());
        let error = check(&gcode(1, 20.0, 20.0, 30.0, &[30.0, 30.0])).unwrap_err();
        assert!(error.contains("30,0 mm") && error.contains("20,0 mm"), "{error}");
    }

    #[test]
    fn print_order_follows_the_markers_and_only_for_sequential_printing() {
        let text = "M486 S0 A\"Teil B\"\nM486 S-1\nM486 S1 A\"Teil A\"\nM486 S-1\nM486 S1\nG1 X1\nM486 S-1\nM486 S0\nG1 X2\nM486 S-1\n\n; complete_objects = 1\n";
        assert_eq!(print_order(text), vec!["Teil A".to_string(), "Teil B".to_string()]);
        assert!(print_order(&text.replace("complete_objects = 1", "complete_objects = 0")).is_empty());
    }

    fn object_gcode(radius: f64, brim: f64, tool_offset: Option<(f64, f64)>, tool: bool) -> String {
        // Zwei Würfel 10 mm: Footprints 0..10 und 40..50 (Abstand 30); Teil B hat einen Brim der Breite `brim` (Bahnen reichen nach links)
        let mut t = String::from("; generated by test\nM83\nG90\n");
        t.push_str("M486 S0 A\"A\"\nM486 S-1\nM486 S1 A\"B\"\nM486 S-1\n");
        t.push_str("; objects_info = {\"objects\":[{\"name\":\"A\",\"polygon\":[[0,0],[10,0],[10,10],[0,10]]},{\"name\":\"B\",\"polygon\":[[40,0],[50,0],[50,10],[40,10]]}]}\n");
        t.push_str(";Z:0.2\n;WIDTH:0.5\nM486 S0\nG1 X0 Y0 F6000\nG1 X10 Y0 E1\nG1 X10 Y10 E1\nG1 X0 Y10 E1\nM486 S-1\n");
        if tool { t.push_str("T1\n"); }
        let left = 40.0 - brim;
        t.push_str(&format!("M486 S1\nG1 X{left} Y0 F6000\nG1 X50 Y0 E1\nG1 X50 Y10 E1\nG1 X{left} Y10 E1\nM486 S-1\n"));
        t.push_str(";Z:5\nM486 S0\nG1 X4 Y5 F6000\nG1 X5 Y5 E1\nM486 S-1\nM486 S1\nG1 X44 Y5 F6000\nG1 X45 Y5 E1\nM486 S-1\n");
        if let Some((ox, oy)) = tool_offset { t.push_str(&format!("\n; extruder_offset = 0x0,{ox}x{oy}\n")); }
        t.push_str(&format!("\n; complete_objects = 1\n; extruder_clearance_height = 50\n; extruder_clearance_radius = {radius}\n"));
        t
    }

    #[test]
    fn printed_paths_include_brim_and_catch_what_the_mesh_outline_misses() {
        // Footprint-Abstand 30 mm; ohne Brim gedruckter Abstand ~29,5 (halbe Linienbreiten) – bei Radius 20 in Ordnung
        assert!(check(&object_gcode(20.0, 0.0, None, false)).is_ok());
        // Brim von 12 mm bei B: gedruckte Bahnen nur noch 18 mm von A entfernt (minus Linienbreite) -> Verstoß bei Radius 20, obwohl die Footprints 30 mm Abstand haben
        let error = check(&object_gcode(20.0, 12.0, None, false)).unwrap_err();
        assert!(error.contains("gedruckten Bahnen") && error.contains("„A“") && error.contains("„B“"), "{error}");
        assert!(check(&object_gcode(15.0, 12.0, None, false)).is_ok(), "bei kleinerem Radius ausreichend");
    }

    #[test]
    fn brim_printed_before_the_objects_without_a_marker_belongs_to_the_nearest_object() {
        // Wie die Engine: Brim in der ersten Schicht ohne M486; Brim von B reicht 12 mm nach links (Footprint-Abstand 30 mm, Radius 20 mm)
        let mut t = String::from("M83
G90
M486 S0 A\"A\"
M486 S-1
M486 S1 A\"B\"
M486 S-1
; objects_info = {\"objects\":[{\"name\":\"A\",\"polygon\":[[0,0],[10,0],[10,10],[0,10]]},{\"name\":\"B\",\"polygon\":[[40,0],[50,0],[50,10],[40,10]]}]}
");
        t.push_str(";Z:0.2
;WIDTH:0.5
;TYPE:Skirt/Brim
G1 X28 Y-2 F6000
G1 X52 Y-2 E1
G1 X52 Y12 E1
G1 X28 Y12 E1
G1 X28 Y-2 E1
");
        t.push_str(";TYPE:Perimeter
M486 S0
G1 X0 Y0 F6000
G1 X10 Y0 E1
G1 X10 Y10 E1
M486 S-1
M486 S1
G1 X40 Y0 F6000
G1 X50 Y0 E1
G1 X50 Y10 E1
M486 S-1
");
        t.push_str("
; complete_objects = 1
; extruder_clearance_height = 50
; extruder_clearance_radius = 20
");
        let printed = printed_paths(&t);
        let left_b = printed.iter().find(|p| p.name == "B").unwrap().hull.iter().map(|p| p.0).fold(f64::MAX, f64::min);
        assert!((left_b - 28.0).abs() < 1e-9, "Brim gehört zu B: {left_b}");
        let error = check(&t).unwrap_err();
        assert!(error.contains("gedruckten Bahnen") && error.contains("„A“") && error.contains("„B“"), "{error}");
        // ohne Brim-Bahnen ist alles in Ordnung
        assert!(check(&t.replace("G1 X52 Y-2 E1", "G1 X52 Y-2").replace("G1 X52 Y12 E1", "G1 X52 Y12").replace("G1 X28 Y12 E1", "G1 X28 Y12").replace("G1 X28 Y-2 E1", "G1 X28 Y-2")).is_ok());
    }

    #[test]
    fn printed_hulls_use_arcs_extruder_offsets_and_absolute_extrusion() {
        let arc = "M83\nG90\nM486 S0 A\"A\"\nM486 S0\nG1 X10 Y0 F100\nG3 X0 Y10 I-10 J0 E1\nM486 S-1\n";
        let printed = printed_paths(arc);
        let max_y = printed[0].hull.iter().map(|p| p.1).fold(f64::MIN, f64::max);
        assert!(max_y > 9.9 && printed[0].hull.iter().any(|p| p.0 < 0.1), "Viertelkreis von (10,0) nach (0,10): {:?}", printed[0].hull);
        let absolute = "M82\nG90\nM486 S0 A\"A\"\nM486 S0\nG92 E0\nG1 X5 Y5 F100\nG1 X10 Y5 E1\nG1 X20 Y5 E1\nG1 X30 Y5 E2\nM486 S-1\n";
        let hull_x: Vec<f64> = printed_paths(absolute)[0].hull.iter().map(|p| p.0).collect();
        assert!(hull_x.iter().cloned().fold(f64::MIN, f64::max) >= 30.0 - 1e-9 && hull_x.iter().cloned().fold(f64::MAX, f64::min) >= 10.0 - 1e-9 - 5.0, "{hull_x:?}");
        // Werkzeugversatz wird addiert
        let offset = "M83\nG90\n; extruder_offset = 0x0,10x5\nM486 S0 A\"A\"\nM486 S0\nT1\nG1 X0 Y0 F100\nG1 X1 Y1 E1\nM486 S-1\n\n; extruder_offset = 0x0,10x5\n";
        let p = printed_paths(offset);
        assert!(p[0].hull.iter().any(|q| (q.0 - 11.0).abs() < 1e-9 && (q.1 - 6.0).abs() < 1e-9), "{:?}", p[0].hull);
        // relative Koordinaten werden ausgewertet statt übergangen
        let rel = printed_paths("M83\nG90\nM486 S0 A\"A\"\nM486 S0\nG1 X10 Y10\nG91\nG1 X5 Y0 E1\n");
        assert!(rel[0].hull.iter().any(|q| (q.0 - 15.0).abs() < 1e-9 && (q.1 - 10.0).abs() < 1e-9), "{:?}", rel[0].hull);
    }

    #[test]
    fn missing_engine_values_are_reported_as_not_verifiable_not_as_passed() {
        // ohne Objekte und ohne mehrere Teile gibt es nichts, womit etwas kollidieren könnte
        assert_eq!(assess("; objects_info = {\"objects\":[]}\n\n; complete_objects = 1\n"), Outcome::Passed);
        // zwei Objekte ohne Räumungsradius: nicht prüfbar, kein Bestehen
        let without = gcode(1, 20.0, 20.0, 30.0, &[15.0, 15.0]).replace("; extruder_clearance_radius = 20\n", "");
        assert!(matches!(assess(&without), Outcome::Unverifiable(m) if m.contains("extruder_clearance_radius")));
        assert!(check(&without).is_err());
        // zwei gedruckte Teile ohne Footprints
        let no_footprints: String = gcode(1, 20.0, 20.0, 30.0, &[15.0, 15.0]).lines().skip(1).map(|l| format!("{l}\n")).collect();
        assert!(matches!(assess(&no_footprints), Outcome::Unverifiable(m) if m.contains("objects_info")));
    }
}
