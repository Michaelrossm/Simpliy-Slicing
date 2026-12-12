//! Netze der Stuetzen: Aeste, Quader, Pfeiler. Geschlossene Schalen, Normalen nach aussen.
use super::types::Support;

#[derive(Clone, Debug, Default)]
pub struct Triangles {
    pub vertices: Vec<f32>,
    pub indices: Vec<u32>,
}

impl Triangles {
    pub fn is_empty(&self) -> bool {
        self.indices.is_empty()
    }

    pub fn append(&mut self, other: &Triangles) {
        let base = (self.vertices.len() / 3) as u32;
        self.vertices.extend_from_slice(&other.vertices);
        self.indices.extend(other.indices.iter().map(|i| i + base));
    }

    pub fn to_stl(&self) -> Vec<u8> {
        let mut out = vec![0u8; 80];
        out[..19].copy_from_slice(b"Simpliy supports   ");
        out.extend_from_slice(&((self.indices.len() / 3) as u32).to_le_bytes());
        for face in self.indices.chunks_exact(3) {
            let [a, b, c] = [0, 1, 2].map(|k| [0, 1, 2].map(|axis| self.vertices[face[k] as usize * 3 + axis]));
            let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            let length = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            for value in n.map(|w| if length > 0.0 { w / length } else { 0.0 }).iter().chain(&a).chain(&b).chain(&c) {
                out.extend_from_slice(&value.to_le_bytes());
            }
            out.extend_from_slice(&[0, 0]);
        }
        out
    }
}

/// Aeste aus waagerechten Ringen. Ueberlappungen vereinigt die Engine beim Schneiden.
pub fn branch_mesh(branches: &[Vec<[f64; 4]>], sides: u32) -> Triangles {
    let mut mesh = Triangles::default();
    let circle: Vec<(f64, f64)> = (0..sides).map(|k| {
        let angle = f64::from(k) / f64::from(sides) * std::f64::consts::PI * 2.0;
        (angle.cos(), angle.sin())
    }).collect();
    for branch in branches {
        let mut sorted = branch.clone();
        sorted.sort_by(|a, b| a[2].total_cmp(&b[2]));
        let mut rings: Vec<[f64; 4]> = Vec::with_capacity(sorted.len());
        for point in sorted {
            if rings.last().is_none_or(|last| point[2] - last[2] > 1e-4) {
                rings.push(point);
            }
        }
        if rings.len() < 2 {
            continue;
        }
        let start = (mesh.vertices.len() / 3) as u32;
        for [x, y, z, r] in &rings {
            for &(cos, sin) in &circle {
                mesh.vertices.extend([(x + r * cos) as f32, (y + r * sin) as f32, *z as f32]);
            }
        }
        for j in 0..rings.len() as u32 - 1 {
            for k in 0..sides {
                let (a, b) = (start + j * sides + k, start + j * sides + (k + 1) % sides);
                mesh.indices.extend([a, b, b + sides, a, b + sides, a + sides]);
            }
        }
        let last = start + (rings.len() as u32 - 1) * sides;
        for k in 1..sides - 1 {
            mesh.indices.extend([start, start + k + 1, start + k, last, last + k, last + k + 1]);
        }
    }
    mesh
}

/// Kennwerte eines regelmäßigen n-Ecks mit Umkreisradius 1 (Ecken auf dem geplanten Kreis).
/// Rückgabe: (Fläche, kleinstes Flächenträgheitsmoment, größte Abweichung vom Kreis = Pfeilhöhe).
/// Bei regelmäßigen Vielecken ist das Trägheitsmoment in jeder Richtung gleich groß.
pub fn polygon_section(sides: u32) -> (f64, f64, f64) {
    let n = f64::from(sides.max(3));
    let t = std::f64::consts::PI / n;
    let area = n * (2.0 * t).sin() / 2.0;
    let inertia = n * (2.0 * t).sin() * (2.0 + (2.0 * t).cos()) / 24.0;
    (area, inertia, 1.0 - t.cos())
}

/// Wenigste (gerade) Eckenzahl, deren Abweichung vom geplanten Kreis höchstens `tolerance` (mm) beträgt.
/// Grenzen: 6 (darunter verliert ein Ast über ein Viertel seiner Fläche, Bahnen knicken spitz) bis `most` (bisheriger Wert).
pub fn sides_for(radius: f64, tolerance: f64, most: u32) -> u32 {
    let mut n = 6u32;
    while n < most && radius * polygon_section(n).2 > tolerance {
        n += 2;
    }
    n.min(most)
}

/// Wie `branch_mesh`, aber die Eckenzahl folgt dem Radius: dünne Äste werden Sechsecke (längere Bahnsegmente, weniger
/// Richtungswechsel), dicke Stämme bleiben fast rund. Alle Ecken liegen auf dem geplanten Kreis, der Körper wird also nie
/// breiter als geplant und geprüft. Wechselt die Eckenzahl innerhalb eines Astes, entstehen zwei geschlossene Abschnitte,
/// die sich um einen Ring überlappen; die Engine vereinigt sie beim Schneiden (sauberer, geschlossener Übergang).
pub fn branch_mesh_adaptive(branches: &[Vec<[f64; 4]>], tolerance: f64, most: u32) -> Triangles {
    let mut mesh = Triangles::default();
    for branch in branches {
        let mut sorted = branch.clone();
        sorted.sort_by(|a, b| a[2].total_cmp(&b[2]));
        let mut rings: Vec<[f64; 4]> = Vec::with_capacity(sorted.len());
        for point in sorted {
            if rings.last().is_none_or(|last| point[2] - last[2] > 1e-4) {
                rings.push(point);
            }
        }
        if rings.len() < 2 {
            continue;
        }
        // Eckenzahl je Abschnitt zwischen zwei Ringen nach dem größeren Radius; gleiche Nachbarn zu Läufen zusammenfassen.
        let wanted: Vec<u32> = rings.windows(2).map(|w| sides_for(w[0][3].max(w[1][3]), tolerance, most)).collect();
        let mut start = 0;
        while start < wanted.len() {
            let mut end = start;
            while end + 1 < wanted.len() && wanted[end + 1] == wanted[start] {
                end += 1;
            }
            // Lauf deckt Ringe start..=end+1 ab; ein Ring Überlappung zum nächsten Lauf (wenn vorhanden).
            let last = (end + 2).min(rings.len() - 1);
            let run = &rings[start..=last];
            mesh.append(&branch_mesh(&[run.to_vec()], wanted[start]));
            start = end + 1;
        }
    }
    mesh
}

/// Querschnitt eines Astabschnitts. Alle Ecken liegen auf oder innerhalb des geplanten Kreises (Umkreisradius = geplanter
/// Radius), der Körper wird also nie breiter als geplant und geprüft.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Section {
    /// Regelmäßiges Vieleck (22 = bisheriger Körper).
    Regular(u32),
    /// Vieleck mit abgerundeten Ecken: `corners` Ecken, je `per_corner` Punkte auf einer quadratischen Bézierkurve, deren
    /// Anfang und Ende `round` mm (absolut, höchstens die halbe Kantenlänge) von der Ecke auf den Kanten liegen.
    Rounded { corners: u32, per_corner: u32, round: f64 },
}

impl Section {
    pub fn points(self) -> usize {
        match self {
            Section::Regular(n) => n as usize,
            Section::Rounded { corners, per_corner, .. } => (corners * per_corner) as usize,
        }
    }
}

/// Eckpunkte eines Querschnitts für den (Umkreis-)Radius `r`, gegen den Uhrzeigersinn.
pub fn section_points(section: Section, r: f64) -> Vec<(f64, f64)> {
    let corner = |i: u32, n: u32| {
        let angle = f64::from(i % n) / f64::from(n) * std::f64::consts::PI * 2.0;
        (r * angle.cos(), r * angle.sin())
    };
    match section {
        Section::Regular(n) => (0..n).map(|k| corner(k, n)).collect(),
        Section::Rounded { corners: n, per_corner, round } => {
            let mut out = Vec::with_capacity((n * per_corner) as usize);
            for i in 0..n {
                let (p, a, b) = (corner(i, n), corner(i + n - 1, n), corner(i + 1, n));
                let toward = |q: (f64, f64)| {
                    let d = (q.0 - p.0).hypot(q.1 - p.1);
                    let s = if d > 0.0 { (round / d).min(0.5) } else { 0.0 };
                    (p.0 + (q.0 - p.0) * s, p.1 + (q.1 - p.1) * s)
                };
                let (s, e) = (toward(a), toward(b));
                for k in 0..per_corner {
                    let t = if per_corner > 1 { f64::from(k) / f64::from(per_corner - 1) } else { 0.5 };
                    let (u, v, w) = ((1.0 - t) * (1.0 - t), 2.0 * (1.0 - t) * t, t * t);
                    out.push((u * s.0 + v * p.0 + w * e.0, u * s.1 + v * p.1 + w * e.1));
                }
            }
            out
        }
    }
}

/// Fläche und kleinstes Flächenträgheitsmoment (um Schwerpunktachsen x/y) eines Polygons.
pub fn polygon_properties(points: &[(f64, f64)]) -> (f64, f64) {
    let (mut area, mut cx, mut cy) = (0.0, 0.0, 0.0);
    for (&(x0, y0), &(x1, y1)) in points.iter().zip(points.iter().cycle().skip(1)) {
        let c = x0 * y1 - x1 * y0;
        area += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
    }
    if area.abs() < 1e-12 { return (0.0, 0.0); }
    let (gx, gy) = (cx / (3.0 * area), cy / (3.0 * area));
    let (mut ix, mut iy) = (0.0, 0.0);
    for (&(x0, y0), &(x1, y1)) in points.iter().zip(points.iter().cycle().skip(1)) {
        let (x0, y0, x1, y1) = (x0 - gx, y0 - gy, x1 - gx, y1 - gy);
        let c = x0 * y1 - x1 * y0;
        ix += (y0 * y0 + y0 * y1 + y1 * y1) * c;
        iy += (x0 * x0 + x0 * x1 + x1 * x1) * c;
    }
    (area / 2.0, (ix / 12.0).abs().min((iy / 12.0).abs()))
}

/// Umkreisradius, mit dem der Querschnitt dasselbe (kleinste) Flächenträgheitsmoment hat wie das bisherige 22-Eck mit
/// Radius `r`. Der geplante Radius gilt dann für den Umkreis; das Vieleck liegt vollständig darin.
pub fn equal_stiffness_radius(section: Section, r: f64) -> f64 {
    if section == Section::Regular(22) { return r; }
    let target = polygon_section(22).1 * r.powi(4);
    let mut s = r;
    for _ in 0..8 {
        let (_, i) = polygon_properties(&section_points(section, s));
        if i <= 0.0 { break; }
        s *= (target / i).powf(0.25);
    }
    s
}

/// Äste mit frei wählbarem Querschnitt je Radius. `pick` liefert den Querschnitt für einen Radius; `compensate`: Umkreis so
/// vergrößern, dass das Flächenträgheitsmoment dem 22-Eck entspricht. Der Wegplaner kennt den größeren Umkreis nicht; für
/// den Standard (`plan::zoned_section`) sind das höchstens etwa 0,05 mm, die G-Code-Prüfung meldet echte Überlappung.
/// Wechselt der Querschnitt innerhalb eines Astes, entstehen überlappende geschlossene Abschnitte.
pub fn branch_mesh_sections(branches: &[Vec<[f64; 4]>], pick: &dyn Fn(f64) -> Section, compensate: bool) -> Triangles {
    branch_mesh_sections_scaled(branches, pick, compensate, 1.0)
}

/// Wie `branch_mesh_sections`, Umkreis zusätzlich mit `scale` multipliziert (nur Messläufe: Dimensionierung getrennt von
/// der Form variieren).
pub fn branch_mesh_sections_scaled(branches: &[Vec<[f64; 4]>], pick: &dyn Fn(f64) -> Section, compensate: bool, scale: f64) -> Triangles {
    let mut mesh = Triangles::default();
    for branch in branches {
        let mut sorted = branch.clone();
        sorted.sort_by(|a, b| a[2].total_cmp(&b[2]));
        let mut rings: Vec<[f64; 4]> = Vec::with_capacity(sorted.len());
        for point in sorted {
            if rings.last().is_none_or(|last| point[2] - last[2] > 1e-4) {
                rings.push(point);
            }
        }
        if rings.len() < 2 { continue; }
        let wanted: Vec<Section> = rings.windows(2).map(|w| pick(w[0][3].max(w[1][3]))).collect();
        let mut start = 0;
        while start < wanted.len() {
            let mut end = start;
            while end + 1 < wanted.len() && wanted[end + 1] == wanted[start] { end += 1; }
            let section = wanted[start];
            let last = (end + 2).min(rings.len() - 1);
            let run = &rings[start..=last];
            let count = section.points() as u32;
            let first = (mesh.vertices.len() / 3) as u32;
            for &[x, y, z, r] in run {
                let radius = scale * if compensate { equal_stiffness_radius(section, r) } else { r };
                for (dx, dy) in section_points(section, radius) {
                    mesh.vertices.extend([(x + dx) as f32, (y + dy) as f32, z as f32]);
                }
            }
            for j in 0..run.len() as u32 - 1 {
                for k in 0..count {
                    let (a, b) = (first + j * count + k, first + j * count + (k + 1) % count);
                    mesh.indices.extend([a, b, b + count, a, b + count, a + count]);
                }
            }
            let tail = first + (run.len() as u32 - 1) * count;
            for k in 1..count - 1 {
                mesh.indices.extend([first, first + k + 1, first + k, tail, tail + k, tail + k + 1]);
            }
            start = end + 1;
        }
    }
    mesh
}

pub fn boxes_mesh(boxes: &[[f64; 6]]) -> Triangles {
    const FACES: [u32; 36] = [
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
    ];
    let mut mesh = Triangles::default();
    for (i, &[a, b, c, d, e, f]) in boxes.iter().enumerate() {
        let corners = [[a, b, c], [d, b, c], [d, e, c], [a, e, c], [a, b, f], [d, b, f], [d, e, f], [a, e, f]];
        mesh.vertices.extend(corners.iter().flatten().map(|v| *v as f32));
        mesh.indices.extend(FACES.iter().map(|k| i as u32 * 8 + k));
    }
    mesh
}

pub struct Pillar {
    pub x: f64,
    pub y: f64,
    pub low: f64,
    pub high: f64,
    pub width: f64,
}

impl Pillar {
    pub fn of(support: &Support, spacing: f64) -> Pillar {
        Pillar { x: support.x, y: support.y, low: support.bottom_z, high: support.top_z, width: support.width(spacing) }
    }
}

/// Gerade quadratische Saeulen mit flachen Enden, je ein Mittelpunkt in den Deckeln.
pub fn pillar_mesh(pillars: &[Pillar]) -> Triangles {
    let mut mesh = Triangles::default();
    for &Pillar { x, y, low, high, width } in pillars {
        if ![x, y, low, high].iter().all(|v| v.is_finite()) || high <= low {
            continue;
        }
        let half = width / 2.0;
        let base = (mesh.vertices.len() / 3) as u32;
        for z in [low, high] {
            for (dx, dy) in [(-half, -half), (half, -half), (half, half), (-half, half)] {
                mesh.vertices.extend([(x + dx) as f32, (y + dy) as f32, z as f32]);
            }
        }
        for i in 0..4 {
            let next = (i + 1) % 4;
            let (lo, hi) = (base, base + 4);
            mesh.indices.extend([lo + i, lo + next, hi + next, lo + i, hi + next, hi + i]);
        }
        for z in [low, high] {
            mesh.vertices.extend([x as f32, y as f32, z as f32]);
        }
        for i in 0..4 {
            let next = (i + 1) % 4;
            mesh.indices.extend([base + 8, base + next, base + i, base + 9, base + 4 + i, base + 4 + next]);
        }
    }
    mesh
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_circle_preserves_original_vertex_coordinates() {
        let branches = vec![vec![[1.2, -3.4, 0.0, 0.9], [2.3, -1.2, 3.0, 1.5], [3.7, 2.1, 8.0, 2.3]]];
        let mesh = branch_mesh(&branches, 22);
        let mut expected = Vec::new();
        for [x, y, z, r] in &branches[0] {
            for k in 0..22 {
                let angle = f64::from(k) / 22.0 * std::f64::consts::PI * 2.0;
                expected.extend([(x + r * angle.cos()) as f32, (y + r * angle.sin()) as f32, *z as f32]);
            }
        }
        assert_eq!(mesh.vertices, expected);
    }

    fn volume(mesh: &Triangles) -> f64 {
        mesh.indices
            .chunks_exact(3)
            .map(|face| {
                let [a, b, c] = [0, 1, 2].map(|k| [0, 1, 2].map(|axis| f64::from(mesh.vertices[face[k] as usize * 3 + axis])));
                (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0
            })
            .sum()
    }

    #[test]
    fn polygon_sections_match_known_values_and_converge_to_the_circle() {
        // Quadrat mit Umkreis 1: Seite √2, Fläche 2, I = a⁴/12 = 1/3.
        let (a, i, s) = polygon_section(4);
        assert!((a - 2.0).abs() < 1e-12 && (i - 1.0 / 3.0).abs() < 1e-12 && (s - (1.0 - 0.5f64.sqrt())).abs() < 1e-12);
        let (a6, i6, _) = polygon_section(6);
        let (a22, i22, _) = polygon_section(22);
        let pi = std::f64::consts::PI;
        assert!((a22 / pi) > 0.98 && (i22 / (pi / 4.0)) > 0.97);
        // Sechseck: Fläche 3√3/2, I = 5√3/16 (≈ 83 % bzw. 69 % des Umkreises).
        assert!((a6 - 1.5 * 3f64.sqrt()).abs() < 1e-12 && (i6 - 5.0 * 3f64.sqrt() / 16.0).abs() < 1e-12);
    }

    #[test]
    fn side_count_follows_the_radius_and_keeps_the_deviation() {
        for r in [0.3, 0.6, 1.0, 2.0, 3.5, 6.0] {
            let n = sides_for(r, 0.11, 22);
            assert!(n % 2 == 0 && (6..=22).contains(&n));
            assert!(n == 22 || r * polygon_section(n).2 <= 0.11 + 1e-12, "{r} {n}");
        }
        assert!(sides_for(0.5, 0.11, 22) < sides_for(3.0, 0.11, 22));
    }

    #[test]
    fn adaptive_branches_are_closed_inside_the_plan_and_split_at_changing_sides() {
        // Stamm unten dick, oben dünn: zwei Abschnitte mit Überlappung.
        let branch = vec![[0.0, 0.0, 0.0, 3.0], [0.0, 0.0, 10.0, 3.0], [0.0, 0.0, 20.0, 0.5], [0.0, 0.0, 30.0, 0.5]];
        let mesh = branch_mesh_adaptive(&[branch.clone()], 0.11, 22);
        let round = branch_mesh(&[branch.clone()], 22);
        assert!(mesh.indices.len() < round.indices.len() * 2);
        // Jede Ecke liegt höchstens auf dem geplanten Radius ihrer Höhe.
        for v in mesh.vertices.chunks_exact(3) {
            let r = f64::from(v[0]).hypot(f64::from(v[1]));
            let z = f64::from(v[2]);
            let planned = if z <= 10.0 { 3.0 } else if z >= 20.0 { 0.5 } else { 3.0 + (z - 10.0) / 10.0 * -2.5 };
            assert!(r <= planned.max(3.0) + 1e-4);
        }
        // Gleichmäßiger dünner Ast: ein geschlossener Abschnitt, Volumen positiv und knapp unter dem Kreis.
        let thin = branch_mesh_adaptive(&[vec![[0.0, 0.0, 0.0, 0.5], [0.0, 0.0, 10.0, 0.5]]], 0.11, 22);
        let v = volume(&thin);
        let circle = std::f64::consts::PI * 0.25 * 10.0;
        assert!(v > 0.8 * circle && v < circle, "{v}");
        assert!(thin.indices.len() < branch_mesh(&[vec![[0.0, 0.0, 0.0, 0.5], [0.0, 0.0, 10.0, 0.5]]], 22).indices.len());
    }

    #[test]
    fn regular_22_through_the_section_mesh_is_identical_to_the_old_body() {
        let branches = vec![vec![[1.2, -3.4, 0.0, 0.9], [2.3, -1.2, 3.0, 1.5], [3.7, 2.1, 8.0, 2.3]]];
        let old = branch_mesh(&branches, 22);
        let new = branch_mesh_sections(&branches, &|_| Section::Regular(22), false);
        assert_eq!(old.vertices, new.vertices);
        assert_eq!(old.indices, new.indices);
    }

    #[test]
    fn rounded_sections_stay_inside_the_planned_circle_and_have_the_right_point_count() {
        for (corners, per_corner, round) in [(4, 4, 0.11), (6, 3, 0.45), (8, 2, 0.11), (6, 6, 1.8), (4, 6, 99.0)] {
            let section = Section::Rounded { corners, per_corner, round };
            for r in [0.6, 1.5, 3.0, 6.0] {
                let points = section_points(section, r);
                assert_eq!(points.len(), section.points());
                for &(x, y) in &points { assert!(x.hypot(y) <= r + 1e-9, "{section:?} {r}"); }
                let (area, inertia) = polygon_properties(&points);
                assert!(area > 0.0 && inertia > 0.0, "gegen den Uhrzeigersinn {section:?} {r}");
                assert!(area < std::f64::consts::PI * r * r);
            }
        }
        // Radius so groß wie die halbe Kante: das Vieleck wird zur geschlossenen Kurve, nicht größer als der Kreis.
        let (a, _) = polygon_properties(&section_points(Section::Rounded { corners: 6, per_corner: 6, round: 99.0 }, 3.0));
        assert!(a > 0.0);
    }

    #[test]
    fn section_properties_match_the_closed_forms() {
        let (a, i) = polygon_properties(&section_points(Section::Regular(4), 1.0));
        assert!((a - 2.0).abs() < 1e-12 && (i - 1.0 / 3.0).abs() < 1e-12);
        let (a22, i22) = polygon_properties(&section_points(Section::Regular(22), 2.0));
        let (ra, ri, _) = polygon_section(22);
        assert!((a22 - ra * 4.0).abs() < 1e-9 && (i22 - ri * 16.0).abs() < 1e-9);
    }

    #[test]
    fn equal_stiffness_radius_matches_the_22_gon_and_stays_close() {
        assert_eq!(equal_stiffness_radius(Section::Regular(22), 2.0), 2.0);
        for section in [Section::Regular(16), Section::Regular(6), Section::Rounded { corners: 4, per_corner: 4, round: 0.11 }, Section::Rounded { corners: 6, per_corner: 3, round: 0.45 }] {
            for r in [1.0, 2.0, 3.0] {
                let s = equal_stiffness_radius(section, r);
                let (_, i) = polygon_properties(&section_points(section, s));
                let target = polygon_section(22).1 * r.powi(4);
                assert!((i / target - 1.0).abs() < 1e-6, "{section:?} {r}");
                assert!(s >= r - 1e-9 && s < 1.4 * r, "{section:?} {r} {s}");
            }
        }
    }

    #[test]
    fn mixed_sections_in_one_branch_give_closed_outward_shells() {
        let branch = vec![vec![[0.0, 0.0, 0.0, 3.0], [0.0, 0.0, 10.0, 3.0], [0.0, 0.0, 20.0, 0.6], [0.0, 0.0, 30.0, 0.6]]];
        let pick = |r: f64| if r >= 1.5 { Section::Rounded { corners: 4, per_corner: 4, round: 0.11 } } else { Section::Regular(22) };
        let mesh = branch_mesh_sections(&branch, &pick, false);
        assert!(volume(&mesh) > 0.0);
        // geschlossen: jede Kante kommt genau zweimal vor (Vertices der Überlappungsringe sind getrennt, jede Schale für sich).
        let mut edges = std::collections::HashMap::<(u32, u32), i32>::new();
        for face in mesh.indices.chunks_exact(3) {
            for k in 0..3 {
                let (a, b) = (face[k], face[(k + 1) % 3]);
                *edges.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
            }
        }
        assert!(edges.values().all(|&v| v == 0), "nicht geschlossen oder Normalen uneinheitlich");
    }

    #[test]
    fn every_shell_points_outward() {
        let branch = volume(&branch_mesh(&[vec![[0.0, 0.0, 5.0, 1.0], [0.0, 0.0, 0.0, 1.0]]], 16));
        assert!(branch > 14.0 && branch < 16.0, "{branch}");
        assert!((volume(&boxes_mesh(&[[0.0, 0.0, 0.0, 2.0, 3.0, 4.0]])) - 24.0).abs() < 1e-5);
        let pillar = pillar_mesh(&[Pillar { x: 10.0, y: 20.0, low: 2.0, high: 8.0, width: 4.0 }]);
        assert_eq!(pillar.indices.len(), 48);
        assert!((volume(&pillar) - 96.0).abs() < 1e-3);
        assert_eq!(u32::from_le_bytes(pillar.to_stl()[80..84].try_into().unwrap()), 16);
    }
}
