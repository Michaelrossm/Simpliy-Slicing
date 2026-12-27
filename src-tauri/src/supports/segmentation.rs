//! Zusammenhaengende Flaechen eines Netzes trennen, uebertragen aus STEP Surface Cleaner
//! (`mesh/segmentation.py`: Ebenenkerne; `native_step/crease_evidence.py`: echte Kante oder grob vernetzte Rundung).
//!
//! 1. Ebenenkerne: ebene Flecken mit scharfem Rand oder deutlich groesser als ihre Nachbarn bleiben fuer sich.
//!    So verschmelzen Fasen und anschliessende Waende nicht mit der Bohrung daneben.
//! 2. Der Rest (Rundungen) waechst nur ueber Kanten, die keine echte Kante sind.
//! 3. Eine grobe Rundung (bis 40 Grad je Stufe) erkennt man daran, dass sie sich auf beiden Seiten gleich weiterkruemmt.
//!
//! Abweichungen vom Original (SSC faengt beides spaeter ueber Zusammenfuehren und Masstoleranzen ab, das es hier nicht gibt):
//! Fehlt jeder ebene Nachbar als Beleg, gilt wie bisher in Simpliy alles ueber 35 Grad als Kante. Der letzte Streifen eines
//! offenen Bogens bleibt beim Bogen.
use crate::util::FastMap;

/// Bis zu diesem Winkel (Grad) ist eine Kante immer glatt (SSC: Vorgabe der Segmentierung).
const SMOOTH_DEG: f64 = 18.0;
/// Darueber ist sie immer eine Kante.
const SHARP_DEG: f64 = 40.0;
/// Ohne Beleg durch einen ebenen Nachbarn: Kante ab diesem Winkel.
const UNSUPPORTED_DEG: f64 = 35.0;
/// Fast komplanar: derselbe Flecken (Ebenenkern).
const FLAT_DEG: f64 = 0.5;
/// Fast komplanar: derselbe Streifen bei der Kantenpruefung.
const STRIP_DEG: f64 = 2.5;

fn root(parent: &mut [u32], mut f: usize) -> usize {
    while parent[f] as usize != f {
        parent[f] = parent[parent[f] as usize];
        f = parent[f] as usize;
    }
    f
}

fn join(parent: &mut [u32], a: usize, b: usize) {
    let (ra, rb) = (root(parent, a), root(parent, b));
    parent[ra.max(rb)] = ra.min(rb) as u32;
}

struct Mesh {
    normals: Vec<[f64; 3]>,
    /// Nachbardreieck je Dreiecksseite, -1 = Rand, Verzweigung oder entartet.
    next: Vec<[i64; 3]>,
}

impl Mesh {
    fn cos(&self, a: usize, b: usize) -> f64 {
        (0..3).map(|k| self.normals[a][k] * self.normals[b][k]).sum::<f64>().clamp(-1.0, 1.0)
    }

    fn turn(&self, a: usize, b: usize) -> f64 {
        self.cos(a, b).acos().to_degrees()
    }

    fn neighbours(&self, f: usize) -> impl Iterator<Item = usize> + '_ {
        self.next[f].iter().filter(|&&n| n >= 0).map(|&n| n as usize)
    }

    /// Kruemmt sich die Flaeche jenseits des ebenen Streifens von `current` gleich weiter?
    fn continues(&self, current: usize, other: usize, turn: f64) -> bool {
        let flat = STRIP_DEG.to_radians().cos();
        let mut queue = vec![current];
        let mut at = 0;
        while at < queue.len() && queue.len() <= 32 {
            let f = queue[at];
            at += 1;
            for n in self.neighbours(f) {
                if n == other || queue.contains(&n) {
                    continue;
                }
                if self.cos(n, current) >= flat {
                    queue.push(n);
                } else {
                    let (local, far) = (self.turn(n, current), self.turn(n, other));
                    if 0.65 * turn < local && local < 1.4 * turn && far > 1.5 * turn {
                        return true;
                    }
                }
            }
        }
        false
    }

    /// Echte Konstruktionskante zwischen zwei Nachbardreiecken?
    fn crease(&self, a: usize, b: usize) -> bool {
        let turn = self.turn(a, b);
        if turn <= SMOOTH_DEG {
            return false;
        }
        if turn > SHARP_DEG {
            return true;
        }
        if self.continues(a, b, turn) && self.continues(b, a, turn) {
            return false;
        }
        let flat = STRIP_DEG.to_radians().cos();
        let supported = [(a, b), (b, a)].iter().any(|&(f, other)| self.neighbours(f).any(|n| n != other && self.cos(n, f) >= flat));
        supported || turn > UNSUPPORTED_DEG
    }
}

/// Kennung der Flaeche je Dreieck. Die Punkte muessen verschweisst sein (gleiche Lage = gleiche Nummer).
pub fn segments(points: &[[f64; 3]], triangles: &[[u32; 3]]) -> Vec<u32> {
    let faces = triangles.len();
    let mut areas = vec![0.0; faces];
    let normals: Vec<[f64; 3]> = triangles
        .iter()
        .enumerate()
        .map(|(f, t)| {
            let [a, b, c] = t.map(|i| points[i as usize]);
            let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            let length = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            areas[f] = length / 2.0;
            if length > 1e-12 { n.map(|x| x / length) } else { [0.0; 3] }
        })
        .collect();
    let mut edges: FastMap<(u32, u32), Vec<u32>> = FastMap::default();
    for (f, t) in triangles.iter().enumerate() {
        if areas[f] <= 5e-13 {
            continue;
        }
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            edges.entry((a.min(b), a.max(b))).or_default().push((f * 3 + k) as u32);
        }
    }
    let mut mesh = Mesh { normals, next: vec![[-1; 3]; faces] };
    let mut pairs: Vec<(usize, usize)> = Vec::with_capacity(edges.len());
    for sides in edges.values().filter(|s| s.len() == 2) {
        let (x, y) = (sides[0] as usize, sides[1] as usize);
        mesh.next[x / 3][x % 3] = (y / 3) as i64;
        mesh.next[y / 3][y % 3] = (x / 3) as i64;
        pairs.push((x / 3, y / 3));
    }
    // Feste Reihenfolge: das Ergebnis darf nicht von der Hashtabelle abhaengen.
    pairs.sort_unstable();

    let mut flat: Vec<u32> = (0..faces as u32).collect();
    let nearly = FLAT_DEG.to_radians().cos();
    for &(a, b) in &pairs {
        if mesh.cos(a, b) >= nearly {
            join(&mut flat, a, b);
        }
    }
    let flat: Vec<usize> = (0..faces).map(|f| root(&mut flat, f)).collect();
    let hard: Vec<bool> = pairs.iter().map(|&(a, b)| mesh.crease(a, b)).collect();

    let mut flat_area = vec![0.0; faces];
    for f in 0..faces {
        flat_area[flat[f]] += areas[f];
    }
    let (mut sharp, mut smooth) = (vec![0u32; faces], vec![0u32; faces]);
    let mut neighbour = vec![0.0f64; faces];
    let mut touches = vec![false; faces];
    // Letzter Streifen eines offenen Bogens: geht glatt in einen etwa gleich grossen Nachbarn ueber.
    let mut tessellated = vec![false; faces];
    for (&(a, b), &hard) in pairs.iter().zip(&hard) {
        let (x, y) = (flat[a], flat[b]);
        if x == y {
            continue;
        }
        for (own, other) in [(x, y), (y, x)] {
            touches[own] = true;
            neighbour[own] = neighbour[own].max(flat_area[other]);
            if hard { sharp[own] += 1 } else { smooth[own] += 1 }
            let ratio = flat_area[other] / flat_area[own].max(1e-30);
            tessellated[own] |= !hard && (0.67..=1.5).contains(&ratio);
        }
    }
    let core: Vec<bool> = (0..faces)
        .map(|f| {
            let p = flat[f];
            !touches[p] || flat_area[p] >= 2.5 * neighbour[p].max(1e-30) || (!tessellated[p] && sharp[p] >= 2 && sharp[p] >= 2 * smooth[p])
        })
        .collect();

    let mut curved: Vec<u32> = (0..faces as u32).collect();
    for (&(a, b), &hard) in pairs.iter().zip(&hard) {
        if !hard && !core[a] && !core[b] {
            join(&mut curved, a, b);
        }
    }
    (0..faces).map(|f| if core[f] { flat[f] as u32 } else { (faces + root(&mut curved, f)) as u32 }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    /// Drehkoerper aus Ringen (Radius, Hoehe) mit `n` Segmenten.
    fn rings(profile: &[(f64, f64)], n: usize) -> (Vec<[f64; 3]>, Vec<[u32; 3]>) {
        let mut points = Vec::new();
        for &(r, z) in profile {
            for i in 0..n {
                let a = TAU * i as f64 / n as f64;
                points.push([r * a.cos(), r * a.sin(), z]);
            }
        }
        let mut triangles = Vec::new();
        for ring in 0..profile.len() - 1 {
            for i in 0..n {
                let (a, b) = ((ring * n + i) as u32, (ring * n + (i + 1) % n) as u32);
                let (c, d) = (a + n as u32, b + n as u32);
                triangles.push([a, b, d]);
                triangles.push([a, d, c]);
            }
        }
        (points, triangles)
    }

    fn kinds_of(labels: &[u32]) -> usize {
        let mut list = labels.to_vec();
        list.sort_unstable();
        list.dedup();
        list.len()
    }

    #[test]
    fn coarse_cylinder_stays_one_surface() {
        // 30 und 36 Grad je Stufe: bisher bzw. nach dem Original je eine Kante, jetzt eine Rundung.
        for n in [10, 12, 16, 48] {
            let (points, triangles) = rings(&[(5.0, 0.0), (5.0, 8.0)], n);
            assert_eq!(kinds_of(&segments(&points, &triangles)), 1, "{n} Segmente");
        }
    }

    #[test]
    fn prism_sides_stay_separate() {
        for n in [4, 6, 8] {
            let (points, triangles) = rings(&[(5.0, 0.0), (5.0, 8.0)], n);
            assert_eq!(kinds_of(&segments(&points, &triangles)), n, "{n} Seiten");
        }
    }

    #[test]
    fn open_arc_keeps_its_end_strips() {
        // Bogen ueber 290 Grad, an beiden Enden durch eine Sehnenwand geschlossen, mit Deckel und Boden.
        let n = 48;
        let outline: Vec<[f64; 2]> = (0..=n).map(|i| { let a = 0.6 + 290f64.to_radians() * i as f64 / n as f64; [20.0 * a.cos(), 20.0 * a.sin()] }).collect();
        let count = outline.len() as u32;
        let mut points: Vec<[f64; 3]> = Vec::new();
        for z in [0.0, 2.0] {
            points.extend(outline.iter().map(|p| [p[0], p[1], z]));
        }
        points.push([0.0, 0.0, 0.0]);
        points.push([0.0, 0.0, 2.0]);
        let mut triangles = Vec::new();
        for i in 0..count {
            let (a, b) = (i, (i + 1) % count);
            triangles.push([a, b, b + count]);
            triangles.push([a, b + count, a + count]);
            triangles.push([2 * count, b, a]);
            triangles.push([2 * count + 1, a + count, b + count]);
        }
        let labels = segments(&points, &triangles);
        let arc: Vec<u32> = (0..n).flat_map(|i| [labels[4 * i], labels[4 * i + 1]]).collect();
        assert_eq!(kinds_of(&arc), 1);
    }

    #[test]
    fn shallow_chamfer_is_cut_off_from_the_bore() {
        // Senkrechte Wand, darueber eine Fase von 30 Grad.
        let (points, triangles) = rings(&[(5.0, 0.0), (5.0, 8.0), (5.0 + 30f64.to_radians().sin(), 8.0 + 30f64.to_radians().cos())], 32);
        let labels = segments(&points, &triangles);
        let (wall, chamfer) = labels.split_at(64);
        assert_eq!(kinds_of(wall), 1);
        assert!(chamfer.iter().all(|l| !wall.contains(l)));
    }
}
