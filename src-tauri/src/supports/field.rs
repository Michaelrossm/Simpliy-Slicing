//! Hindernisfeld der Wegsuche: Ist ein waagerechter Kreis ueber ein Z-Band frei von Material?
//! Weltkoordinaten, Z oben, Normalen nach aussen.
use crate::util::FastMap;
use std::{
    cell::RefCell,
    rc::Rc,
    sync::atomic::{AtomicU64, Ordering},
};

static NEXT_FIELD: AtomicU64 = AtomicU64::new(1);

thread_local! {
    /// Arbeitsspeicher je Thread, damit mehrere Threads dasselbe Feld lesen koennen.
    static SCRATCH: RefCell<(u64, Scratch)> = RefCell::new((0, Scratch { seen: Vec::new(), stamp: 0, rays: FastMap::default() }));
}

const CELL: f64 = 3.0;
const RAY_CELL: f64 = 0.5; // feineres Raster fuer senkrechte Strahlen
/// Versatz, damit kein Strahl auf einer gemeinsamen Dreieckskante liegt.
pub const NUDGE: [f64; 2] = [1.3e-5, 0.7e-5];

fn cell_of(v: f64) -> i32 {
    (v / CELL).floor() as i32
}

/// Berührt die Grundriss-Projektion des Dreiecks die Rasterzelle? Etwas Reserve, damit an Zellgrenzen nichts verloren geht.
/// Lange schräge Dreiecke lagen sonst in allen Zellen ihres umschließenden Rechtecks und wurden überall mitgeprüft.
fn touches_cell(p: &[f64; 9], ix: i32, iy: i32) -> bool {
    const MARGIN: f64 = 1e-4;
    let half = CELL / 2.0 + MARGIN;
    let (cx, cy) = ((f64::from(ix) + 0.5) * CELL, (f64::from(iy) + 0.5) * CELL);
    let corner = |k: usize| (p[k * 3] - cx, p[k * 3 + 1] - cy);
    (0..3).all(|k| {
        let ((ax, ay), (bx, by)) = (corner(k), corner((k + 1) % 3));
        // Senkrechte auf der Kante als Trennachse.
        let (nx, ny) = (ay - by, bx - ax);
        let reach = half * (nx.abs() + ny.abs());
        let on = [0, 1, 2].map(|c| { let (x, y) = corner(c); x * nx + y * ny });
        on[0].min(on[1]).min(on[2]) <= reach && on[0].max(on[1]).max(on[2]) >= -reach
    })
}

pub struct Solid<'a> {
    pub vertices: &'a [f64],
    pub indices: &'a [u32],
}

struct Post {
    x: f64,
    y: f64,
    half: f64,
    low: f64,
    high: f64,
    round: bool,
}

struct Scratch {
    seen: Vec<u32>,
    stamp: u32,
    rays: FastMap<(i32, i32), Rc<[u32]>>,
}

#[derive(Clone, Copy)]
pub struct PostShape {
    pub x: f64,
    pub y: f64,
    pub half: f64,
    pub low: f64,
    pub high: f64,
    /// Kreis (fremder Ast) statt Quadrat (Pfeiler).
    pub round: bool,
}

pub struct SolidField {
    p: Vec<[f64; 9]>,
    low: Vec<f64>,
    high: Vec<f64>,
    /// Grundriss-Rechteck: x von, x bis, y von, y bis.
    plan: Vec<[f64; 4]>,
    /// Doppelte XY-Flaeche, positiv = zeigt nach oben.
    up: Vec<f64>,
    cells: FastMap<(i32, i32), Vec<u32>>,
    posts: Vec<Post>,
    post_cells: FastMap<(i32, i32), Vec<u32>>,
    id: u64,
}

impl SolidField {
    pub fn new(solids: &[Solid]) -> Self {
        let total = solids.iter().map(|s| s.indices.len() / 3).sum();
        let mut field = SolidField {
            p: Vec::with_capacity(total),
            low: Vec::with_capacity(total),
            high: Vec::with_capacity(total),
            up: Vec::with_capacity(total),
            plan: Vec::with_capacity(total),
            cells: FastMap::default(),
            posts: Vec::new(),
            post_cells: FastMap::default(),
            id: NEXT_FIELD.fetch_add(1, Ordering::Relaxed),
        };
        for solid in solids {
            for face in solid.indices.chunks_exact(3) {
                let mut p = [0.0; 9];
                for k in 0..3 {
                    p[k * 3..k * 3 + 3].copy_from_slice(&solid.vertices[face[k] as usize * 3..face[k] as usize * 3 + 3]);
                }
                let t = field.p.len() as u32;
                field.low.push(p[2].min(p[5]).min(p[8]));
                field.high.push(p[2].max(p[5]).max(p[8]));
                field.plan.push([p[0].min(p[3]).min(p[6]), p[0].max(p[3]).max(p[6]), p[1].min(p[4]).min(p[7]), p[1].max(p[4]).max(p[7])]);
                field.up.push((p[3] - p[0]) * (p[7] - p[1]) - (p[4] - p[1]) * (p[6] - p[0]));
                for ix in cell_of(p[0].min(p[3]).min(p[6]))..=cell_of(p[0].max(p[3]).max(p[6])) {
                    for iy in cell_of(p[1].min(p[4]).min(p[7]))..=cell_of(p[1].max(p[4]).max(p[7])) {
                        if touches_cell(&p, ix, iy) {
                            field.cells.entry((ix, iy)).or_default().push(t);
                        }
                    }
                }
                field.p.push(p);
            }
        }
        field
    }

    pub fn add_post(&mut self, shape: PostShape) {
        let PostShape { x, y, half, low, high, round } = shape;
        let at = self.posts.len() as u32;
        self.posts.push(Post { x, y, half, low, high, round });
        for ix in cell_of(x - half)..=cell_of(x + half) {
            for iy in cell_of(y - half)..=cell_of(y + half) {
                self.post_cells.entry((ix, iy)).or_default().push(at);
            }
        }
    }

    pub(crate) fn triangles(&self) -> &[[f64; 9]] {
        &self.p
    }

    /// Exact set of obstacles in the cells the query may visit.
    pub(crate) fn nearby_posts(&self, x: f64, y: f64, reach: f64) -> Option<Vec<[u64; 6]>> {
        let mut ids = std::collections::HashSet::new();
        for ix in cell_of(x - reach)..=cell_of(x + reach) {
            for iy in cell_of(y - reach)..=cell_of(y + reach) {
                if let Some(list) = self.post_cells.get(&(ix, iy)) {
                    for &id in list {
                        ids.insert(id);
                        if ids.len() > 128 { return None; }
                    }
                }
            }
        }
        let mut posts: Vec<_> = ids.into_iter().map(|id| {
            let p = &self.posts[id as usize];
            [p.x.to_bits(), p.y.to_bits(), p.half.to_bits(), p.low.to_bits(), p.high.to_bits(), u64::from(p.round)]
        }).collect();
        posts.sort_unstable();
        posts.dedup();
        Some(posts)
    }

    /// Arbeitsspeicher dieses Threads fuer dieses Feld (wird bei einem anderen Feld neu angelegt).
    fn with_scratch<R>(&self, work: impl FnOnce(&mut Scratch) -> R) -> R {
        SCRATCH.with(|cell| {
            let mut guard = cell.borrow_mut();
            if guard.0 != self.id || guard.1.seen.len() != self.p.len() {
                *guard = (self.id, Scratch { seen: vec![0; self.p.len()], stamp: 0, rays: FastMap::default() });
            }
            work(&mut guard.1)
        })
    }

    /// Dreiecke, die ein senkrechter Strahl hier treffen kann. Je Feinzelle einmal ausgesiebt.
    fn under_ray(&self, x: f64, y: f64) -> Rc<[u32]> {
        let cell = ((x / RAY_CELL).floor() as i32, (y / RAY_CELL).floor() as i32);
        if let Some(list) = self.with_scratch(|s| s.rays.get(&cell).cloned()) {
            return list;
        }
        let x0 = f64::from(cell.0) * RAY_CELL - 1e-6;
        let y0 = f64::from(cell.1) * RAY_CELL - 1e-6;
        let (x1, y1) = (x0 + RAY_CELL + 2e-6, y0 + RAY_CELL + 2e-6);
        let mut found = Vec::new();
        for &t in self.cells.get(&(cell_of(x), cell_of(y))).map_or(&[][..], Vec::as_slice) {
            if self.up[t as usize].abs() < 1e-9 {
                continue; // senkrechte Waende trifft er nicht
            }
            let p = &self.p[t as usize];
            if p[0].max(p[3]).max(p[6]) < x0 || p[0].min(p[3]).min(p[6]) > x1 {
                continue;
            }
            if p[1].max(p[4]).max(p[7]) < y0 || p[1].min(p[4]).min(p[7]) > y1 {
                continue;
            }
            found.push(t);
        }
        let list: Rc<[u32]> = found.into();
        self.with_scratch(|s| s.rays.insert(cell, Rc::clone(&list)));
        list
    }

    /// Schnitt der senkrechten Linie mit Dreieck t: Hoehe und +1 hinein | -1 hinaus.
    fn hit(&self, t: u32, x: f64, y: f64) -> Option<(f64, i32)> {
        let (p, d) = (&self.p[t as usize], self.up[t as usize]);
        let (rx, ry) = (x - p[0], y - p[1]);
        let u = (rx * (p[7] - p[1]) - ry * (p[6] - p[0])) / d;
        let v = ((p[3] - p[0]) * ry - (p[4] - p[1]) * rx) / d;
        if u < -1e-9 || v < -1e-9 || u + v > 1.0 + 1e-9 {
            return None;
        }
        Some((p[2] + u * (p[5] - p[2]) + v * (p[8] - p[2]), if d < 0.0 { 1 } else { -1 }))
    }

    /// Alle Schnitte, von unten nach oben. Deckungsgleiche Flaechen zweier Koerper zaehlen beide.
    pub fn crossings(&self, x: f64, y: f64) -> Vec<(f64, i32)> {
        let mut hits: Vec<(f64, i32)> = self.under_ray(x, y).iter().filter_map(|&t| self.hit(t, x, y)).collect();
        hits.sort_by(|a, b| a.0.total_cmp(&b.0));
        hits
    }

    pub fn inside(&self, x: f64, y: f64, z: f64) -> bool {
        let (x, y) = (x + NUDGE[0], y + NUDGE[1]);
        let mut depth = 0;
        for &t in self.under_ray(x, y).iter() {
            if let Some((at, sign)) = self.hit(t, x, y) {
                if at < z {
                    depth += sign;
                }
            }
        }
        depth > 0
    }

    /// Hoechste Oberseite unter z, sonst 0 (Druckbett).
    pub fn floor_below(&self, x: f64, y: f64, z: f64) -> f64 {
        let (x, y) = (x + NUDGE[0], y + NUDGE[1]);
        let mut floor = 0.0;
        for &t in self.under_ray(x, y).iter() {
            if let Some((at, sign)) = self.hit(t, x, y) {
                if at < z && sign < 0 && at > floor {
                    floor = at;
                }
            }
        }
        floor
    }

    /// Ist der Kreis im ganzen Band [z0, z1] frei?
    pub fn free(&self, x: f64, y: f64, radius: f64, z0: f64, z1: f64) -> bool {
        let blocked = self.with_scratch(|scratch| {
            scratch.stamp = scratch.stamp.wrapping_add(1);
            if scratch.stamp == 0 {
                scratch.seen.fill(0);
                scratch.stamp = 1;
            }
            for ix in cell_of(x - radius)..=cell_of(x + radius) {
                for iy in cell_of(y - radius)..=cell_of(y + radius) {
                    if !self.posts.is_empty() {
                        if let Some(list) = self.post_cells.get(&(ix, iy)) {
                            if list.iter().any(|&i| self.hits_post(&self.posts[i as usize], x, y, radius, z0, z1)) {
                                return true;
                            }
                        }
                    }
                    let Some(list) = self.cells.get(&(ix, iy)) else { continue };
                    for &t in list {
                        let t = t as usize;
                        if self.high[t] <= z0 || self.low[t] >= z1 || scratch.seen[t] == scratch.stamp {
                            continue;
                        }
                        scratch.seen[t] = scratch.stamp;
                        if self.hits_triangle(t, x, y, radius, z0, z1) {
                            return true;
                        }
                    }
                }
            }
        false
        });
        if blocked {
            return false;
        }
        !self.inside(x, y, (z0 + z1) / 2.0)
    }

    fn hits_post(&self, post: &Post, x: f64, y: f64, radius: f64, z0: f64, z1: f64) -> bool {
        if post.high <= z0 || post.low >= z1 {
            return false;
        }
        let (dx, dy) = ((x - post.x).abs(), (y - post.y).abs());
        let distance = if post.round {
            dx.hypot(dy) - post.half
        } else {
            (dx - post.half).max(0.0).hypot((dy - post.half).max(0.0))
        };
        distance < radius
    }

    fn hits_triangle(&self, t: usize, x: f64, y: f64, radius: f64, z0: f64, z1: f64) -> bool {
        let [x0, x1, y0, y1] = self.plan[t];
        if x0 >= x + radius || x1 <= x - radius || y0 >= y + radius || y1 <= y - radius {
            return false;
        }
        // Auch die nächste Ecke des Rechtecks liegt außerhalb des Kreises: Das Dreieck darin kann ihn nicht treffen.
        let (dx, dy) = ((x0 - x).max(x - x1).max(0.0), (y0 - y).max(y - y1).max(0.0));
        if dx * dx + dy * dy > radius * radius + 1e-9 {
            return false;
        }
        let p = &self.p[t];
        // Ein Dreieck, an zwei Ebenen geschnitten, hat hoechstens fuenf Ecken.
        let mut polygon = [[0.0; 3]; 8];
        for k in 0..3 {
            polygon[k] = [p[k * 3], p[k * 3 + 1], p[k * 3 + 2]];
        }
        let mut count = 3;
        if self.low[t] < z0 {
            (polygon, count) = clip(&polygon[..count], z0, 1.0);
        }
        if self.high[t] > z1 {
            (polygon, count) = clip(&polygon[..count], z1, -1.0);
        }
        if count == 0 {
            return false;
        }
        let (mut positive, mut negative) = (false, false);
        for i in 0..count {
            let (a, b) = (polygon[i], polygon[(i + 1) % count]);
            let (ex, ey, rx, ry) = (b[0] - a[0], b[1] - a[1], x - a[0], y - a[1]);
            let len2 = ex * ex + ey * ey;
            let at = if len2 != 0.0 { ((rx * ex + ry * ey) / len2).clamp(0.0, 1.0) } else { 0.0 };
            if (rx - ex * at).powi(2) + (ry - ey * at).powi(2) < radius * radius {
                return true;
            }
            let side = ex * ry - ey * rx;
            if side > 1e-12 {
                positive = true;
            } else if side < -1e-12 {
                negative = true;
            }
        }
        // Mittelpunkt innerhalb der Flaeche. Eine senkrechte Wand hat keine.
        positive != negative && self.up[t].abs() > 1e-9
    }
}

fn clip(polygon: &[[f64; 3]], z: f64, sign: f64) -> ([[f64; 3]; 8], usize) {
    let mut out = [[0.0; 3]; 8];
    let mut count = 0;
    for i in 0..polygon.len() {
        let (a, b) = (polygon[i], polygon[(i + 1) % polygon.len()]);
        let (da, db) = ((a[2] - z) * sign, (b[2] - z) * sign);
        if da >= 0.0 && count < out.len() {
            out[count] = a;
            count += 1;
        }
        if (da >= 0.0) != (db >= 0.0) && count < out.len() {
            let f = da / (da - db);
            out[count] = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, z];
            count += 1;
        }
    }
    (out, count)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Das engere Raster darf kein Dreieck verlieren: gleiche Antworten wie mit allen Zellen des umschließenden Rechtecks.
    #[test]
    fn tight_cells_answer_like_the_full_bounding_box() {
        let mut seed = 4711u64;
        let mut next = move || { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (seed >> 33) as f64 / (1u64 << 31) as f64 };
        let mut vertices: Vec<f64> = Vec::new();
        for _ in 0..120 {
            // Mal lang und schräg, mal klein, mal genau auf den Rasterlinien.
            let size = if next() < 0.5 { 40.0 } else { 4.0 };
            let (x, y, z) = (next() * 30.0, next() * 30.0, next() * 30.0);
            let snap = next() < 0.3;
            for _ in 0..3 {
                let p = [x + next() * size, y + next() * size, z + next() * size];
                vertices.extend(p.map(|v| if snap { (v / CELL).round() * CELL } else { v }));
            }
        }
        let indices: Vec<u32> = (0..vertices.len() as u32 / 3).collect();
        let tight = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
        let mut full = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
        full.cells.clear();
        for (t, p) in full.p.iter().enumerate() {
            for ix in cell_of(p[0].min(p[3]).min(p[6]))..=cell_of(p[0].max(p[3]).max(p[6])) {
                for iy in cell_of(p[1].min(p[4]).min(p[7]))..=cell_of(p[1].max(p[4]).max(p[7])) {
                    full.cells.entry((ix, iy)).or_default().push(t as u32);
                }
            }
        }
        let count = |f: &SolidField| f.cells.values().map(Vec::len).sum::<usize>();
        assert!(count(&tight) < count(&full));
        let mut blocked = 0;
        for i in 0..4000 {
            let (mut x, mut y) = (next() * 70.0, next() * 70.0);
            if i % 5 == 0 { (x, y) = ((x / CELL).round() * CELL, (y / CELL).round() * CELL); }
            let (r, z0) = (0.2 + next() * 3.0, next() * 60.0);
            let z1 = z0 + 0.2 + next() * 10.0;
            let free = tight.free(x, y, r, z0, z1);
            assert_eq!(free, full.free(x, y, r, z0, z1), "{x} {y} {r} {z0} {z1}");
            assert_eq!(tight.crossings(x, y), full.crossings(x, y));
            blocked += usize::from(!free);
        }
        assert!(blocked > 200 && blocked < 3800);
    }
}
