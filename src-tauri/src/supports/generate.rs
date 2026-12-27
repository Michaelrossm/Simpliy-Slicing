//! Stuetzpunkte finden: automatisch im Raster oder an einem angeklickten Punkt.
use super::{
    contact::CONTACT_RADIUS,
    placement::Surface,
    types::{is_body, Settings, Support},
};
use crate::util::{hypot3, FastMap};
use std::{
    f64::consts::PI,
    sync::{Arc, Mutex},
};

const EPS: f64 = 1e-8;
const MAX_RISE: f64 = 2.75; // tan 70 Grad: steilste Unterseite, die noch zum selben Pfeiler gehoert
const SAMPLES: i32 = 4;
const PROBE_STEP: f64 = 0.3; // mm zwischen den Pruefpunkten
const SAME_UNDERSIDE: f64 = 2.6; // mm, so weit weicht dieselbe Unterseite um den Punkt hoechstens ab

struct Face {
    id: usize,
    a: [f64; 3],
    b: [f64; 3],
    c: [f64; 3],
    nz: f64,
    denom: f64,
    min: [f64; 3],
    max: [f64; 3],
    area_xy: f64,
}

impl Face {
    fn height_at(&self, x: f64, y: f64) -> Option<f64> {
        if self.denom.abs() < EPS || x < self.min[0] - EPS || x > self.max[0] + EPS || y < self.min[1] - EPS || y > self.max[1] + EPS {
            return None;
        }
        let (a, b, c) = (&self.a, &self.b, &self.c);
        let (rx, ry) = (x - a[0], y - a[1]);
        let u = (rx * (c[1] - a[1]) - ry * (c[0] - a[0])) / self.denom;
        let v = ((b[0] - a[0]) * ry - (b[1] - a[1]) * rx) / self.denom;
        if u < -1e-7 || v < -1e-7 || u + v > 1.0 + 1e-7 {
            return None;
        }
        Some(a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]))
    }
}

/// Grobe XY-Faecher, sehr grosse Dreiecke gelten ueberall.
struct Lookup {
    pitch: f64,
    buckets: FastMap<(i64, i64), Vec<u32>>,
    spanning: Vec<u32>,
}

impl Lookup {
    fn at(&self, x: f64, y: f64) -> impl Iterator<Item = u32> + '_ {
        let key = ((x / self.pitch).floor() as i64, (y / self.pitch).floor() as i64);
        self.buckets.get(&key).map_or(&[][..], Vec::as_slice).iter().chain(&self.spanning).copied()
    }
}

/// Modell in Bettlage, einmal ausgewertet.
pub struct World {
    pub vertices: Vec<f64>,
    pub indices: Vec<u32>,
    faces: Vec<Face>,
    lookup: Mutex<Option<Arc<Lookup>>>,
}

impl World {
    pub(crate) fn estimated_bytes(&self) -> usize {
        let base = self.vertices.capacity() * std::mem::size_of::<f64>()
            + self.indices.capacity() * std::mem::size_of::<u32>()
            + self.faces.capacity() * std::mem::size_of::<Face>();
        let lookup = self.lookup.lock().unwrap_or_else(|e| e.into_inner());
        base.saturating_add(lookup.as_ref().map_or(0, |index| {
            index.spanning.capacity() * std::mem::size_of::<u32>()
                + index.buckets.capacity() * std::mem::size_of::<((i64, i64), Vec<u32>)>()
                + index.buckets.values().map(|v| v.capacity() * std::mem::size_of::<u32>()).sum::<usize>()
        }))
    }
    pub fn new(vertices: Vec<f64>, indices: Vec<u32>) -> World {
        let mut faces = Vec::with_capacity(indices.len() / 3);
        for (id, face) in indices.chunks_exact(3).enumerate() {
            let [a, b, c] = [0, 1, 2].map(|k| [0, 1, 2].map(|n| vertices[face[k] as usize * 3 + n]));
            let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let (nx, ny, nz) = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
            let norm = hypot3(nx, ny, nz);
            if norm < EPS {
                continue;
            }
            let denom = u[0] * v[1] - u[1] * v[0];
            faces.push(Face {
                id,
                a,
                b,
                c,
                nz: nz / norm,
                denom,
                min: [0, 1, 2].map(|n| a[n].min(b[n]).min(c[n])),
                max: [0, 1, 2].map(|n| a[n].max(b[n]).max(c[n])),
                area_xy: denom.abs() * 0.5,
            });
        }
        World { vertices, indices, faces, lookup: Mutex::new(None) }
    }

    fn lookup(&self, spacing: f64) -> Arc<Lookup> {
        let pitch = (spacing * 2.0).max(2.0);
        let mut cached = self.lookup.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(lookup) = cached.as_ref().filter(|l| l.pitch == pitch) {
            return Arc::clone(lookup);
        }
        let mut buckets: FastMap<(i64, i64), Vec<u32>> = FastMap::default();
        let mut spanning = Vec::new();
        for (at, face) in self.faces.iter().enumerate() {
            if face.area_xy < EPS {
                continue;
            }
            let cell = |v: f64| (v / pitch).floor() as i64;
            let (ax, bx, ay, by) = (cell(face.min[0]), cell(face.max[0]), cell(face.min[1]), cell(face.max[1]));
            if (bx - ax + 1).saturating_mul(by - ay + 1) > 144 {
                spanning.push(at as u32);
                continue;
            }
            for ix in ax..=bx {
                for iy in ay..=by {
                    buckets.entry((ix, iy)).or_default().push(at as u32);
                }
            }
        }
        let lookup = Arc::new(Lookup { pitch, buckets, spanning });
        *cached = Some(Arc::clone(&lookup));
        lookup
    }

    fn faces_at<'a>(&'a self, lookup: &'a Lookup, x: f64, y: f64) -> impl Iterator<Item = &'a Face> + 'a {
        lookup.at(x, y).map(|at| &self.faces[at as usize])
    }
}

/// Jede Stuetze behaelt die Einstellungen, mit denen sie entstand.
pub fn styled(mut support: Support, s: &Settings, area: f64) -> Support {
    let mut style = s.style.as_str();
    if style == "auto" {
        // Gesperrte Formen fallen auf die nächste erlaubte zurück (Reihenfolge Wunsch → Pfeiler → Baum → Mini); sind alle gesperrt, bleibt der Baum.
        let wish = if support.surface_z - support.bottom_z < s.mini_below {
            "mini"
        } else if support.landing.as_deref() == Some("bed") && area >= s.pillar_area {
            "pillar"
        } else {
            "tree"
        };
        let allowed = |name: &str| match name {
            "mini" => s.allow_mini,
            "pillar" => s.allow_pillar,
            // Der Baum bleibt Zwischenform, solange Knotenblech oder Fächer daraus entstehen dürfen; was übrig bleibt, wird in refine zur Säule.
            _ => s.allow_tree || (s.allow_gusset && s.gusset_reach > 0.0) || (s.allow_fan && s.fan_area > 0.0),
        };
        style = [wish, "pillar", "tree", "mini"].into_iter().find(|name| allowed(name)).unwrap_or("tree");
    }
    support.size = None;
    support.shape = None;
    match style {
        "mini" => support.size = Some(s.mini_width),
        "pillar" => support.size = Some(s.spacing),
        _ => support.shape = Some(s.shape().to_map()),
    }
    support.style = Some(style.to_owned());
    support
}

/// „Gemischt“, zweiter Durchgang: Wo es die Geometrie hergibt, ersetzen Knotenblech und Fächer den Baum.
/// Knotenblech: eine Wand steht nah genug, um die Spitze schräg abzufangen (spart den Weg bis unten und Narben auf Oberseiten).
/// Fächer: wenige dicht beieinander liegende Punkte unter einer kleinen Fläche, hoch genug für einen gemeinsamen Stamm.
fn refine(world: &World, lookup: &Lookup, supports: &mut [Support], areas: &[f64], in_bore: &[Option<i64>], s: &Settings) {
    refine_shapes(world, lookup, supports, areas, in_bore, s);
    if !s.allow_tree {
        // Gesperrter Baum: Übrige werden zur Säule (oder Mini, wenn Säulen auch gesperrt sind).
        let instead = if s.allow_pillar { "pillar" } else { "mini" };
        for support in supports.iter_mut().filter(|p| p.style.as_deref() == Some("tree") && p.mixed != Some(true)) {
            *support = styled(support.clone(), &Settings { style: instead.into(), ..s.clone() }, 0.0);
        }
    }
}

fn refine_shapes(world: &World, lookup: &Lookup, supports: &mut [Support], areas: &[f64], in_bore: &[Option<i64>], s: &Settings) {
    let set = |support: &mut Support, style: &str| {
        support.size = None;
        support.shape = Some(s.shape().to_map());
        support.style = Some(style.to_owned());
        support.mixed = Some(true);
    };
    let tree = |p: &Support| p.style.as_deref() == Some("tree");
    if s.allow_gusset && s.gusset_reach > 0.0 && s.placement != "buildplate" {
        // Die Wandsuche hängt nur vom Modell ab, nicht von den anderen Stützen: auf alle Kerne verteilen.
        let walls = super::shapes::par_map(supports, |_, p| if tree(p) { wall_distance(world, lookup, p, s) } else { None });
        for (support, wall) in supports.iter_mut().zip(walls) {
            let height = support.surface_z - support.bottom_z;
            let Some(reach) = wall else { continue };
            // Über dem Bett lohnt es nur, wenn der Weg zur Wand deutlich kürzer ist als nach unten.
            if support.landing.as_deref() == Some("model") || reach <= height * GUSSET_SHARE {
                set(support, "gusset");
            }
        }
    }
    let most = s.fan_count.ceil() as usize;
    if !s.allow_fan || s.fan_area <= 0.0 || most < FAN_LEAST {
        return;
    }
    let fits = |p: &Support, area: f64| tree(p) && p.landing.as_deref() == Some("bed") && area > 0.0 && area <= s.fan_area && p.surface_z - p.bottom_z >= FAN_HEIGHT;
    let open: Vec<usize> = (0..supports.len()).filter(|&i| fits(&supports[i], areas.get(i).copied().unwrap_or(0.0))).collect();
    let mut taken = vec![false; supports.len()];
    for &first in &open {
        if taken[first] {
            continue;
        }
        let a = &supports[first];
        let mut group: Vec<(f64, usize)> = open
            .iter()
            .filter(|&&i| !taken[i])
            .map(|&i| ((supports[i].x - a.x).hypot(supports[i].y - a.y), i))
            .filter(|&(d, i)| d <= FAN_RADIUS && (supports[i].surface_z - a.surface_z).abs() <= 2.0)
            .collect();
        if group.len() < FAN_LEAST {
            continue;
        }
        group.sort_by(|p, q| p.0.total_cmp(&q.0).then(p.1.cmp(&q.1)));
        for &(_, i) in group.iter().take(most) {
            taken[i] = true;
            set(&mut supports[i], "fan");
        }
    }
    // Bohrung/Rundung: viele Stuetzen, die auf derselben Auflage des Teils stehen, werden ein Faecher statt vieler Einzelstuetzen.
    // Nur in grossen Bohrungen (BORE_FAN_MIN mm Durchmesser, erkannt aus der Flaeche) und bei BORE_LEAST Stuetzen auf derselben
    // Auflage: kleine Bohrungen und normale Ueberhaenge bleiben bei Baum, Pfeiler und Knotenblech.
    let region_of = |i: usize| in_bore.get(i).copied().flatten();
    let on_part: Vec<usize> = (0..supports.len())
        .filter(|&i| region_of(i).is_some() && tree(&supports[i]) && !taken[i] && areas.get(i).is_some_and(|&a| a > 0.0 && a <= s.fan_area) && supports[i].landing.as_deref() == Some("model") && supports[i].surface_z - supports[i].bottom_z >= BORE_HEIGHT)
        .collect();
    let mut served: Vec<i64> = Vec::new();
    for &first in &on_part {
        if taken[first] || region_of(first).is_some_and(|r| served.contains(&r)) {
            continue;
        }
        let a = &supports[first];
        let mut group: Vec<(f64, usize)> = on_part
            .iter()
            .filter(|&&i| !taken[i])
            .map(|&i| ((supports[i].x - a.x).hypot(supports[i].y - a.y), i))
            .filter(|&(d, i)| d <= FAN_RADIUS && region_of(i) == region_of(first) && (supports[i].bottom_z - a.bottom_z).abs() <= BORE_FLOOR_SPREAD)
            .collect();
        if group.len() < BORE_LEAST {
            continue;
        }
        group.sort_by(|p, q| p.0.total_cmp(&q.0).then(p.1.cmp(&q.1)));
        // Hoechstens ein Faecher je Bohrung.
        served.extend(region_of(first));
        for &(_, i) in group.iter().take(most) {
            taken[i] = true;
            set(&mut supports[i], "fan");
        }
    }
}

/// Groesste Kantenlaenge eines zusammengefassten Pfeilers in Rasterzellen (4 x 4 Zellen = 16 mm bei 4 mm Raster).
const PILLAR_MERGE_MAX: i64 = 4;
/// Hoechste Abweichung (mm) der Zellhoehen von einer gemeinsamen Ebene, damit sie zu einem Pfeiler werden.
const PILLAR_PLANE_TOL: f64 = 0.2;
/// Steilste Neigung (Hoehe je Breite) der Flaeche, auf der Pfeiler zusammengefasst werden.
const PILLAR_MERGE_SLOPE: f64 = 1.2;

/// Benachbarte Pfeiler auf derselben ebenen Flaeche (flach oder geneigt, gleicher Boden) werden zu einem groesseren
/// Pfeiler. Fuer die Engine ist ein Pfeiler nur ein Aktivierungsbereich; Hoehenbereich und Pruefung entstehen aus der
/// Flaeche unter ihm. Nur volle Bloecke, deshalb bleiben Rand und Ecken der Flaeche bei der feinen Teilung.
fn merge_pillars(supports: &mut Vec<Support>, pitch: f64) {
    if pitch <= 0.0 {
        return;
    }
    let plain = |p: &Support| p.style.as_deref() == Some("pillar") && p.size.is_some_and(|w| (w - pitch).abs() < 1e-9) && p.placed.is_none() && p.source.as_deref() == Some("automatic") && p.landing.as_deref() == Some("bed");
    let mm = |v: f64| (v * 1000.0).round() as i64;
    let cell = |v: f64| (v / pitch).floor() as i64;
    let mut groups: FastMap<i64, FastMap<(i64, i64), Vec<usize>>> = FastMap::default();
    for (i, p) in supports.iter().enumerate() {
        if plain(p) {
            groups.entry(mm(p.bottom_z)).or_default().entry((cell(p.x), cell(p.y))).or_default().push(i);
        }
    }
    let mut gone = vec![false; supports.len()];
    let mut used = vec![false; supports.len()];
    let mut grown: Vec<(usize, f64, f64, f64, f64, f64)> = Vec::new();
    let mut keys: Vec<_> = groups.keys().copied().collect();
    keys.sort_unstable();
    for key in keys {
        let cells = &groups[&key];
        let mut order: Vec<(i64, i64)> = cells.keys().copied().collect();
        order.sort_unstable();
        for k in (2..=PILLAR_MERGE_MAX).rev() {
            for &(x0, y0) in &order {
                // Jede Zelle des Blocks mit genau einer Stuetze (mehrere Ebenen uebereinander: nicht zusammenfassen).
                let mut block: Vec<usize> = Vec::new();
                for dx in 0..k {
                    for dy in 0..k {
                        match cells.get(&(x0 + dx, y0 + dy)).map(|v| v.as_slice()) {
                            Some([one]) if !used[*one] => block.push(*one),
                            _ => break,
                        }
                    }
                }
                if block.len() as i64 != k * k {
                    continue;
                }
                let at = |dx: i64, dy: i64| &supports[block[(dx * k + dy) as usize]];
                let step = (k - 1) as f64 * pitch;
                let gx = (at(k - 1, 0).surface_z - at(0, 0).surface_z) / step;
                let gy = (at(0, k - 1).surface_z - at(0, 0).surface_z) / step;
                if gx.hypot(gy) > PILLAR_MERGE_SLOPE {
                    continue;
                }
                let flat = (0..k).all(|dx| {
                    (0..k).all(|dy| {
                        let q = at(dx, dy);
                        let plane = at(0, 0).surface_z + gx * (q.x - at(0, 0).x) + gy * (q.y - at(0, 0).y);
                        (q.surface_z - plane).abs() <= PILLAR_PLANE_TOL && (q.top_z - q.surface_z - (at(0, 0).top_z - at(0, 0).surface_z)).abs() <= PILLAR_PLANE_TOL
                    })
                });
                if !flat {
                    continue;
                }
                let keep = block[0];
                for &i in &block {
                    used[i] = true;
                    gone[i] = i != keep;
                }
                let (cx, cy) = ((x0 as f64 + k as f64 / 2.0) * pitch, (y0 as f64 + k as f64 / 2.0) * pitch);
                let surface = at(0, 0).surface_z + gx * (cx - at(0, 0).x) + gy * (cy - at(0, 0).y);
                let top = surface + (at(0, 0).top_z - at(0, 0).surface_z);
                grown.push((keep, cx, cy, k as f64 * pitch, surface, top));
            }
        }
    }
    for (i, x, y, w, surface, top) in grown {
        let p = &mut supports[i];
        p.x = x;
        p.y = y;
        p.size = Some(w);
        p.surface_z = surface;
        p.top_z = top;
    }
    let mut index = 0;
    supports.retain(|_| {
        index += 1;
        !gone[index - 1]
    });
}

/// Über dem Bett: Knotenblech nur, wenn der Weg zur Wand höchstens diesen Anteil der Höhe beträgt (sonst teilen sich Bäume einen Stamm).
const GUSSET_SHARE: f64 = 0.35;
const FAN_LEAST: usize = 3;
const FAN_RADIUS: f64 = 24.0;
const FAN_HEIGHT: f64 = 10.0;
/// Auf dem Teil: mindestens so viele Stuetzen auf derselben Auflage (Hoehenunterschied hoechstens `BORE_FLOOR_SPREAD` mm).
const BORE_LEAST: usize = 10;
/// Kleinster Bohrungsdurchmesser (mm), in dem ein Faecher auf dem Teil in Frage kommt.
const BORE_FAN_MIN: f64 = 20.0;
/// Groesster Durchmesser (mm), den ein Faecher (Radius `FAN_RADIUS`) noch ganz abdeckt.
const BORE_FAN_MAX: f64 = 48.0;
const BORE_HEIGHT: f64 = 4.0;
const BORE_FLOOR_SPREAD: f64 = 8.0;

/// Waagerechter Weg (zugleich Höhenverlust bei 45°) von der Spitze zu einer Wand, an der ein Knotenblech ankern kann.
fn wall_distance(world: &World, lookup: &Lookup, support: &Support, s: &Settings) -> Option<f64> {
    let inside = |x: f64, y: f64, z: f64| {
        let faces: Vec<&Face> = world.faces_at(lookup, x, y).collect();
        inside_before_surface(&faces, x, y, z)
    };
    // Wie der Stützenbauer: unter der Spitze beginnen und höchstens im Astwinkel (bis 45°) zur Wand laufen.
    let shape = s.shape();
    let tan = (shape.branch_angle.min(45.0) * PI / 180.0).tan();
    let start = support.top_z - shape.tip_height;
    let side = shape.body_width / 2.0;
    let mut best: Option<f64> = None;
    for step in 0..16 {
        let angle = f64::from(step) * PI / 8.0;
        let (ux, uy) = (angle.cos(), angle.sin());
        let mut d = 0.8;
        while d <= s.gusset_reach && best.is_none_or(|b| d < b) {
            let z = start - d / tan;
            if z < s.bed_z + 1.0 {
                break;
            }
            // Der Ast braucht seitlich Platz, sonst findet der Stützenbauer keinen Weg.
            let open = d < side + 0.8 || ![-1.0, 1.0].iter().any(|n| inside(support.x + ux * (d - side - 0.8) - uy * side * n, support.y + uy * (d - side - 0.8) + ux * side * n, z + (side + 0.8) / tan));
            if !open {
                break;
            }
            if inside(support.x + ux * d, support.y + uy * d, z) {
                // Wand, keine Oberseite: sie reicht weiter hinauf, und kurz davor ist darunter noch Luft.
                let beyond = d + 0.6;
                let before = (d - 1.0).max(0.0);
                let wall = z - 0.6 / tan;
                if inside(support.x + ux * beyond, support.y + uy * beyond, z + 1.0) && !inside(support.x + ux * before, support.y + uy * before, z - 0.8) && inside(support.x + ux * beyond, support.y + uy * beyond, wall) {
                    best = Some(d);
                }
                break;
            }
            d += 0.8;
        }
    }
    best
}

/// Liegt der Punkt schon in einem anderen Koerper? Beide Seiten fragen: Genau auf einer Aussenkante zaehlt er als innen.
fn inside_before_surface(faces: &[&Face], x: f64, y: f64, surface: f64) -> bool {
    [(1.3, 0.7), (-1.3, -0.7), (0.7, -1.3), (-0.7, 1.3)].iter().any(|(a, b)| {
        let (px, py) = (x + a * 1e-5, y + b * 1e-5);
        let mut winding = 0;
        for face in faces {
            if face.nz.abs() < 1e-5 || face.min[2] >= surface - 1e-4 {
                continue;
            }
            if face.height_at(px, py).is_some_and(|z| z < surface - 1e-4) {
                winding += if face.nz < 0.0 { 1 } else { -1 };
            }
        }
        winding > 0
    })
}

/// Bett oder hoechste Oberseite unter dem Ueberhang.
fn landing_below(faces: &[&Face], x: f64, y: f64, target: f64, s: &Settings) -> Option<(f64, &'static str)> {
    let (mut floor, mut landing) = (s.bed_z, "bed");
    for face in faces {
        if face.nz <= 1e-5 || face.max[2] < floor - 1e-5 || face.min[2] >= target - 1e-5 {
            continue;
        }
        if let Some(z) = face.height_at(x, y) {
            if z > floor + 1e-5 && z < target - s.contact_gap - 1e-4 {
                floor = z;
                landing = "model";
            }
        }
    }
    // Baum, Faecher und Knotenblech koennen um das Modell herum aufs Bett.
    if s.placement == "buildplate" && landing == "model" && !is_body(Some(&s.style)) && s.style != "auto" {
        return None;
    }
    Some((floor, landing))
}

struct Spot {
    x: f64,
    y: f64,
    z: f64,
    face: i64,
}

fn assemble(faces: &[&Face], spot: &Spot, s: &Settings, source: &str, id: String) -> Option<Support> {
    let Spot { x, y, z, face } = *spot;
    if inside_before_surface(faces, x, y, z) {
        return None;
    }
    let top = z - s.contact_gap;
    let (bottom, landing) = landing_below(faces, x, y, z, s)?;
    if top - bottom < s.min_height - EPS {
        return None;
    }
    Some(Support {
        id,
        x,
        y,
        bottom_z: bottom,
        top_z: top,
        surface_z: z,
        landing: Some(landing.to_owned()),
        source: Some(source.to_owned()),
        face_id: Some(face),
        style: None,
        size: None,
        shape: None,
        placed: None,
        mixed: None,
        slim: false,
        extra: serde_json::Map::new(),
    })
}

pub struct Generated {
    pub supports: Vec<Support>,
    pub truncated: bool,
}

/// Flacher als das (Kosinus von rund 1 Grad) gilt eine Unterseite als waagerechte Bruecke.
const BRIDGE_FLAT: f64 = -0.99985;
const BRIDGE_ROW: f64 = 0.5; // mm zwischen den geprueften Bahnen

/// Waagerechte Flaechen, die der Drucker frei ueberspannt: In einer gemeinsamen Richtung ist jede Bahn hoechstens `most` mm lang
/// und liegt an beiden Enden auf dem Teil auf. Auskragungen, freie Ecken und Inseln erfuellen das nicht und bleiben gestuetzt.
fn short_bridges(world: &World, lookup: &Lookup, surface: &Surface, most: f64) -> Vec<i64> {
    if most <= 0.0 { return Vec::new(); }
    let mut regions: FastMap<i64, Option<Vec<&Face>>> = FastMap::default();
    for face in &world.faces {
        let region = surface.region[face.id];
        if region < 0 { continue; }
        let list = regions.entry(region).or_insert_with(|| Some(Vec::new()));
        if face.nz > BRIDGE_FLAT { *list = None; }
        if let Some(list) = list { list.push(face); }
    }
    let flat: Vec<(i64, Vec<&Face>)> = regions.into_iter().filter_map(|(region, list)| Some((region, list?))).collect();
    let mut found: Vec<i64> = super::shapes::par_map(&flat, |_, (region, faces)| bridgeable(world, lookup, faces, most).then_some(*region)).into_iter().flatten().collect();
    found.sort_unstable();
    found
}

fn bridgeable(world: &World, lookup: &Lookup, faces: &[&Face], most: f64) -> bool {
    let z = faces.iter().map(|f| f.min[2]).fold(f64::INFINITY, f64::min);
    if faces.iter().any(|f| f.max[2] > z + 0.1) { return false; }
    // Richtungen der laengsten Kanten und quer dazu, dazu die Achsen: Dort liegen die kuerzesten Spannweiten.
    let mut turns: FastMap<i64, f64> = FastMap::default();
    for face in faces {
        for (p, q) in [(face.a, face.b), (face.b, face.c), (face.c, face.a)] {
            let (dx, dy) = (q[0] - p[0], q[1] - p[1]);
            *turns.entry((dy.atan2(dx).to_degrees().round() as i64).rem_euclid(90)).or_insert(0.0) += dx.hypot(dy);
        }
    }
    let mut turns: Vec<(i64, f64)> = turns.into_iter().collect();
    turns.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    turns.truncate(6);
    turns.iter().map(|t| t.0).chain([0, 45]).flat_map(|t| [t, t + 90]).any(|degrees| {
        let angle = degrees as f64 * PI / 180.0;
        let (ux, uy) = (angle.cos(), angle.sin());
        let turned = |p: [f64; 3]| [p[0] * ux + p[1] * uy, p[1] * ux - p[0] * uy];
        let mut rows: FastMap<i64, Vec<(f64, f64)>> = FastMap::default();
        for face in faces {
            let c = [face.a, face.b, face.c].map(turned);
            let low = c.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min);
            let high = c.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max);
            for row in (low / BRIDGE_ROW - 0.5).ceil() as i64..=(high / BRIDGE_ROW - 0.5).floor() as i64 {
                let v = (row as f64 + 0.5) * BRIDGE_ROW;
                let (mut from, mut to) = (f64::INFINITY, f64::NEG_INFINITY);
                for (p, q) in [(c[0], c[1]), (c[1], c[2]), (c[2], c[0])] {
                    if (p[1] - v) * (q[1] - v) > 0.0 || (p[1] - q[1]).abs() < 1e-12 { continue; }
                    let u = p[0] + (q[0] - p[0]) * (v - p[1]) / (q[1] - p[1]);
                    from = from.min(u);
                    to = to.max(u);
                }
                if to > from { rows.entry(row).or_default().push((from, to)); }
            }
        }
        let carried = |u: f64, v: f64| {
            let (x, y) = (u * ux - v * uy, u * uy + v * ux);
            let near: Vec<&Face> = world.faces_at(lookup, x, y).collect();
            inside_before_surface(&near, x, y, z - 0.3)
        };
        !rows.is_empty() && rows.into_iter().all(|(row, mut spans)| {
            let v = (row as f64 + 0.5) * BRIDGE_ROW;
            spans.sort_by(|a, b| a.0.total_cmp(&b.0));
            let mut whole: Vec<(f64, f64)> = Vec::new();
            for span in spans {
                match whole.last_mut() {
                    Some(last) if span.0 <= last.1 + 0.02 => last.1 = last.1.max(span.1),
                    _ => whole.push(span),
                }
            }
            // Auflage auf mindestens zwei Bahnbreiten, sonst haelt der Anfang der Bruecke nicht.
            whole.iter().all(|&(a, b)| b - a <= most + 1e-6 && [a - 0.3, a - 0.9, b + 0.3, b + 0.9].iter().all(|&u| carried(u, v)))
        })
    })
}

/// `only`: nur die Ueberhangflaeche dieses Dreiecks fuellen.
pub fn automatic(world: &World, s: &Settings, only: Option<usize>) -> Generated {
    let lookup = world.lookup(s.spacing);
    let pitch = if s.style == "mini" { s.mini_width.max(1.0) } else { s.spacing };
    let angle = s.effective_angle();
    let analysed = (s.detect_edges || s.detect_minima || s.min_area > 0.0 || s.bore_max > 0.0 || s.chamfer_max > 0.0 || s.bridge_max > 0.0 || s.style == "auto" || only.is_some())
        .then(|| Surface::analyse(&world.vertices, &world.indices, angle));
    let mut wanted = -1;
    if let (Some(face), Some(surface)) = (only, &analysed) {
        wanted = surface.region.get(face).copied().unwrap_or(-1);
        if wanted < 0 {
            return Generated { supports: Vec::new(), truncated: false };
        }
    }

    // Kleine Bohrungen (Rundbogen) druckt man ohne Stuetzen; Flaechenerkennung wie in SSC Cleaner.
    // Fasen (schmale Streifen knapp unter der Schwelle) druckt der Drucker selbsttragend.
    // Bohrungen und Fasen gelten je Flaechenstueck, Bruecken je ganzer Ueberhangflaeche.
    let (skipped, bridged): (Vec<i64>, Vec<i64>) = match (&analysed, only) {
        (Some(surface), None) => {
            let mut list = super::surface_kinds::small_bores(surface, s.bore_max);
            list.extend(super::surface_kinds::chamfers(surface, angle, s.chamfer_tol, s.chamfer_max));
            (list, short_bridges(world, &lookup, surface, s.bridge_max))
        }
        _ => Default::default(),
    };
    let threshold = -(angle * PI / 180.0).cos();
    let lowest = s.bed_z + s.min_height + s.contact_gap;
    let max_candidates = (s.max_supports as usize * 12).max(15_000);
    let mut slot_of: FastMap<(i64, i64), usize> = FastMap::default();
    let mut cells: Vec<((i64, i64), Vec<Spot>)> = Vec::new();
    let mut candidates = 0;
    let mut truncated = false;

    'outer: for face in &world.faces {
        if face.nz > threshold + 1e-9 || face.area_xy < EPS || face.max[2] <= lowest + 1e-5 {
            continue;
        }
        match &analysed {
            Some(surface) => {
                let region = surface.region[face.id];
                let used = if only.is_some() {
                    region == wanted
                } else {
                    s.detect_surfaces && surface.region_area.get(&region).copied().unwrap_or(0.0) >= s.min_area && !bridged.contains(&region) && (skipped.is_empty() || !skipped.contains(&surface.parts()[face.id]))
                };
                if !used {
                    continue;
                }
            }
            None if !s.detect_surfaces => continue,
            None => {}
        }
        let cell = |v: f64| (v / pitch).floor() as i64;
        let (x0, x1, y0, y1) = (cell(face.min[0]), cell(face.max[0]), cell(face.min[1]), cell(face.max[1]));
        let mut add = |x: f64, y: f64, key: (i64, i64)| -> bool {
            let Some(z) = face.height_at(x, y).filter(|z| *z > lowest + 1e-5) else { return false };
            candidates += 1;
            let slot = *slot_of.entry(key).or_insert_with(|| {
                cells.push((key, Vec::new()));
                cells.len() - 1
            });
            let levels = &mut cells[slot].1;
            if !levels.iter().any(|level| (level.z - z).abs() < 1e-5) {
                levels.push(Spot { x, y, z, face: face.id as i64 });
            }
            true
        };
        // Auch riesige Dreiecke und feinste Raster duerfen die Rechnung nicht sprengen.
        if (x1 - x0 + 1).saturating_mul(y1 - y0 + 1) > (max_candidates * 16) as i64 {
            truncated = true;
            break;
        }
        let (mut found, mut added) = (false, 0usize);
        for ix in x0..=x1 {
            for iy in y0..=y1 {
                if add((ix as f64 + 0.5) * pitch, (iy as f64 + 0.5) * pitch, (ix, iy)) {
                    found = true;
                    added += 1;
                    if added >= max_candidates {
                        truncated = true;
                        break 'outer;
                    }
                }
            }
        }
        // Eine kleine einzelne Flaeche kann schmaler sein als das Raster.
        if !found && face.area_xy >= pitch * pitch * 0.18 {
            let x = (face.a[0] + face.b[0] + face.c[0]) / 3.0;
            let y = (face.a[1] + face.b[1] + face.c[1]) / 3.0;
            add(x, y, (cell(x), cell(y)));
        }
        if candidates >= max_candidates {
            truncated = true;
            break;
        }
    }

    let mut supports: Vec<Support> = Vec::new();
    let mut areas: Vec<f64> = Vec::new();
    let mut in_bore: Vec<Option<i64>> = Vec::new();
    let big_bores: Vec<i64> = analysed.as_ref().filter(|_| s.style == "auto" && s.allow_fan).map(|surface| super::surface_kinds::large_bores(surface, BORE_FAN_MIN, BORE_FAN_MAX)).unwrap_or_default();
    let limit = s.max_supports as usize;
    'cells: for ((ix, iy), levels) in &mut cells {
        levels.sort_by(|a, b| a.z.total_cmp(&b.z));
        let Some(first) = levels.first() else { continue };
        let (x, y) = (first.x, first.y);
        let mut faces: Vec<&Face> = world.faces_at(&lookup, x, y).collect();
        let mut at = (x, y);
        for (level, spot) in levels.iter().enumerate() {
            if (spot.x, spot.y) != at {
                at = (spot.x, spot.y);
                faces = world.faces_at(&lookup, spot.x, spot.y).collect();
            }
            if let Some(support) = assemble(&faces, spot, s, "automatic", format!("auto-{ix}-{iy}-{level}")) {
                let area = analysed
                    .as_ref()
                    .and_then(|surface| surface.region_area.get(&surface.region[spot.face as usize]))
                    .copied()
                    .unwrap_or(0.0);
                supports.push(styled(support, s, area));
                areas.push(area);
                in_bore.push(analysed.as_ref().filter(|_| !big_bores.is_empty()).map(|surface| surface.parts()[spot.face as usize]).filter(|r| big_bores.contains(r)));
            }
            if supports.len() >= limit {
                truncated = true;
                break 'cells;
            }
        }
    }

    if let (Some(surface), None) = (&analysed, only) {
        let mut extra: Vec<([f64; 3], &str)> = Vec::new();
        if s.detect_minima {
            extra.extend(surface.local_minima(lowest).into_iter().map(|p| (p, "min")));
        }
        if s.detect_edges {
            extra.extend(surface.low_edges(pitch, lowest).into_iter().map(|p| (p, "edge")));
        }
        for ([x, y, z], kind) in extra {
            if supports.len() >= limit {
                truncated = true;
                break;
            }
            let near = if kind == "min" { pitch * 0.35 } else { pitch * 0.7 };
            if supports.iter().any(|p| (p.surface_z - z).abs() < pitch && (p.x - x).hypot(p.y - y) < near) {
                continue;
            }
            let faces: Vec<&Face> = world.faces_at(&lookup, x, y).filter(|f| f.min[2] < z - 1e-4).collect();
            let id = format!("auto-{kind}-{}", supports.len());
            if let Some(support) = assemble(&faces, &Spot { x, y, z, face: -1 }, s, "automatic", id) {
                let mut made = styled(support, s, 0.0);
                made.placed = Some(kind.to_owned());
                supports.push(made);
            }
        }
    }
    if s.style == "auto" {
        refine(world, &lookup, &mut supports, &areas, &in_bore, s);
    }
    if only.is_none() && s.style == "auto" {
        merge_pillars(&mut supports, pitch);
    }
    Generated { supports, truncated }
}

/// Stuetze an einem angeklickten Punkt der Unterseite.
pub fn at_surface(world: &World, point: [f64; 3], s: &Settings, id: &str) -> Option<Support> {
    let [x, y, z] = point;
    let mut best: Option<(&Face, f64)> = None;
    let mut distance = f64::INFINITY;
    for face in &world.faces {
        // Von Hand darf auch flacher gestuetzt werden, aber keine Oberseite.
        if face.nz >= -1e-4 {
            continue;
        }
        if let Some(actual) = face.height_at(x, y) {
            if (actual - z).abs() < distance {
                distance = (actual - z).abs();
                best = Some((face, actual));
            }
        }
    }
    let (face, height) = best?;
    if distance > (s.contact_gap * 2.0).max(0.4) {
        return None;
    }
    manual(world, &Spot { x, y, z: height, face: face.id as i64 }, s, id)
}

/// Klick aufs Bett: die tiefste freie Unterseite darueber.
pub fn at_xy(world: &World, x: f64, y: f64, s: &Settings, id: &str) -> Option<Support> {
    let mut choice: Option<Spot> = None;
    for face in &world.faces {
        if face.nz >= -1e-4 {
            continue;
        }
        let Some(z) = face.height_at(x, y) else { continue };
        if z <= s.bed_z + s.contact_gap + s.min_height + 1e-4 || choice.as_ref().is_some_and(|c| z >= c.z) {
            continue;
        }
        choice = Some(Spot { x, y, z, face: face.id as i64 });
    }
    manual(world, &choice?, s, id)
}

fn manual(world: &World, spot: &Spot, s: &Settings, id: &str) -> Option<Support> {
    let lookup = world.lookup(s.spacing);
    let faces: Vec<&Face> = world.faces_at(&lookup, spot.x, spot.y).collect();
    assemble(&faces, spot, s, "manual", id.to_owned()).map(|made| styled(made, s, 0.0))
}

/// Hoehenbereich der Unterseite ueber der ganzen Pfeilerflaeche, nicht nur in der Mitte.
pub fn ceilings(world: &World, supports: &[Support], s: &Settings) -> Vec<(f64, f64)> {
    let lookup = world.lookup(s.spacing);
    supports
        .iter()
        .map(|p| {
            let step = p.width(s.spacing) / 2.0 / f64::from(SAMPLES);
            let (mut low, mut high) = (p.surface_z, p.surface_z);
            for i in -SAMPLES..=SAMPLES {
                for k in -SAMPLES..=SAMPLES {
                    let (x, y) = (p.x + f64::from(i) * step, p.y + f64::from(k) * step);
                    let mut nearest = None;
                    let mut distance = f64::from(i).hypot(f64::from(k)) * step * MAX_RISE + 0.2;
                    for face in world.faces_at(&lookup, x, y) {
                        if face.nz >= -1e-4 {
                            continue;
                        }
                        let Some(z) = face.height_at(x, y).filter(|z| *z > p.bottom_z) else { continue };
                        if (z - p.surface_z).abs() <= distance {
                            nearest = Some(z);
                            distance = (z - p.surface_z).abs();
                        }
                    }
                    if let Some(z) = nearest {
                        low = low.min(z);
                        high = high.max(z);
                    }
                }
            }
            (low, high)
        })
        .collect()
}

/// Echte Unterseite rund um jeden gesetzten Punkt, fuer die Pruefung am G-Code.
/// Unabhaengig davon, was dort gebaut wurde.
pub fn undersides<'a>(world: &World, supports: impl IntoIterator<Item = &'a Support>, s: &Settings) -> Vec<Vec<[f64; 3]>> {
    let lookup = world.lookup(s.spacing);
    let steps = (CONTACT_RADIUS / PROBE_STEP).round() as i32;
    supports
        .into_iter()
        .map(|p| {
            let mut points = Vec::new();
            for i in -steps..=steps {
                for k in -steps..=steps {
                    let (dx, dy) = (f64::from(i) * PROBE_STEP, f64::from(k) * PROBE_STEP);
                    if dx.hypot(dy) > CONTACT_RADIUS + 1e-6 {
                        continue;
                    }
                    let (x, y) = (p.x + dx + 1.3e-5, p.y + dy + 0.7e-5);
                    let nearest = world
                        .faces_at(&lookup, x, y)
                        .filter(|face| face.nz < -1e-4)
                        .filter_map(|face| face.height_at(x, y))
                        .filter(|z| (z - p.surface_z).abs() < SAME_UNDERSIDE)
                        .min_by(|a, b| (a - p.surface_z).abs().total_cmp(&(b - p.surface_z).abs()));
                    if let Some(z) = nearest {
                        points.push([x, y, z]);
                    }
                }
            }
            points
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{super::test_support::boxes, *};

    fn settings() -> Settings {
        Settings::default()
    }

    #[test]
    fn supports_end_below_an_overhang_at_the_gap() {
        let world = boxes(&[[20.0, 20.0, 4.0, 20.0, 20.0, 12.0]]);
        let made = automatic(&world, &settings(), None);
        assert!(!made.supports.is_empty() && !made.truncated);
        for s in &made.supports {
            assert_eq!(s.bottom_z, 0.0);
            assert!((s.surface_z - s.top_z - 0.2).abs() < 1e-6);
            assert_eq!(s.surface_z, 10.0);
        }
        assert!(at_xy(&world, 20.0, 20.0, &settings(), "m").is_some());
    }

    #[test]
    fn short_bridges_resting_on_both_sides_stay_free() {
        // Balken auf zwei Pfosten, lichte Weite `gap` mm, Pfosten 6 mm breit.
        let portal = |gap: f64| boxes(&[
            [6.0, 20.0, 20.0, 50.0 - gap / 2.0 - 3.0, 50.0, 10.0], [6.0, 20.0, 20.0, 50.0 + gap / 2.0 + 3.0, 50.0, 10.0],
            [gap, 20.0, 4.0, 50.0, 50.0, 18.0],
        ]);
        let count = |world: &World, bridge_max: f64| automatic(world, &Settings { bridge_max, ..settings() }, None).supports.len();
        assert_eq!(count(&portal(9.0), 10.0), 0);
        assert!(count(&portal(9.0), 0.0) > 0, "abschaltbar");
        assert!(count(&portal(9.0), 6.0) > 0);
        assert!(count(&portal(14.0), 10.0) > 0, "zu weit");
        // Nur einseitig aufgelegt (Auskragung) wird immer gestuetzt.
        let ledge = boxes(&[[6.0, 20.0, 20.0, 42.0, 50.0, 10.0], [8.0, 20.0, 4.0, 49.0, 50.0, 18.0]]);
        assert!(count(&ledge, 10.0) > 0);
        // Flaeche fuellen von Hand ueberschreibt die Regel.
        let world = portal(9.0);
        let under = world.faces.iter().find(|f| f.nz < -0.9 && f.min[2] > 1.0).unwrap().id;
        assert!(!automatic(&world, &settings(), Some(under)).supports.is_empty());
    }

    #[test]
    fn gentle_tips_are_smaller_but_keep_the_trunk() {
        let strong = settings().shape();
        let gentle = Settings { tip_mode: "gentle".into(), ..settings() }.shape();
        assert!((gentle.contact_width - 0.6 * strong.contact_width).abs() < 1e-9 && gentle.tip_width < strong.tip_width);
        assert_eq!((gentle.body_width, gentle.base_width), (strong.body_width, strong.base_width));
        assert!(Settings { tip_mode: "weich".into(), ..settings() }.check().is_err());
    }

    #[test]
    fn a_cube_on_the_bed_needs_none() {
        assert!(automatic(&boxes(&[[20.0, 20.0, 20.0, 20.0, 20.0, 10.0]]), &settings(), None).supports.is_empty());
    }

    #[test]
    fn the_limit_is_reported() {
        let limited = Settings { max_supports: 2, ..settings() };
        let made = automatic(&boxes(&[[20.0, 20.0, 4.0, 20.0, 20.0, 12.0]]), &limited, None);
        assert_eq!(made.supports.len(), 2);
        assert!(made.truncated);
    }

    #[test]
    fn stacked_overhangs_get_their_own_supports() {
        let world = boxes(&[[20.0, 20.0, 4.0, 20.0, 20.0, 12.0], [20.0, 20.0, 4.0, 20.0, 20.0, 22.0]]);
        let pillars = Settings { style: "pillar".into(), ..settings() };
        let mut centre: Vec<Support> =
            automatic(&world, &pillars, None).supports.into_iter().filter(|p| p.x == 18.0 && p.y == 18.0).collect();
        centre.sort_by(|a, b| a.top_z.total_cmp(&b.top_z));
        assert_eq!(centre.len(), 2);
        assert_eq!((centre[0].bottom_z, centre[0].surface_z), (0.0, 10.0));
        assert_eq!((centre[1].bottom_z, centre[1].surface_z), (14.0, 20.0));
        let bed_only = Settings { placement: "buildplate".into(), ..pillars.clone() };
        assert!(automatic(&world, &bed_only, None).supports.iter().all(|p| p.landing.as_deref() != Some("model")));
    }

    fn styles(world: &World, s: &Settings) -> Vec<String> {
        automatic(world, s, None).supports.into_iter().filter_map(|p| p.style).collect()
    }

    #[test]
    fn blocked_shapes_do_not_appear_in_mixed() {
        let ledge = boxes(&[[4.0, 30.0, 40.0, 10.0, 20.0, 20.0], [8.0, 30.0, 2.0, 16.0, 20.0, 31.0]]);
        let base = Settings { style: "auto".into(), gusset_reach: 12.0, fan_area: 120.0, ..settings() };
        let all = styles(&ledge, &base);
        assert!(all.iter().any(|s| s == "gusset"), "{all:?}");
        let no_gusset = styles(&ledge, &Settings { allow_gusset: false, ..base.clone() });
        assert!(!no_gusset.iter().any(|s| s == "gusset") && !no_gusset.is_empty(), "{no_gusset:?}");
        // Ohne Baum, aber mit Knotenblech: Knotenbleche bleiben, nichts anderes wird zum Baum
        let no_tree = styles(&ledge, &Settings { allow_tree: false, ..base.clone() });
        assert!(no_tree.iter().any(|s| s == "gusset") && !no_tree.iter().any(|s| s == "tree"), "{no_tree:?}");
        // Ohne Baum, Knotenblech und Fächer: nur Säulen
        let columns = styles(&ledge, &Settings { allow_tree: false, allow_gusset: false, allow_fan: false, ..base.clone() });
        assert!(columns.iter().all(|s| s == "pillar" || s == "mini"), "{columns:?}");
    }

    #[test]
    fn mixed_uses_gussets_beside_a_wall_and_fans_under_small_high_plates() {
        // Knotenblech und Fächer sind freigegeben und in „Gemischt“ voreingestellt an
        assert_eq!((settings().gusset_reach, settings().fan_area), (12.0, 3000.0));
        let auto = Settings { style: "auto".into(), gusset_reach: 12.0, fan_area: 120.0, ..settings() };
        // Sims an einer hohen Wand
        let ledge = boxes(&[[4.0, 30.0, 40.0, 10.0, 20.0, 20.0], [8.0, 30.0, 2.0, 16.0, 20.0, 31.0]]);
        let made = styles(&ledge, &auto);
        assert!(!made.is_empty() && made.iter().all(|s| s == "gusset"), "{made:?}");
        let bed_only = Settings { placement: "buildplate".into(), ..auto.clone() };
        assert!(!styles(&ledge, &bed_only).iter().any(|s| s == "gusset"), "nur Druckbett: nichts an der Wand");
        // Kleine Platte hoch in der Luft, keine Wand
        let plate = boxes(&[[10.0, 10.0, 2.0, 50.0, 50.0, 31.0]]);
        let made = styles(&plate, &auto);
        assert!(made.iter().filter(|s| *s == "fan").count() >= 3 && !made.iter().any(|s| s == "gusset"), "{made:?}");
        let off = Settings { gusset_reach: 0.0, fan_area: 0.0, ..auto.clone() };
        assert!(styles(&plate, &off).iter().chain(styles(&ledge, &off).iter()).all(|s| s == "tree"));
        // Große Fläche über dem Bett bleibt Pfeiler, niedrige bleibt Mini
        assert!(styles(&boxes(&[[30.0, 30.0, 2.0, 50.0, 50.0, 31.0]]), &auto).iter().all(|s| s == "pillar"));
        assert!(styles(&boxes(&[[10.0, 10.0, 2.0, 50.0, 50.0, 4.0]]), &auto).iter().all(|s| s == "mini"));
    }

    #[test]
    fn a_wide_flat_plate_gets_few_big_pillars_instead_of_many_small_ones() {
        let auto = Settings { style: "auto".into(), ..settings() };
        let plate = boxes(&[[40.0, 40.0, 2.0, 50.0, 50.0, 31.0]]);
        let made = automatic(&plate, &auto, None).supports;
        let pillars: Vec<_> = made.iter().filter(|p| p.style.as_deref() == Some("pillar")).collect();
        // Bei 4 mm Raster waeren es 100 Pfeiler; zusammengefasst nur noch ein Bruchteil.
        assert!(!pillars.is_empty() && pillars.len() <= 20, "{}", pillars.len());
        assert!(pillars.iter().any(|p| p.size.is_some_and(|w| w >= 15.9)), "es gibt grosse Pfeiler");
        // Die Flaeche bleibt ganz belegt: die Pfeiler decken zusammen mindestens 90 % der Plattenflaeche ab.
        let covered: f64 = pillars.iter().map(|p| p.size.unwrap_or(0.0).powi(2)).sum();
        assert!(covered >= 0.9 * 1600.0, "{covered}");
        // Keine zwei Pfeiler ueberlappen.
        for (i, a) in pillars.iter().enumerate() {
            for b in &pillars[i + 1..] {
                let reach = (a.size.unwrap_or(0.0) + b.size.unwrap_or(0.0)) / 2.0;
                assert!((a.x - b.x).abs() >= reach - 1e-6 || (a.y - b.y).abs() >= reach - 1e-6, "{} {} / {} {}", a.x, a.y, b.x, b.y);
            }
        }
    }

    #[test]
    fn a_sloped_plate_also_gets_few_big_pillars() {
        // Rampe: Unterseite steigt in x von 10 auf 30 mm (Neigung 0,5), 40 x 40 mm, 2 mm dick.
        let p = |x: f64, y: f64, z: f64| [x, y, z];
        let (a, b, c, d) = (p(30.0, 30.0, 10.0), p(70.0, 30.0, 30.0), p(70.0, 70.0, 30.0), p(30.0, 70.0, 10.0));
        let up = |q: [f64; 3]| [q[0], q[1], q[2] + 2.0];
        let (a2, b2, c2, d2) = (up(a), up(b), up(c), up(d));
        let tris = [[a, d, c], [a, c, b], [a2, b2, c2], [a2, c2, d2], [a, b, a2], [b, b2, a2], [b, c, b2], [c, c2, b2], [c, d, c2], [d, d2, c2], [d, a, d2], [a, a2, d2]];
        let vertices: Vec<f64> = tris.iter().flatten().flatten().copied().collect();
        let indices: Vec<u32> = (0..(vertices.len() / 3) as u32).collect();
        let world = World::new(vertices, indices);
        let auto = Settings { style: "auto".into(), ..settings() };
        let made = automatic(&world, &auto, None).supports;
        let pillars: Vec<_> = made.iter().filter(|p| p.style.as_deref() == Some("pillar")).collect();
        assert!(!pillars.is_empty() && pillars.len() <= 30, "statt 100 Pfeilern: {}", pillars.len());
        assert!(pillars.iter().any(|p| p.size.is_some_and(|w| w >= 7.9)), "grosse Pfeiler auf der Schraege");
        // Die Oberkante jedes Pfeilers liegt in der Mitte auf der Flaeche (z = 10 + 0,5 (x - 30)) minus dem Kontaktabstand.
        for p in &pillars {
            let plane = 10.0 + 0.5 * (p.x - 30.0);
            assert!((p.surface_z - plane).abs() < 0.3, "{} {}", p.surface_z, plane);
            assert!(p.top_z <= p.surface_z + 1e-6);
        }
    }

    /// Diagnose: SIMPLIY_TEST_STL=pfad.stl cargo test --lib pillars_on_real_mesh -- --ignored --nocapture
    #[test]
    #[ignore = "braucht eine STL-Datei"]
    fn pillars_on_real_mesh() {
        let bytes = std::fs::read(std::env::var("SIMPLIY_TEST_STL").unwrap()).unwrap();
        let mesh = crate::mesh::Mesh::from_stl(&bytes).unwrap();
        let vertices: Vec<f64> = mesh.vertices.iter().flatten().map(|v| f64::from(*v)).collect();
        let indices: Vec<u32> = mesh.triangles.iter().flatten().copied().collect();
        let world = World::new(vertices, indices);
        let auto = Settings { style: "auto".into(), ..settings() };
        let started = std::time::Instant::now();
        let made = automatic(&world, &auto, None).supports;
        println!("PILLARS automatic dauert {:?} fuer {} Stuetzen", started.elapsed(), made.len());
        let pillars: Vec<_> = made.iter().filter(|p| p.style.as_deref() == Some("pillar")).collect();
        let mut sizes = std::collections::BTreeMap::new();
        let mut levels = std::collections::BTreeMap::new();
        for p in &pillars {
            *sizes.entry((p.size.unwrap_or(0.0) * 10.0).round() as i64).or_insert(0) += 1;
            *levels.entry(((p.surface_z * 1000.0).round() as i64, p.landing.clone().unwrap_or_default())).or_insert(0) += 1;
        }
        println!("PILLARS {} sizes {:?}", pillars.len(), sizes);
        println!("PILLAR flaechen (surface_z*1000, landing) -> Anzahl: {:?}", levels.iter().filter(|(_, n)| **n >= 4).collect::<Vec<_>>());
        println!("PILLAR einzelne Hoehen: {}", levels.len());
    }

    #[test]
    fn lowest_points_exclude_the_bed() {
        let world = boxes(&[[10.0, 10.0, 10.0, 20.0, 20.0, 15.0], [10.0, 10.0, 10.0, 50.0, 50.0, 5.0]]);
        let found = Surface::analyse(&world.vertices, &world.indices, 45.0).local_minima(0.3);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0][2], 10.0);
    }
}
