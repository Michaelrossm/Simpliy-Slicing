//! Netz vereinfachen: Kanten zusammenziehen, solange die Oberfläche höchstens um die erlaubte Abweichung wandert.
//! Jeder Punkt führt die Ebenen der ursprünglichen Dreiecke mit sich; der neue Punkt darf von keiner davon weiter als
//! die Abweichung entfernt sein. Die Fehlerquadrik bestimmt nur die Reihenfolge und die beste Lage. Offene Ränder und verzweigte Kanten
//! bleiben unverändert, die Form des Netzes (geschlossen, ein Stück) bleibt erhalten.
use crate::mesh::Mesh;
use std::collections::{BinaryHeap, HashMap};

type V = [f64; 3];
/// Symmetrische 4×4-Matrix: aa ab ac ad bb bc bd cc cd dd.
type Quadric = [f64; 10];

const FLIP_LIMIT: f64 = 0.2;

fn sub(a: V, b: V) -> V { [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
fn dot(a: V, b: V) -> f64 { a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
fn cross(a: V, b: V) -> V { [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] }
fn unit(a: V) -> Option<V> {
    let length = dot(a, a).sqrt();
    (length > 1e-12).then(|| [a[0] / length, a[1] / length, a[2] / length])
}

fn plane(n: V, d: f64) -> Quadric {
    let [a, b, c] = n;
    [a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d]
}

fn add(a: &Quadric, b: &Quadric) -> Quadric { std::array::from_fn(|i| a[i] + b[i]) }

fn error(q: &Quadric, [x, y, z]: V) -> f64 {
    let [aa, ab, ac, ad, bb, bc, bd, cc, cd, dd] = *q;
    (aa * x * x + bb * y * y + cc * z * z + 2.0 * (ab * x * y + ac * x * z + bc * y * z + ad * x + bd * y + cd * z) + dd).max(0.0)
}

/// Punkt mit dem kleinsten Fehler, falls eindeutig bestimmt.
fn optimum(q: &Quadric) -> Option<V> {
    let [aa, ab, ac, ad, bb, bc, bd, cc, cd, _] = *q;
    let rows = [[aa, ab, ac], [ab, bb, bc], [ac, bc, cc]];
    let columns = [cross(rows[1], rows[2]), cross(rows[2], rows[0]), cross(rows[0], rows[1])];
    let det = dot(rows[0], columns[0]);
    if det.abs() < 1e-9 { return None; }
    let right = [-ad, -bd, -cd];
    Some(std::array::from_fn(|i| (0..3).map(|k| columns[k][i] * right[k]).sum::<f64>() / det))
}

#[derive(PartialEq)]
struct Candidate { cost: f64, edge: [u32; 2], stamps: [u32; 2], at: V }
impl Eq for Candidate {}
impl Ord for Candidate {
    // Der Haufen liefert das größte Element: kleinste Kosten zuerst, bei Gleichstand fest nach Punktnummern.
    fn cmp(&self, other: &Self) -> std::cmp::Ordering { other.cost.total_cmp(&self.cost).then_with(|| other.edge.cmp(&self.edge)) }
}
impl PartialOrd for Candidate {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> { Some(self.cmp(other)) }
}

struct Work {
    points: Vec<V>,
    quadrics: Vec<Quadric>,
    /// Ursprüngliche Ebenen (Normale und Abstand), gleiche nur einmal.
    planes: Vec<[f64; 4]>,
    /// Je Punkt die Nummern seiner Ebenen, aufsteigend.
    touching: Vec<Vec<u32>>,
    faces: Vec<[u32; 3]>,
    alive: Vec<bool>,
    around: Vec<Vec<u32>>,
    locked: Vec<bool>,
    stamps: Vec<u32>,
}

impl Work {
    fn candidate(&self, a: u32, b: u32, tolerance: f64) -> Option<Candidate> {
        let (i, j) = (a as usize, b as usize);
        if self.locked[i] && self.locked[j] { return None; }
        let q = add(&self.quadrics[i], &self.quadrics[j]);
        let (p, r) = (self.points[i], self.points[j]);
        let middle = [(p[0] + r[0]) / 2.0, (p[1] + r[1]) / 2.0, (p[2] + r[2]) / 2.0];
        let choices: Vec<V> = if self.locked[i] {
            vec![p]
        } else if self.locked[j] {
            vec![r]
        } else {
            // Ein weit entfernter „bester“ Punkt entsteht bei fast parallelen Ebenen und ist unbrauchbar.
            let reach = dot(sub(p, r), sub(p, r));
            optimum(&q).filter(|&o| dot(sub(o, middle), sub(o, middle)) <= reach).into_iter().chain([middle, p, r]).collect()
        };
        let within = |at: V| self.touching[i].iter().chain(&self.touching[j]).all(|&k| {
            let [a, b, c, d] = self.planes[k as usize];
            (a * at[0] + b * at[1] + c * at[2] + d).abs() <= tolerance
        });
        let mut ranked: Vec<(f64, V)> = choices.into_iter().map(|at| (error(&q, at), at)).collect();
        ranked.sort_by(|a, b| a.0.total_cmp(&b.0));
        let (cost, at) = ranked.into_iter().find(|&(_, at)| within(at))?;
        Some(Candidate { cost, edge: [a, b], stamps: [self.stamps[i], self.stamps[j]], at })
    }

    fn neighbours(&self, v: u32) -> Vec<u32> {
        let mut out: Vec<u32> = self.around[v as usize].iter().filter(|&&f| self.alive[f as usize]).flat_map(|&f| self.faces[f as usize]).filter(|&w| w != v).collect();
        out.sort_unstable();
        out.dedup();
        out
    }

    /// Zieht die Kante zusammen, wenn das Netz dabei heil bleibt. Rückgabe: entfernte Dreiecke.
    fn collapse(&mut self, c: &Candidate) -> Option<usize> {
        let [a, b] = c.edge;
        let shared: Vec<u32> = self.around[a as usize].iter().copied().filter(|&f| self.alive[f as usize] && self.faces[f as usize].contains(&b)).collect();
        // Nur eine innere Kante zwischen genau zwei Dreiecken, deren Nachbarschaften sich nur an deren dritten Ecken treffen.
        let (na, nb) = (self.neighbours(a), self.neighbours(b));
        if shared.len() != 2 || na.iter().filter(|w| nb.binary_search(w).is_ok()).count() != 2 { return None; }
        // Ein Tetraeder darf nicht zu zwei deckungsgleichen Dreiecken zusammenfallen.
        if na.len() + nb.len() <= 6 { return None; }
        for &v in &[a, b] {
            for &f in &self.around[v as usize] {
                let face = self.faces[f as usize];
                if !self.alive[f as usize] || shared.contains(&f) { continue; }
                let old: [V; 3] = face.map(|w| self.points[w as usize]);
                let new: [V; 3] = std::array::from_fn(|k| if face[k] == v { c.at } else { old[k] });
                let before = unit(cross(sub(old[1], old[0]), sub(old[2], old[0])));
                let after = unit(cross(sub(new[1], new[0]), sub(new[2], new[0])))?;
                if before.is_some_and(|before| dot(before, after) < FLIP_LIMIT) { return None; }
            }
        }
        let (i, j) = (a as usize, b as usize);
        self.points[i] = c.at;
        self.quadrics[i] = add(&self.quadrics[i], &self.quadrics[j]);
        self.locked[i] |= self.locked[j];
        let more = std::mem::take(&mut self.touching[j]);
        self.touching[i].extend(more);
        self.touching[i].sort_unstable();
        self.touching[i].dedup();
        for &f in &shared { self.alive[f as usize] = false; }
        let moved = std::mem::take(&mut self.around[j]);
        for f in moved {
            if !self.alive[f as usize] { continue; }
            for w in &mut self.faces[f as usize] { if *w == b { *w = a; } }
            self.around[i].push(f);
        }
        let alive = &self.alive;
        self.around[i].retain(|&f| alive[f as usize]);
        self.stamps[i] += 1;
        self.stamps[j] += 1;
        Some(shared.len())
    }
}

/// Vereinfacht das Netz bei höchstens `tolerance` mm Abweichung. Die Lage bleibt unverändert.
pub fn simplify(mesh: &Mesh, tolerance: f64) -> Result<Mesh, String> {
    if !(0.0001..=1.0).contains(&tolerance) { return Err("Abweichung zwischen 0,0001 und 1 mm wählen.".into()); }
    let points: Vec<V> = mesh.vertices.iter().map(|v| v.map(f64::from)).collect();
    let count = points.len();
    let mut work = Work {
        quadrics: vec![[0.0; 10]; count],
        faces: mesh.triangles.clone(),
        alive: vec![true; mesh.triangles.len()],
        around: vec![Vec::new(); count],
        locked: vec![false; count],
        stamps: vec![0; count],
        planes: Vec::new(),
        touching: vec![Vec::new(); count],
        points,
    };
    let mut known: HashMap<[i64; 4], u32> = HashMap::new();
    let mut edges: HashMap<(u32, u32), u32> = HashMap::with_capacity(mesh.triangles.len() * 3 / 2);
    for (f, &[a, b, c]) in mesh.triangles.iter().enumerate() {
        let [p, q, r] = [a, b, c].map(|v| work.points[v as usize]);
        if let Some(n) = unit(cross(sub(q, p), sub(r, p))) {
            let d = -dot(n, p);
            let k = plane(n, d);
            let key = [n[0], n[1], n[2], d].map(|x| (x * 1e5).round() as i64);
            let id = *known.entry(key).or_insert_with(|| { work.planes.push([n[0], n[1], n[2], d]); work.planes.len() as u32 - 1 });
            for v in [a, b, c] {
                work.quadrics[v as usize] = add(&work.quadrics[v as usize], &k);
                if !work.touching[v as usize].contains(&id) { work.touching[v as usize].push(id); }
            }
        }
        for v in [a, b, c] { work.around[v as usize].push(f as u32); }
        for (x, y) in [(a, b), (b, c), (c, a)] { *edges.entry((x.min(y), x.max(y))).or_insert(0) += 1; }
    }
    for (&(a, b), &uses) in &edges {
        if uses != 2 { work.locked[a as usize] = true; work.locked[b as usize] = true; }
    }
    for list in &mut work.touching { list.sort_unstable(); }
    let mut heap: BinaryHeap<Candidate> = edges.keys().filter_map(|&(a, b)| work.candidate(a, b, tolerance)).collect();
    let mut left = work.faces.len();
    while let Some(next) = heap.pop() {
        let [a, b] = next.edge;
        if next.stamps != [work.stamps[a as usize], work.stamps[b as usize]] || left <= 4 { continue; }
        let Some(removed) = work.collapse(&next) else { continue };
        left -= removed;
        for w in work.neighbours(a) {
            if let Some(candidate) = work.candidate(a.min(w), a.max(w), tolerance) { heap.push(candidate); }
        }
    }
    let mut index = vec![u32::MAX; count];
    let mut out = Mesh { vertices: Vec::new(), triangles: Vec::with_capacity(left) };
    for (f, face) in work.faces.iter().enumerate() {
        if !work.alive[f] { continue; }
        out.triangles.push(face.map(|v| {
            if index[v as usize] == u32::MAX {
                index[v as usize] = out.vertices.len() as u32;
                out.vertices.push(work.points[v as usize].map(|x| x as f32));
            }
            index[v as usize]
        }));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Geschlossener Würfel 10 mm, jede Seite in `n` × `n` Felder geteilt.
    fn cube(n: u32) -> Mesh {
        let mut index: HashMap<[u32; 3], u32> = HashMap::new();
        let mut mesh = Mesh { vertices: Vec::new(), triangles: Vec::new() };
        let mut point = |grid: [u32; 3], mesh: &mut Mesh| *index.entry(grid).or_insert_with(|| {
            mesh.vertices.push(grid.map(|g| g as f32 * 10.0 / n as f32));
            mesh.vertices.len() as u32 - 1
        });
        for axis in 0..3 {
            for side in [0, n] {
                for u in 0..n {
                    for v in 0..n {
                        let corner = |du: u32, dv: u32| { let mut g = [0; 3]; g[axis] = side; g[(axis + 1) % 3] = u + du; g[(axis + 2) % 3] = v + dv; g };
                        let [a, b, c, d] = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)].map(|g| point(g, &mut mesh));
                        let faces = if side == n { [[a, b, c], [a, c, d]] } else { [[a, c, b], [a, d, c]] };
                        mesh.triangles.extend(faces);
                    }
                }
            }
        }
        mesh
    }

    fn closed(mesh: &Mesh) -> bool {
        let mut edges: HashMap<(u32, u32), i32> = HashMap::new();
        for &[a, b, c] in &mesh.triangles {
            for (x, y) in [(a, b), (b, c), (c, a)] { *edges.entry((x.min(y), x.max(y))).or_insert(0) += if x < y { 1 } else { -1 }; }
        }
        edges.values().all(|&v| v == 0)
    }

    fn volume(mesh: &Mesh) -> f64 {
        mesh.triangles.iter().map(|t| { let [a, b, c] = t.map(|v| mesh.vertices[v as usize].map(f64::from)); dot(a, cross(b, c)) / 6.0 }).sum()
    }

    #[test]
    fn flat_faces_collapse_but_corners_and_volume_stay() {
        let fine = cube(16);
        let small = simplify(&fine, 0.01).unwrap();
        assert!(small.triangles.len() <= fine.triangles.len() / 20, "{} von {}", small.triangles.len(), fine.triangles.len());
        assert!(closed(&small));
        assert!((volume(&small) - 1000.0).abs() < 0.5, "{}", volume(&small));
        for corner in [[0.0, 0.0, 0.0], [10.0, 10.0, 10.0]] {
            assert!(small.vertices.iter().any(|v| v.iter().zip(corner).all(|(a, b): (&f32, f32)| (a - b).abs() < 0.01)), "Ecke {corner:?}");
        }
    }

    #[test]
    fn curved_surfaces_stay_within_the_allowed_deviation() {
        // Kugel aus dem Würfel: alle Punkte auf Radius 20 ziehen.
        let mut ball = cube(32);
        for v in &mut ball.vertices {
            let d = v.map(|x| x - 5.0);
            let length = d.iter().map(|x| x * x).sum::<f32>().sqrt();
            *v = d.map(|x| x * 20.0 / length);
        }
        let small = simplify(&ball, 0.05).unwrap();
        assert!(small.triangles.len() < ball.triangles.len() / 2, "{}", small.triangles.len());
        assert!(closed(&small));
        for t in &small.triangles {
            let [a, b, c] = t.map(|v| small.vertices[v as usize].map(f64::from));
            for p in [a, b, c, [0, 1, 2].map(|k| (a[k] + b[k] + c[k]) / 3.0)] {
                let off = (dot(p, p).sqrt() - 20.0).abs();
                assert!(off < 0.08, "Abweichung {off}");
            }
        }
    }

    #[test]
    fn open_borders_are_kept() {
        let mut open = cube(8);
        open.triangles.truncate(open.triangles.len() - 8 * 8 * 2);
        let border = |mesh: &Mesh| {
            let mut edges: HashMap<(u32, u32), u32> = HashMap::new();
            for &[a, b, c] in &mesh.triangles {
                for (x, y) in [(a, b), (b, c), (c, a)] { *edges.entry((x.min(y), x.max(y))).or_insert(0) += 1; }
            }
            edges.values().filter(|&&n| n == 1).count()
        };
        assert_eq!(border(&simplify(&open, 0.01).unwrap()), border(&open));
        assert!(simplify(&open, 5.0).is_err());
    }
}
