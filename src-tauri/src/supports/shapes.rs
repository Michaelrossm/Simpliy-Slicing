//! Formen: Baum, Faecher, Knotenblech, dazu Pfeiler und Mini auf dem Teil als gerade Saeule. Vom Bett baut Prusa sie.
//! Jeder Ast ist eine Kette waagerechter Kreise, damit jede Schicht einen sauberen Kreis schneidet.
use super::{
    contact::{contact_head, Head, HeadInput},
    field::NUDGE,
    context::{Block, Context, Point, TipStart},
    types::{is_column, Shape, Support},
};
use crate::util::{hypot3, round_up, FastMap};
use std::f64::consts::PI;
use std::sync::{Arc, Mutex};

const BEND_COST: f64 = 5.0; // mm: ein Knick muss mindestens so viel Weg sparen
const LANDING_COST: f64 = 3.0; // mm: Auflage auf dem Teil hinterlaesst Spuren
const MERGE_DISTANCE: f64 = 14.0; // mm: Reichweite der ersten Vereinigungen und aller niedrigen Teile
const MERGE_FAR: f64 = 40.0; // mm: groesste Reichweite tiefer gelegener Vereinigungen
const MERGE_FAR_SHARE: f64 = 0.6; // Reichweite je mm Hoehe: darueber laege die Vereinigung zu nah am Bett
const MERGE_NEAR_LEVELS: usize = 2; // so viele Runden verbinden erst nur nahe Nachbarn
const MERGE_LEVELS: usize = 8; // hoechstens so viele Vereinigungen uebereinander
const MERGE_MOST: usize = 32; // Spitzen je Stamm: mehr traegt der groesste Stamm nicht sinnvoll
const MERGE_SAVING: f64 = 6.0; // mm, die eine Vereinigung mindestens spart
const BODY_LIMIT: f64 = 2.5; // groesster Stamm = Vielfaches der Astbreite
const GROWTH: f64 = 0.12; // mm Radius je mm Hoehe
/// Groesste freie Laenge je Durchmesser am Fuss: Hoehere Staemme werden nach unten breiter (bis `BODY_LIMIT`).
const SLENDER_FOOT: f64 = 25.0;
/// Steilste Verbreiterung nach unten: 5 Grad (mm Radius je mm Hoehe).
const FOOT_TAPER: f64 = 0.0875;
const TRUNK_ROOM_FACTOR: f64 = 2.0; // Vielfache der Stützlinienbreite: kleinster Stammradius, unter dem die Nachbarbegrenzung der Stämme entfällt
const TRUNK_OVERLAP_FACTOR: f64 = 1.75; // Vielfache der Stützlinienbreite, um die Nachbarstämme einander durchdringen dürfen
/// Gewünschter Stammradius nach der Nachbarbegrenzung. `room`: halbe lichte Weite zum nächsten Fuß, `first`: Radius am Stammkopf.
/// Ab `room − 0,1 ≥ 2 Linienbreiten` darf der Stamm höchstens `room − 0,1 + 1,75 Linienbreiten` erreichen, nie weniger als `first`.
/// Die Schwelle trägt eine Toleranz: Auf dem 4-mm-Raster ist `room − 0,1` rechnerisch 1,7999999 (Fließkomma).
pub(super) fn limited_trunk(wanted: f64, first: f64, room: f64, line_width: f64) -> f64 {
    if room - 0.1 >= TRUNK_ROOM_FACTOR * line_width - 1e-6 {
        wanted.min((room - 0.1 + TRUNK_OVERLAP_FACTOR * line_width).max(first))
    } else {
        wanted
    }
}
const ASIDE: [f64; 4] = [0.6, 1.0, 1.4, 1.8]; // mm, die eine Spitze hoechstens vom Punkt wegrueckt

struct Tip {
    support: usize,
    id: String,
    style: String,
    shape: Shape,
    x: f64,
    y: f64,
    top: f64,
    points: Vec<Point>,
    head: Head,
    /// Neben dem Punkt: bekommt eine eigene gerade Saeule, keinen Strahl und keinen Wandanker.
    aside: bool,
    /// Pfeiler auf dem Teil: nur senkrecht, nie abgeknickt.
    column: bool,
    as_tree: bool,
    done: bool,
    floor: f64,
    /// Ziel-Schlankheit der adaptiven Optimierung (freie Länge je Durchmesser), sonst None.
    slender: Option<f64>,
}

pub struct Route {
    /// Stelle in `contacts`.
    pub support: usize,
    /// Anteil mit Kontakt um den gesetzten Punkt.
    pub reached: f64,
    pub ok: bool,
    pub as_tree: bool,
    pub tip: f64,
    #[cfg_attr(not(test), allow(dead_code))]
    pub floor: f64,
    pub samples: Vec<[f64; 3]>,
}

pub struct Routed {
    pub groups: Vec<SupportGroup>,
    pub segment_contacts: Vec<Arc<[String]>>,
    pub heads: Vec<OwnedHead>,
    pub branches: Vec<Vec<Point>>,
    pub routes: Vec<Route>,
    pub dense: Vec<Block>,
    /// Fuesse auf Bett oder Teil: tragen den Ast und sind keine Kontaktflaeche unter dem Bauteil.
    pub feet: Vec<Block>,
    pub strips: Vec<Block>,
    pub solids: Vec<Block>,
}

#[derive(Clone)]
pub struct OwnedHead {
    pub id: String,
    pub pads: std::ops::Range<usize>,
    pub strips: std::ops::Range<usize>,
    pub solids: std::ops::Range<usize>,
}

struct Output {
    branches: Vec<Vec<Point>>,
    feet: Vec<Block>,
    groups: Vec<SupportGroup>,
    segment_contacts: Vec<Arc<[String]>>,
}

/// Ranges address the unchanged geometry in the owning plan.
#[derive(Clone)]
pub struct SupportGroup {
    pub contacts: Box<[String]>,
    pub branches: std::ops::Range<usize>,
    pub feet: std::ops::Range<usize>,
}

impl Output {
    fn push(&mut self, points: Vec<Point>, ids: impl Iterator<Item = String>) {
        self.branches.push(points);
        self.segment_contacts.push(ids.collect::<Vec<_>>().into());
    }
    fn group<'a>(&mut self, ids: impl Iterator<Item = &'a String>, from: (usize, usize)) {
        let mut ids: Vec<_> = ids.cloned().collect();
        ids.sort_unstable();
        self.groups.push(SupportGroup {
            contacts: ids.into_boxed_slice(),
            branches: from.0..self.branches.len(),
            feet: from.1..self.feet.len(),
        });
    }
}

pub fn route_supports(ctx: &Context, contacts: &[Support], cache: &RouteCache) -> Routed {
    let clock = std::time::Instant::now();
    let mut tips: Vec<Tip> = Vec::new();
    let mut failed = Vec::new();
    // Jeder Kopf haengt nur vom Feld ab, nicht von den anderen: auf alle Kerne verteilen.
    let heads = |support: &Support| -> (Shape, Option<Made>, bool) {
        let shape = Shape::of(support.shape.as_ref());
        if crate::supports::plan::cancelled() { return (shape, None, false); }
        // Kopf zuerst: Ohne echten Kontakt lohnt sich kein Ast, dann stuetzt Prusa die Stelle.
        let mut made = head_at(ctx, support, &shape, None);
        let mut moved = false;
        // Dicht an einer Wand passt keine Spitze senkrecht unter den Punkt oder kein Weg darunter.
        // Ein Pfeiler auf dem Teil waere dort ein Streifen mit schwebenden Schichten, daneben ist meist Platz.
        // Vom Bett aus druckt Prusa auch schmale Pfeiler sauber.
        if support.slim && support.bottom_z > 1e-6 && !made.as_ref().is_some_and(|made| has_way(ctx, &shape, &made.2, true)) {
            if let Some(aside) = head_aside(ctx, support, &shape, true) {
                made = Some(aside);
                moved = true;
            }
        }
        (shape, made, moved)
    };
    let computed: Vec<(Shape, Option<Made>, bool)> = par_map_heavy(contacts, |_, support| heads(support));
    if crate::supports::plan::cancelled() {
        return Routed { groups: Vec::new(), segment_contacts: Vec::new(), heads: Vec::new(), branches: Vec::new(), routes: Vec::new(), dense: Vec::new(), feet: Vec::new(), strips: Vec::new(), solids: Vec::new() };
    }
    for (index, (support, (shape, made, moved))) in contacts.iter().zip(computed).enumerate() {
        match made {
            Some(([x, y], start, points, head)) => tips.push(Tip {
                support: index,
                id: support.id.clone(),
                style: support.style().unwrap_or_default().to_owned(),
                shape,
                x,
                y,
                top: start.top,
                points,
                head,
                aside: moved || is_column(support),
                column: is_column(support),
                as_tree: false,
                done: false,
                floor: 0.0,
                slender: support.extra.get("adaptive").and_then(serde_json::Value::as_str)
                    .map(|goal| super::adaptive::Goal::of(goal).slender_target()).filter(|t| t.is_finite()),
            }),
            None => failed.push(index),
        }
    }

    limit_necks_by_neighbours(ctx, &mut tips);
    crate::supports::plan::profile(&format!("  koepfe {} von {}: {} ms", tips.len(), contacts.len(), clock.elapsed().as_millis()));
    let mut out = Output { branches: Vec::new(), feet: Vec::new(), groups: Vec::new(), segment_contacts: Vec::new() };
    let of_style = |tips: &[Tip], style: &str| -> Vec<usize> {
        (0..tips.len()).filter(|&i| tips[i].style == style && !tips[i].aside).collect()
    };
    let mut tree_tips: Vec<usize> = (0..tips.len()).filter(|&i| tips[i].style == "tree" || tips[i].aside).collect();
    let fans = of_style(&tips, "fan");
    for group in neighbours(&tips, fans) {
        let left = fan(ctx, &mut tips, group, &mut out, cache);
        tree_tips.extend(left);
    }
    let mut towards = None;
    let mut placed: Vec<Placed> = Vec::new();
    let gussets = of_style(&tips, "gusset");
    for index in along_rows(&tips, gussets) {
        let from = (out.branches.len(), out.feet.len());
        match gusset(ctx, &mut tips[index], towards, &mut placed, &mut out) {
            Some(direction) => {
                towards = Some(direction);
                out.group(std::iter::once(&tips[index].id), from);
            }
            None => tree_tips.push(index),
        }
    }
    for &index in &tree_tips {
        let free = contacts[tips[index].support].mixed == Some(true);
        tips[index].as_tree = !free && !matches!(tips[index].style.as_str(), "tree" | "pillar" | "mini");
        // Ersatzstuetze, die auf dem Teil nur mit Knick steht: Sitzt der Kopf wenig daneben, geht es oft senkrecht.
        let tip = &tips[index];
        if tip.as_tree && !has_way(ctx, &tip.shape, &tip.points, false) {
            if let Some(([x, y], start, points, head)) = head_aside(ctx, &contacts[tip.support], &tip.shape, false) {
                let tip = &mut tips[index];
                (tip.x, tip.y, tip.top, tip.points, tip.head) = (x, y, start.top, points, head);
            }
        }
    }
    crate::supports::plan::profile(&format!("  vor Baeumen {} ms", clock.elapsed().as_millis()));
    trees(ctx, &mut tips, &tree_tips, &mut out, cache, None);
    crate::supports::plan::profile(&format!("  Baeume {} ms", clock.elapsed().as_millis()));

    // Auch der Fuss ist Kontaktlage: Duenne Streifen an Schraegen verschluckt eine Wand.
    let feet = out.feet;
    let mut dense = Vec::new();
    let mut solids = Vec::new();
    let mut strips = Vec::new();
    let mut heads = Vec::new();
    for tip in tips.iter().filter(|tip| tip.done) {
        heads.push(OwnedHead {
            id: tip.id.clone(),
            pads: dense.len()..dense.len() + tip.head.dense.len(),
            strips: strips.len()..strips.len() + tip.head.strips.len(),
            solids: solids.len()..solids.len() + tip.head.stem.len(),
        });
        dense.extend_from_slice(&tip.head.dense);
        solids.extend_from_slice(&tip.head.stem);
        strips.extend_from_slice(&tip.head.strips);
    }
    let mut routes: Vec<Route> = tips
        .into_iter()
        .map(|tip| Route { support: tip.support, reached: tip.head.reached, ok: tip.done, as_tree: tip.as_tree, tip: tip.top, floor: tip.floor, samples: tip.head.samples })
        .collect();
    routes.extend(failed.into_iter().map(|support| Route { support, reached: 0.0, ok: false, as_tree: false, tip: 0.0, floor: 0.0, samples: Vec::new() }));
    Routed { groups: out.groups, segment_contacts: out.segment_contacts, heads, branches: out.branches, routes, dense, feet, strips, solids }
}

/// Hälse dicht stehender Spitzen dürfen einander nicht berühren: Sonst verschmelzen sie, und zwischen je vier Hälsen
/// bleibt ein kleiner geschlossener Zwickel, dessen Wandschleife dort beginnt, wo darunter nur der ungefüllte Innenraum
/// der verschmolzenen Hälse liegt (schwebend). Gemessen 2026-12-09 an ueberhang-tisch ×1,6, Kontaktabstand 2 mm:
/// Halsradius 1,3–1,5 mm bei 2,0 mm Achsabstand, rund 4900 schwebende Stellen vor der Reparatur. Wie beim Fuß
/// (`nearest_standing`): höchstens die halbe lichte Weite zum nächsten Nachbarhals, nie unter dem kleinsten druckbaren Radius.
fn limit_necks_by_neighbours(ctx: &Context, tips: &mut [Tip]) {
    let mut order: Vec<usize> = (0..tips.len()).filter(|&i| tips[i].points.len() > 1).collect();
    order.sort_unstable_by(|&a, &b| tips[a].x.total_cmp(&tips[b].x));
    let overlap = |a: &Tip, b: &Tip| {
        let low = |t: &Tip| t.points[t.points.len() - 1][2];
        a.top >= low(b) - 0.5 && b.top >= low(a) - 0.5
    };
    let mut caps = vec![f64::INFINITY; tips.len()];
    for (k, &i) in order.iter().enumerate() {
        let mut best = f64::INFINITY;
        for &j in order[..k].iter().rev() {
            if tips[i].x - tips[j].x > best { break; }
            if overlap(&tips[i], &tips[j]) { best = best.min((tips[i].x - tips[j].x).hypot(tips[i].y - tips[j].y)); }
        }
        for &j in &order[k + 1..] {
            if tips[j].x - tips[i].x > best { break; }
            if overlap(&tips[i], &tips[j]) { best = best.min((tips[i].x - tips[j].x).hypot(tips[i].y - tips[j].y)); }
        }
        caps[i] = (best - 0.2) / 2.0;
    }
    for &i in &order {
        // Kleinster druckbarer Halsradius: 1,5 Linienbreiten (Wand plus Reserve). Die eingestellte Halsbreite wird nur dort verkleinert,
        // wo der Nachbar keinen Platz lässt (gemessen: Standardhals 2,4 mm bei 2 mm Kontaktabstand wäre verschmolzen).
        let cap = caps[i].max(1.5 * ctx.env.line_width);
        for point in tips[i].points.iter_mut() {
            point[3] = point[3].min(cap);
        }
    }
}

type Made = ([f64; 2], TipStart, Vec<Point>, Head);

/// `moved`: Stelle und Unterseite, wenn die Spitze neben dem Punkt steht.
fn head_at(ctx: &Context, support: &Support, shape: &Shape, moved: Option<[f64; 3]>) -> Option<Made> {
    let [x, y, surface] = moved.unwrap_or([support.x, support.y, support.surface_z]);
    let start = ctx.tip(x, y, surface, shape)?;
    let points = ctx.neck(x, y, &start, shape);
    let input = HeadInput {
        x,
        y,
        r: start.r,
        top: start.top,
        neck_low: points[points.len() - 1][2],
        surface,
        shape,
        target: moved.map(|_| [support.x, support.y, support.surface_z]),
    };
    let head = contact_head(ctx, input)?;
    Some(([x, y], start, points, head))
}

fn has_way(ctx: &Context, shape: &Shape, neck: &[Point], bend: bool) -> bool {
    let tan = (shape.branch_angle * PI / 180.0).tan();
    let at = neck[neck.len() - 1];
    straight_route(ctx, at, tan, &[], Search { limit: f64::INFINITY, bend })
        .is_some_and(|route| bend || route.points.iter().all(|p| flat(&at, p) <= 0.05))
}

/// Naechste Stelle neben dem Punkt, von der aus Kontakt und Weg gehen.
fn head_aside(ctx: &Context, support: &Support, shape: &Shape, bend: bool) -> Option<Made> {
    let mut best: Option<(f64, Made)> = None;
    for away in ASIDE {
        for [ux, uy] in ctx.around16 {
            let (x, y) = (support.x + ux * away, support.y + uy * away);
            // Dieselbe Unterseite, nicht irgendeine darueber.
            let near = |z: &f64| (z - support.surface_z).abs();
            let Some(surface) = ctx
                .field
                .crossings(x + NUDGE[0], y + NUDGE[1])
                .into_iter()
                .filter(|&(z, sign)| sign > 0 && near(&z) <= away * 2.75 + 0.3)
                .map(|(z, _)| z)
                .min_by(|a, b| near(a).total_cmp(&near(b)))
            else {
                continue;
            };
            let Some(made) = head_at(ctx, support, shape, Some([x, y, surface])) else { continue };
            // Mehr Kontakt zaehlt, weiter weg und eine andere Hoehe kosten.
            let score = made.3.reached - 0.05 * away - 0.2 * (surface - support.surface_z).abs();
            if best.as_ref().is_some_and(|(most, _)| score <= *most) || !has_way(ctx, shape, &made.2, bend) {
                continue;
            }
            best = Some((score, made));
        }
    }
    best.map(|(_, made)| made)
}

// Baum: gerade zuerst. Aeste werden als ganze Strecken gesucht, nie Millimeter fuer Millimeter.

fn flat(a: &Point, b: &Point) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}

/// Exakte naechste Fussentfernung; sortierte X-Abstaende erlauben einen sicheren vorzeitigen Abbruch.
fn nearest_standing(standing: &[(usize, Point)], own: &Point, index: usize) -> f64 {
    let pivot = standing.partition_point(|(_, p)| p[0] < own[0]);
    let mut best = f64::INFINITY;
    for &(other, p) in standing[..pivot].iter().rev() {
        if own[0] - p[0] > best { break; }
        if other != index { best = best.min(flat(own, &p)); }
    }
    for &(other, p) in &standing[pivot..] {
        if p[0] - own[0] > best { break; }
        if other != index { best = best.min(flat(own, &p)); }
    }
    (best - 0.2) / 2.0
}

#[cfg(test)]
mod nearest_tests {
    use super::*;
    #[test]
    fn sorted_search_matches_exhaustive_search() {
        let mut points: Vec<_> = (0..501).map(|i| (i, [((i * 73) % 127) as f64 - 60.0, ((i * 31) % 173) as f64 - 80.0, 0.0, 1.0])).collect();
        points.sort_unstable_by(|a, b| a.1[0].total_cmp(&b.1[0]));
        for &(id, point) in &points {
            let expected = points.iter().filter(|(other, _)| *other != id).fold(f64::INFINITY, |best, (_, p)| best.min((flat(&point, p) - 0.2) / 2.0));
            assert_eq!(nearest_standing(&points, &point, id), expected);
        }
        assert_eq!(nearest_standing(&[(0, [0.0; 4])], &[0.0; 4], 0), f64::INFINITY);
    }

    #[test]
    fn bounded_candidates_match_stable_sort_including_ties() {
        let data: Vec<(f64, usize)> = (0..1000).map(|i| (((i * 73) % 29) as f64 / 3.0, i)).collect();
        let mut expected = data.clone();
        expected.sort_by(|a, b| a.0.total_cmp(&b.0));
        expected.truncate(5);
        let mut selected = Vec::new();
        for candidate in data { keep_nearest_five(&mut selected, candidate); }
        assert_eq!(selected, expected);
    }
}

fn length(a: &Point, b: &Point) -> f64 {
    hypot3(b[0] - a[0], b[1] - a[1], b[2] - a[2])
}

/// Waagerechte Richtung, None bei senkrecht.
fn heading(a: &Point, b: &Point) -> Option<[f64; 2]> {
    let d = flat(a, b);
    (d > 0.05).then(|| [(b[0] - a[0]) / d, (b[1] - a[1]) / d])
}

fn turns_back(before: [f64; 2], after: Option<[f64; 2]>) -> bool {
    after.is_some_and(|after| before[0] * after[0] + before[1] * after[1] < -0.35)
}

/// Mittlere Laufrichtung zweier vereinigter Aeste, gewichtet nach Spitzen. Kommen sie von beiden Seiten, hebt sie sich auf:
/// Der Stamm darf dann in jede Richtung weiterlaufen und sich weiter unten erneut vereinigen.
fn mean_heading(a: Option<[f64; 2]>, wa: f64, b: Option<[f64; 2]>, wb: f64) -> [f64; 2] {
    let (a, b) = (a.unwrap_or_default(), b.unwrap_or_default());
    [0, 1].map(|k| (a[k] * wa + b[k] * wb) / (wa + wb))
}

/// Radius, den ein Ast oder Stamm mit so vielen Spitzen haben soll.
fn carrying_radius(shape: &Shape, tips: usize) -> f64 {
    let body = shape.body_width / 2.0;
    (body * BODY_LIMIT).min(body * (1.0 + shape.thicken / 100.0 * tips.saturating_sub(1) as f64).sqrt())
}

#[derive(Clone)]
struct Path {
    points: Vec<Point>,
    cost: f64,
    floor: f64,
    pad: Option<Vec<Block>>,
}

/// Nur fuer eine unveraenderte Kollisionsstruktur und einen Planungslauf gueltig.
/// Bitgenaue Schluessel erhalten auch die bisherigen Rundungsentscheidungen.
#[derive(Default)]
pub struct RouteCache(Mutex<FastMap<[u64; 5], Option<Path>>>, Option<(u64, Vec<u8>)>);

type SharedRouteKey = (Vec<u8>, [u64; 5], Vec<[u64; 6]>);

#[derive(Default)]
struct SharedRoutes {
    scene: u64,
    triangles: Vec<[f64; 9]>,
    paths: FastMap<SharedRouteKey, Option<Path>>,
    bytes: usize,
}

static SHARED_ROUTES: Mutex<Option<SharedRoutes>> = Mutex::new(None);

#[cfg(test)]
pub(crate) fn clear_shared_routes() {
    if let Some(cache) = SHARED_ROUTES.lock().unwrap().as_mut() {
        cache.paths.clear();
        cache.bytes = 0;
    }
}

pub fn route_scene(field: &super::field::SolidField) -> Option<u64> {
    let triangles = field.triangles();
    if triangles.len() > 100_000 { return None; }
    let mut shared = SHARED_ROUTES.lock().unwrap();
    let cache = shared.get_or_insert_with(SharedRoutes::default);
    if cache.triangles.len() != triangles.len() || !cache.triangles.iter().zip(triangles).all(|(a,b)|
        a.iter().zip(b).all(|(x,y)| x.to_bits() == y.to_bits())) {
        *cache = SharedRoutes { scene: cache.scene + 1, triangles: triangles.to_vec(), ..SharedRoutes::default() };
    }
    Some(cache.scene)
}

impl RouteCache {
    pub fn for_scene(scene: Option<u64>, env: super::context::Env, bed: super::context::Bed, bed_only: bool) -> Self {
        let shared = scene.and_then(|id| serde_json::to_vec(&(env, bed, bed_only)).ok().map(|key| (id, key)));
        Self(Mutex::new(FastMap::default()), shared)
    }
    pub fn clear(&self) { self.0.lock().unwrap().clear(); }

    fn initial(&self, ctx: &Context, at: Point, tan: f64) -> Option<Path> {
        let key = [at[0].to_bits(), at[1].to_bits(), at[2].to_bits(), at[3].to_bits(), tan.to_bits()];
        if let Some(value) = self.0.lock().unwrap().get(&key).cloned() { return value; }
        // The search travels at most ROUTE_REACH; include foot width, raster and clearance.
        let shared_key = self.1.as_ref().and_then(|(scene, env)| {
            let reach = ROUTE_REACH.min(at[2] * tan).max(0.0) + 2.0 * at[3] + 3.0 * ctx.env.line_width + ctx.env.xy_gap + 2.0;
            if !reach.is_finite() || reach > 100.0 { return None; }
            let posts = ctx.field.nearby_posts(at[0], at[1], reach)?;
            Some((*scene, (env.clone(), key, posts)))
        });
        let saved = shared_key.as_ref().and_then(|(scene, key)| {
            let guard = SHARED_ROUTES.lock().unwrap();
            guard.as_ref().filter(|cache| cache.scene == *scene)?.paths.get(key).cloned()
        });
        let result = saved.clone().unwrap_or_else(|| straight_route(ctx, at, tan, &[], Search { limit: f64::INFINITY, bend: true }));
        if !crate::supports::plan::cancelled() {
            let mut cache = self.0.lock().unwrap();
            if cache.len() < 8192 { cache.insert(key, result.clone()); }
            drop(cache);
            if let (None, Some((scene, key))) = (saved, shared_key) {
                let mut guard = SHARED_ROUTES.lock().unwrap();
                if let Some(cache) = guard.as_mut().filter(|cache| cache.scene == scene) {
                    let bytes = 256 + key.0.capacity() + key.2.capacity() * 48
                        + result.as_ref().map_or(0, |p| p.points.capacity() * 32 + p.pad.as_ref().map_or(0, |pad| pad.capacity() * 48));
                    if cache.bytes + bytes > 48 * 1024 * 1024 {
                        cache.paths.clear();
                        cache.bytes = 0;
                    }
                    if let std::collections::hash_map::Entry::Vacant(slot) = cache.paths.entry(key) {
                        slot.insert(result.clone());
                        cache.bytes += bytes;
                    }
                }
            }
        }
        result
    }
}

impl Path {
    fn to_bed(points: Vec<Point>, cost: f64) -> Path {
        Path { points, cost, floor: 0.0, pad: None }
    }
}

struct Search {
    limit: f64,
    bend: bool,
}

const ROUTE_REACH: f64 = 40.0;

/// Reihenfolge: senkrecht (Bett oder Teil), eine Gerade zum Bett, hoechstens ein Knick.
/// `incoming`: Richtungen der ankommenden Aeste. Zurueck geht es nie.
fn straight_route(ctx: &Context, at: Point, tan: f64, incoming: &[[f64; 2]], search: Search) -> Option<Path> {
    if crate::supports::plan::cancelled() { return None; }
    let [x, y, z, r] = at;
    if z <= 1e-6 {
        return Some(Path::to_bed(vec![at], 0.0));
    }
    let down = [x, y, 0.0, r];
    if ctx.on_bed(x, y, r) && ctx.clear(at, down) {
        return Some(Path::to_bed(vec![at, down], z));
    }
    if let Some(below) = ctx.landing(at) {
        let cost = z - below.foot[2] + LANDING_COST;
        return Some(Path { points: vec![at, below.foot], cost, floor: below.floor, pad: Some(below.pad) });
    }

    let mut best: Option<Path> = None;
    let most = ROUTE_REACH.min(z * tan);
    for [ux, uy] in ctx.around24 {
        if crate::supports::plan::cancelled() { return None; }
        if incoming.iter().any(|&before| turns_back(before, Some([ux, uy]))) {
            continue;
        }
        let mut d = 0.5;
        while d <= most {
            if crate::supports::plan::cancelled() { return None; }
            let here = d;
            d += if d < 6.0 { 0.5 } else if d < 16.0 { 1.0 } else { 2.0 };
            let steep = here / tan;
            let arrive = (z - steep).max(0.0);
            let bed_cost = z.hypot(here);
            let bent_cost = steep.hypot(here) + BEND_COST;
            let best_cost = best.as_ref().map_or(f64::INFINITY, |b| b.cost);
            // Billiger als so wird es in dieser Richtung nicht mehr.
            if bed_cost.min(if search.bend { bent_cost } else { f64::INFINITY }) >= search.limit.min(best_cost) {
                break;
            }
            let (tx, ty) = (x + ux * here, y + uy * here);
            if !ctx.on_bed(tx, ty, r) {
                break;
            }
            let ground = [tx, ty, 0.0, r];
            if bed_cost < best_cost && ctx.clear(at, ground) {
                best = Some(Path::to_bed(vec![at, ground], bed_cost));
                break;
            }
            if !search.bend || arrive < 0.5 || bent_cost >= best_cost {
                continue;
            }
            let turn = [tx, ty, arrive, r];
            if !ctx.clear(at, turn) {
                continue;
            }
            let to_bed = bent_cost + arrive;
            if to_bed < best_cost && ctx.clear(turn, ground) {
                best = Some(Path::to_bed(vec![at, turn, ground], to_bed));
                break;
            }
            // Der Fuß liegt nie über dem Knick: Billiger als das kann eine Auflage hier nicht werden, die teure Suche entfällt.
            if bent_cost + LANDING_COST >= best_cost {
                continue;
            }
            let Some(rest) = ctx.landing_within(turn, best_cost - bent_cost - LANDING_COST) else { continue };
            let to_part = bent_cost + arrive - rest.foot[2] + LANDING_COST;
            if to_part < best_cost {
                best = Some(Path { points: vec![at, turn, rest.foot], cost: to_part, floor: rest.floor, pad: Some(rest.pad) });
            }
        }
    }
    best
}

/// Stamm unterhalb einer Vereinigung allmaehlich dicker, soweit Platz ist.
pub(super) fn thickened(ctx: &Context, points: &[Point], wanted: f64, landed: bool) -> Vec<Point> {
    let mut r = points[0][3];
    if wanted <= r + 0.01 {
        return points.to_vec();
    }
    let mut out = vec![points[0]];
    let mut a = points[0];
    let last = points.len().saturating_sub(if landed { 2 } else { 1 }); // Das Stueck bis zur Auflage bleibt, wie es geprueft ist.
    for (i, &b) in points.iter().enumerate().skip(1) {
        let drop = a[2] - b[2];
        let grown = if i <= last { wanted.min(r + GROWTH * drop) } else { r };
        if grown > r + 0.01 {
            let share = ((grown - r) / GROWTH / drop).min(1.0);
            let full = [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share, grown];
            let end = [b[0], b[1], b[2], grown];
            let fits = if share > 0.999 { ctx.clear(a, end) } else { ctx.clear(a, full) && ctx.clear(full, end) };
            if fits {
                if share <= 0.999 {
                    out.push(full);
                }
                out.push(end);
                a = end;
                r = grown;
                continue;
            }
        }
        // Der weitergetragene (dickere) Radius ist für dieses Stück noch nicht geprüft: Der Weg wurde nur mit dem ursprünglichen
        // Radius gesucht. Gemessen 2026-12-08 an organisch-figur (Ziel ausgewogen): Stamm r 0,70 → 1,32 mm am Knick verdickt,
        // das senkrechte Stück zum Bett streifte mit 1,32 mm das Bauteil (~500 verschmolzene und ~500 zu nahe Bahnen).
        let carried = [b[0], b[1], b[2], r.min(if i <= last { r } else { b[3] })];
        let unchanged = a == points[i - 1] && carried == b;
        if unchanged || ctx.clear(a, carried) {
            a = carried;
            out.push(a);
            continue;
        }
        // Verjüngen auf den ursprünglichen Radius: dick bis p, Übergang mit der Wachstumsneigung bis q, dann wie geprüft bis b.
        // Gesucht wird der tiefste freie Übergang (die Prüfung eines Stücks gilt für seinen größten Radius).
        if b[3] < carried[3] && a[2] > b[2] {
            let lerp = |s: f64, radius: f64| [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s, radius];
            let taper = ((carried[3] - b[3]) / GROWTH / (a[2] - b[2])).min(1.0);
            let found = (0..=20).rev().map(|k| f64::from(k) / 20.0 * (1.0 - taper)).find_map(|s| {
                let (p, q) = (lerp(s, carried[3]), lerp(s + taper, b[3]));
                (ctx.clear(a, p) && ctx.clear(p, q) && ctx.clear(q, b)).then_some((p, q))
            });
            if let Some((p, q)) = found {
                for point in [p, q, b] {
                    if out.last() != Some(&point) { out.push(point); }
                }
                a = b;
                r = b[3];
                continue;
            }
        }
        // Sonst bleibt der geprüfte Weg ohne Verdickung.
        return points.to_vec();
    }
    out
}

/// Neigung des Uebergangs zwischen Vereinigung und Stamm (mm Radius je mm Hoehe).
const COLLAR: f64 = 0.4;

/// Beginnt den Weg genau mit `radius` und geht erst darunter stetig in seinen eigenen Radius ueber. Aeste und Stamm sind hohl:
/// Spraenge der Radius an der Vereinigung, stuende die Wand der Aeste ueber dem Hohlraum oder neben dem Stamm in der Luft
/// (am G-Code nachgewiesen: Stamm r 2,7 unter Aesten r 2,2). Schmaler als geprueft ist immer frei; breiter prueft `junction`.
pub(super) fn collared(points: &[Point], radius: f64) -> Vec<Point> {
    let (Some(&a), Some(&b)) = (points.first(), points.get(1)) else { return points.to_vec() };
    let drop = a[2] - b[2];
    let first = [a[0], a[1], a[2], radius];
    if (a[3] - radius).abs() < 0.01 || drop < 1e-6 { return points.to_vec(); }
    // Bis dahin hat der Uebergang den eigenen Radiusverlauf (hoechstens `GROWTH` steil) erreicht.
    let need = (a[3] - radius).abs() / COLLAR;
    let share = (need / drop).min(1.0);
    let turn = [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] - drop * share, a[3] + (b[3] - a[3]) * share];
    let mut out = vec![first, turn];
    out.extend_from_slice(&points[if share > 0.999 { 2 } else { 1 }..]);
    out
}

/// Ist der breitere Beginn `radius` am Anfang der Strecke `a`–`b` frei und lang genug fuer den Uebergang?
fn collar_fits(ctx: &Context, a: Point, b: Point, radius: f64) -> bool {
    if radius <= a[3] + 0.01 { return true; }
    let drop = a[2] - b[2];
    let need = (radius - a[3]) / COLLAR;
    if drop < need { return false; }
    let at = |share: f64| [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] - drop * share, radius];
    ctx.clear(at(0.0), at(need / drop))
}

/// Groesste Auflage auf dem Teil als Vielfaches der Astbreite: Breiter hinterliesse sie unnoetig grosse Spuren.
const LANDED_LIMIT: f64 = 1.8;

/// Breitere Auflage auf dem Teil fuer einen vereinigten, senkrechten Stamm; None, wenn dort kein Platz ist.
fn broad_landing(ctx: &Context, points: &[Point], wanted: f64) -> Option<super::context::Landing> {
    let [at, foot] = [points[0], points[1]];
    [1.0, 0.7, 0.4].into_iter().map(|share| at[3] + (wanted - at[3]) * share).filter(|r| *r > at[3] + 0.1).find_map(|r| {
        ctx.landing([foot[0], foot[1], at[2], r]).filter(|below| (below.foot[3] - r).abs() < 1e-9 && at[2] - below.foot[2] > r)
    })
}

/// Stamm gleichmaessig zum Fuss hin breiter bis `wanted`. Jedes Stueck wird geprueft; passt es nicht, wird der Zuwachs
/// kleiner, zuletzt bleibt der gepruefte Weg.
pub(super) fn widened_to_foot(ctx: &Context, points: &[Point], wanted: f64, landed: bool) -> Vec<Point> {
    let last = points.len().saturating_sub(if landed { 2 } else { 1 });
    if last == 0 { return points.to_vec(); }
    let drop = points[0][2] - points[last][2];
    let extra = (wanted - points[last][3]).min(FOOT_TAPER * drop);
    for share in [1.0, 0.7, 0.4] {
        let extra = extra * share;
        if extra < 0.05 { break; }
        let out: Vec<Point> = points.iter().enumerate().map(|(i, p)| {
            let grown = if i <= last { p[3] + extra * (points[0][2] - p[2]) / drop } else { p[3] };
            [p[0], p[1], p[2], grown]
        }).collect();
        if out[..=last].windows(2).all(|w| ctx.clear(w[0], w[1])) { return out; }
    }
    points.to_vec()
}

#[derive(Clone)]
struct Node {
    /// Dickster ankommender Ast: So breit beginnt der Stamm darunter, wo Platz ist.
    thick: f64,
    at: Point,
    tan: f64,
    shape: Shape,
    tips: Vec<usize>,
    parts: Vec<(Vec<Point>, Arc<[usize]>)>,
    incoming: Vec<[f64; 2]>,
    route: Option<Path>,
}

/// `work` auf alle Kerne verteilen, Reihenfolge bleibt erhalten.
/// Die Arbeit wird dynamisch verteilt (jeder Kern holt sich den nächsten Eintrag): Wege sind unterschiedlich teuer, feste Blöcke ließen Kerne leer warten.
pub(crate) fn par_map<T: Sync, R: Send>(items: &[T], work: impl Fn(usize, &T) -> R + Sync) -> Vec<R> {
    par_map_with(items, 8, work)
}

/// Wie `par_map`, aber für wenige teure Aufgaben (ganze Wegsuchen, Kontaktinseln): schon ab zwei Aufgaben je ein Thread.
pub(crate) fn par_map_heavy<T: Sync, R: Send>(items: &[T], work: impl Fn(usize, &T) -> R + Sync) -> Vec<R> {
    par_map_with(items, 1, work)
}

fn par_map_with<T: Sync, R: Send>(items: &[T], per_worker: usize, work: impl Fn(usize, &T) -> R + Sync) -> Vec<R> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let token = crate::supports::plan::view_token();
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get()).min(items.len().div_ceil(per_worker).max(1));
    if workers <= 1 {
        return items.iter().enumerate().map(|(i, item)| work(i, item)).collect();
    }
    // Kleine Häppchen: wenige Zugriffe auf den Zähler, aber gute Verteilung.
    let grain = (items.len() / (workers * 16)).clamp(1, 32);
    let next = AtomicUsize::new(0);
    let mut parts: Vec<(usize, Vec<R>)> = std::thread::scope(|scope| {
        let jobs: Vec<_> = (0..workers)
            .map(|_| {
                let (work, next) = (&work, &next);
                scope.spawn(move || {
                    crate::supports::plan::set_view_token(token);
                    let mut done: Vec<(usize, Vec<R>)> = Vec::new();
                    loop {
                        let start = next.fetch_add(grain, Ordering::Relaxed);
                        if start >= items.len() { break; }
                        let end = (start + grain).min(items.len());
                        done.push((start, (start..end).map(|i| work(i, &items[i])).collect()));
                    }
                    crate::supports::plan::end_view();
                    done
                })
            })
            .collect();
        jobs.into_iter().flat_map(|job| job.join().expect("Berechnung")).collect()
    });
    parts.sort_unstable_by_key(|(start, _)| *start);
    parts.into_iter().flat_map(|(_, part)| part).collect()
}

/// Runde fuer Runde die besten Paare vereinigen, bis nichts mehr lohnt.
fn joined_up(ctx: &Context, mut nodes: Vec<Node>, tips: &[Tip]) -> Vec<Node> {
    for level in 0..MERGE_LEVELS {
        if crate::supports::plan::cancelled() { break; }
        let stage = std::time::Instant::now();
        let merges = join_candidates(ctx, &nodes, tips, level >= MERGE_NEAR_LEVELS);
        crate::supports::plan::profile(&format!("    Baum Vereinigung {level}: {} Kandidaten, {} ms", merges.len(), stage.elapsed().as_millis()));
        if merges.is_empty() {
            if level < MERGE_NEAR_LEVELS { continue; }
            break;
        }
        let mut taken = vec![false; nodes.len()];
        let mut joined = Vec::new();
        for merge in merges {
            if taken[merge.a] || taken[merge.b] {
                continue;
            }
            taken[merge.a] = true;
            taken[merge.b] = true;
            joined.push(merge.node);
        }
        let mut next: Vec<Node> = nodes.into_iter().zip(taken).filter(|(_, taken)| !taken).map(|(node, _)| node).collect();
        next.extend(joined);
        nodes = next;
    }
    nodes
}

/// `fan`: ein schon gebauter Faecher; dann wird nicht gesucht und vereinigt, nur hingestellt.
fn trees(ctx: &Context, tips: &mut [Tip], members: &[usize], out: &mut Output, cache: &RouteCache, fan: Option<Node>) {
    let timing = std::time::Instant::now();
    let search = || -> Vec<Node> {
        let nodes: Vec<Node> = par_map_heavy(members, |_, &index| {
            let tip = &tips[index];
            let at = tip.points[tip.points.len() - 1];
            let tan = (tip.shape.branch_angle * PI / 180.0).tan();
            let route = cache.initial(ctx, at, tan);
            Node { thick: at[3], at, tan, shape: tip.shape, tips: vec![index], parts: vec![(tip.points.clone(), Arc::from([index]))], incoming: Vec::new(), route }
        });
        crate::supports::plan::profile(&format!("    Baum Startwege: {} Knoten, {} ms", nodes.len(), timing.elapsed().as_millis()));
        joined_up(ctx, nodes, tips)
    };
    let nodes = match fan {
        Some(node) => vec![node],
        None => search(),
    };
    if crate::supports::plan::cancelled() { return; }

    let mut standing: Vec<(usize, Point)> = nodes
        .iter()
        .enumerate()
        .filter_map(|(i, node)| node.route.as_ref().filter(|route| route.pad.is_none()).map(|route| (i, route.points[route.points.len() - 1])))
        .collect();
    standing.sort_unstable_by(|a, b| a.1[0].total_cmp(&b.1[0]));
    // Stammradius je Knoten. Adaptiv: nach der tatsächlichen freien Länge (Vereinigung bis Fuß bzw. bis zur Strebe),
    // nicht nach der Gesamthöhe; höchstens bis zur üblichen Stammgrenze.
    let plain: Vec<f64> = nodes.iter().map(|node| carrying_radius(&node.shape, node.tips.len())).collect();
    let targets: Vec<Option<f64>> = nodes.iter().map(|node| node.tips.iter().filter_map(|&t| tips[t].slender).reduce(f64::min)).collect();
    let joined: Vec<f64> = nodes.iter().filter(|n| n.tips.len() > 1 && n.route.is_some())
        .map(|n| n.at[2] / n.tips.iter().map(|&t| tips[t].top).fold(1e-6, f64::max)).collect();
    crate::supports::plan::profile(&format!("    Baum Stämme: {} für {} Spitzen, {} vereinigt, unterste Vereinigung im Mittel bei {:.0} % der Höhe, höchstens {} Spitzen",
        nodes.len(), members.len(), joined.len(), 100.0 * joined.iter().sum::<f64>() / joined.len().max(1) as f64, nodes.iter().map(|n| n.tips.len()).max().unwrap_or(0)));
    let braces = brace_pairs(ctx, &nodes, &plain, &targets);
    if !braces.is_empty() { crate::supports::plan::profile(&format!("    Querverstrebungen: {} Paare", braces.len())); }
    let mut braced = vec![false; nodes.len()];
    for brace in &braces { braced[brace.a] = true; braced[brace.b] = true; }
    for (i, node) in nodes.iter().enumerate() {
        // Ohne vernuenftigen Weg druckt Prusa dort einen geraden Pfeiler.
        let Some(route) = &node.route else { continue };
        // Pfeiler knicken nie ab. Ersatzstützen für Fächer und Knotenblech bis zum Bett auch nicht: Dort übernimmt Prusas gerader
        // Pfeiler. Enden sie auf dem Teil, dürfen sie einmal abknicken, denn Prusas Pfeiler hinge auf Schrägen teils in der
        // Luft (am G-Code nachgewiesen 2026-12-26, Stützenteil, Fächer).
        if node.tips.iter().any(|&t| tips[t].column || (tips[t].as_tree && route.pad.is_none()))
            && route.points.iter().any(|p| flat(&route.points[0], p) > 0.05) { continue; }
        let from = (out.branches.len(), out.feet.len());
        let body = node.shape.body_width / 2.0;
        let mut wanted = plain[i];
        if let Some(target) = targets[i] {
            let free: f64 = route.points.windows(2).map(|pair| length(&pair[0], &pair[1])).sum();
            // Eine Querverstrebung in halber Höhe halbiert die freie Knicklänge.
            let free = if braced[i] { free / 2.0 } else { free };
            wanted = wanted.max((free / target / 2.0).min(body * BODY_LIMIT));
        }
        // Dicht stehende, verdickte Stämme schließen hohle Zwickel ein, deren Wände dort beginnen, wo darunter nur der ungefüllte
        // Stamminnenraum liegt (gemessen 2026-12-09 an ueberhang-tisch ×1,6, Abstand 2 mm: r 2,64 und 2,37 bei 4,47 mm Achsabstand).
        // Getrennte Pfosten (Radiussumme = Abstand − 0,2) beseitigen das, kosten aber 13 % Druckzeit (Fahrwege, 15 h 02 → 17 h 03).
        // Gemessen: Eine Durchdringung bis 1,0 mm (1,75 Linienbreiten je Seite über der lichten Weite) beseitigt die Zwickel ebenso, bei +0,3 % Druckzeit.
        let own = route.points[route.points.len() - 1];
        let room = if route.pad.is_none() { nearest_standing(&standing, &own, i) } else { f64::INFINITY };
        // Unter dem Mindestradius (2 Linienbreiten) bleibt es bei den dicht verschmolzenen Stämmen. Gemessen 2026-12-09 (ueberhang-tisch ×2,
        // Kontaktabstand 1,4 mm, 8275 Stützen): mit Begrenzung ab 2 Linienbreiten 1 statt 112 Befunde (+12 % Druckzeit, +22 % Filament),
        // ohne Durchdringung und mit 1,8 mm Schwelle dagegen +28 % Filament, G-Code über 250 MB (nicht prüfbar), Engine 13,6 GB.
        wanted = limited_trunk(wanted, route.points[0][3], room, ctx.env.line_width);
        let landed = route.pad.is_some();
        // Auf dem Teil: Die Auflage waechst mit, sonst stuende ein Stamm mit vielen Spitzen auf einem einzelnen Astfuss.
        let broad = (landed && node.tips.len() > 1 && route.points.len() == 2).then(|| broad_landing(ctx, &route.points, wanted.min(body * LANDED_LIMIT))).flatten();
        let mut points = match &broad {
            Some(below) => vec![[route.points[0][0], route.points[0][1], route.points[0][2], below.foot[3]], below.foot],
            None => {
                let start = node.thick.min(wanted);
                let last = route.points.len() - if landed { 2 } else { 1 };
                let thick: Vec<Point> = route.points.iter().enumerate().map(|(i, p)| [p[0], p[1], p[2], if i <= last { start } else { p[3] }]).collect();
                if last > 0 && start > route.points[0][3] + 0.01 && thick[..=last].windows(2).all(|w| ctx.clear(w[0], w[1])) {
                    thickened(ctx, &thick, wanted, landed)
                } else {
                    thickened(ctx, &route.points, wanted, landed)
                }
            }
        };
        // Ohne Optimierungsziel: hohe Staemme nach unten breiter, damit sie beim Drucken nicht schwingen.
        if targets[i].is_none() {
            let free: f64 = points.windows(2).map(|pair| length(&pair[0], &pair[1])).sum();
            let foot = limited_trunk((free / SLENDER_FOOT / 2.0).min(body * BODY_LIMIT), points[points.len() - 1][3], room, ctx.env.line_width);
            points = widened_to_foot(ctx, &points, foot, landed);
        }
        if node.tips.len() > 1 { points = collared(&points, node.thick); }
        for (part, owners) in node.parts.iter().filter(|(part, _)| part.len() > 1) {
            out.push(part.clone(), owners.iter().map(|&t| tips[t].id.clone()));
        }
        if points.len() > 1 {
            out.push(points.clone(), node.tips.iter().map(|&t| tips[t].id.clone()));
        }
        match &route.pad {
            Some(pad) => out.feet.extend_from_slice(broad.as_ref().map_or(pad, |below| &below.pad)),
            None => {
                // Kurze Stuetzen brauchen keinen breiten Fuss, benachbarte wuerden zu einem hohlen Klotz verschmelzen.
                let highest = node.tips.iter().map(|&t| tips[t].top).fold(f64::NEG_INFINITY, f64::max);
                if highest >= 2.0 * node.shape.base_height {
                    // Fuesse duerfen sich nicht beruehren, sonst entstehen hohle Zwickel mit schwebenden Waenden.
                    let own = route.points[route.points.len() - 1];
                    let room = nearest_standing(&standing, &own, i);
                    let shape = if targets[i].is_none() { footed(&node.shape, points[points.len() - 1][3], highest) } else { node.shape };
                    if let Some(base) = ctx.flare(&points, &shape, room) {
                        out.push(base, node.tips.iter().map(|&t| tips[t].id.clone()));
                    }
                }
            }
        }
        for &tip in &node.tips {
            tips[tip].done = true;
            tips[tip].floor = broad.as_ref().map_or(route.floor, |below| below.floor);
        }
        out.group(node.tips.iter().map(|&i| &tips[i].id), from);
    }
    // Querverstrebungen als eigene Gruppe beider Stämme: Wird einer der Stämme gelöscht, fällt die Strebe mit weg.
    for brace in braces {
        let from = (out.branches.len(), out.feet.len());
        let ids: Vec<String> = nodes[brace.a].tips.iter().chain(&nodes[brace.b].tips).map(|&t| tips[t].id.clone()).collect();
        for diagonal in brace.diagonals {
            out.push(diagonal.to_vec(), ids.iter().cloned());
        }
        out.group(ids.iter(), from);
    }
}

/// Fuss passend zu Stamm und Hoehe: mindestens wie eingestellt, sonst 1,5 Stammbreiten und 4 % der Hoehe.
/// Die Fusshoehe waechst mit, damit die Schraege nicht flacher als 45 Grad wird.
fn footed(shape: &Shape, trunk: f64, height: f64) -> Shape {
    let base_width = shape.base_width.max((3.0 * trunk + 0.04 * height).min(24.0));
    let base_height = shape.base_height.max((base_width / 2.0 - trunk).min(shape.base_height.max(6.0)));
    Shape { base_width: base_width.min(2.0 * (trunk + base_height).max(shape.base_width / 2.0)), base_height, ..*shape }
}

/// Größte Neigung einer Strebe gegen die Senkrechte (Grad): steiler als jeder übliche Überhang, damit jede Schicht auf
/// der vorigen liegt.
const BRACE_ANGLE: f64 = 40.0;
const BRACE_MIN_GAP: f64 = 2.0; // mm zwischen den Stammachsen
const BRACE_MAX_GAP: f64 = 12.0;

struct Brace {
    a: usize,
    b: usize,
    diagonals: Vec<[Point; 2]>,
}

/// Lage einer Stammachse auf Höhe `z` (Punkte von oben nach unten).
fn axis_at(points: &[Point], z: f64) -> Option<Point> {
    points.windows(2).find_map(|pair| {
        let (hi, lo) = (pair[0], pair[1]);
        if z > hi[2] + 1e-9 || z < lo[2] - 1e-9 { return None; }
        let f = if (hi[2] - lo[2]).abs() < 1e-9 { 0.0 } else { (hi[2] - z) / (hi[2] - lo[2]) };
        Some([hi[0] + (lo[0] - hi[0]) * f, hi[1] + (lo[1] - hi[1]) * f, z, hi[3] + (lo[3] - hi[3]) * f])
    })
}

/// Paare hoher, frei stehender Stämme, bei denen ein X-Kreuz in halber Höhe weniger Material kostet als die
/// Verdickung, die die Ziel-Schlankheit sonst verlangt. Nur mit adaptivem Ziel; ohne Ziel bleibt alles wie bisher.
fn brace_pairs(ctx: &Context, nodes: &[Node], plain: &[f64], targets: &[Option<f64>]) -> Vec<Brace> {
    // Kandidaten: auf dem Bett stehend (kein Fuß auf dem Teil), mit Ziel und mit nötiger Verdickung.
    struct Trunk { index: usize, top: f64, foot: f64, free: f64, target: f64, plain: f64, base: f64, at: Point }
    let mut trunks: Vec<Trunk> = Vec::new();
    for (index, node) in nodes.iter().enumerate() {
        let (Some(route), Some(target)) = (&node.route, targets[index]) else { continue };
        if route.pad.is_some() || route.points.len() < 2 { continue; }
        let free: f64 = route.points.windows(2).map(|pair| length(&pair[0], &pair[1])).sum();
        let need = free / target / 2.0;
        if need <= plain[index] * 1.05 { continue; }
        let top = route.points[0][2];
        let foot = route.points[route.points.len() - 1][2];
        let at = route.points[route.points.len() - 1];
        trunks.push(Trunk { index, top, foot, free, target, plain: plain[index], base: node.shape.base_height, at });
    }
    trunks.sort_unstable_by(|a, b| a.at[0].total_cmp(&b.at[0]));
    let tan = (BRACE_ANGLE * PI / 180.0).tan();
    let radius = (1.5 * ctx.env.line_width).max(0.6);
    let mut used = vec![false; trunks.len()];
    let mut out = Vec::new();
    for i in 0..trunks.len() {
        if used[i] { continue; }
        let mut best: Option<(f64, usize, Vec<[Point; 2]>)> = None;
        for j in (i + 1)..trunks.len() {
            if trunks[j].at[0] - trunks[i].at[0] > BRACE_MAX_GAP { break; }
            if used[j] { continue; }
            let (a, b) = (&trunks[i], &trunks[j]);
            let low = a.foot.max(b.foot) + 2.0 * a.base.max(b.base) + 1.0;
            let high = a.top.min(b.top) - 1.0;
            let mid = (a.foot.max(b.foot) + a.top.min(b.top)) / 2.0;
            let (Some(pa), Some(pb)) = (axis_at(&nodes[a.index].route.as_ref().unwrap().points, mid), axis_at(&nodes[b.index].route.as_ref().unwrap().points, mid)) else { continue };
            let gap = (pa[0] - pb[0]).hypot(pa[1] - pb[1]);
            if !(BRACE_MIN_GAP..=BRACE_MAX_GAP).contains(&gap) { continue; }
            let rise = gap / tan;
            let (z0, z1) = (mid - rise / 2.0, mid + rise / 2.0);
            if z0 < low || z1 > high { continue; }
            let ends = [axis_at(&nodes[a.index].route.as_ref().unwrap().points, z0), axis_at(&nodes[a.index].route.as_ref().unwrap().points, z1),
                axis_at(&nodes[b.index].route.as_ref().unwrap().points, z0), axis_at(&nodes[b.index].route.as_ref().unwrap().points, z1)];
            let [Some(a0), Some(a1), Some(b0), Some(b1)] = ends else { continue };
            let with = |p: Point| [p[0], p[1], p[2], radius];
            let diagonals = vec![[with(a1), with(b0)], [with(b1), with(a0)]];
            // Oben beginnt jede Diagonale im Stamm; Wegprüfung gegen das Bauteil wie bei Ästen.
            if !diagonals.iter().all(|d| ctx.clear(d[0], d[1])) { continue; }
            // Material: Verdickung beider Stämme gegen Strebe plus halbierte Verdickung.
            let thick = |t: &Trunk, free: f64| { let r = (free / t.target / 2.0).max(t.plain); PI * (r * r - t.plain * t.plain) * t.free };
            let without = thick(a, a.free) + thick(b, b.free);
            let brace_volume: f64 = diagonals.iter().map(|d| PI * radius * radius * length(&d[0], &d[1])).sum();
            let with_brace = thick(a, a.free / 2.0) + thick(b, b.free / 2.0) + brace_volume;
            if with_brace >= without { continue; }
            let saving = without - with_brace;
            if best.as_ref().is_none_or(|(s, _, _)| saving > *s) { best = Some((saving, j, diagonals)); }
        }
        if let Some((_, j, diagonals)) = best {
            used[i] = true;
            used[j] = true;
            out.push(Brace { a: trunks[i].index, b: trunks[j].index, diagonals });
        }
    }
    out
}

struct Merge {
    a: usize,
    b: usize,
    saving: f64,
    node: Node,
}

fn keep_nearest_five(near: &mut Vec<(f64, usize)>, candidate: (f64, usize)) {
    // Wie der bisherige stabile Sort: Gleichstaende behalten die urspruengliche Reihenfolge.
    let at = near.partition_point(|entry| entry.0.total_cmp(&candidate.0) != std::cmp::Ordering::Greater);
    if at < 5 {
        near.insert(at, candidate);
        near.truncate(5);
    }
}

/// Nachbarn, die mit zwei geraden Aesten und einem Stamm deutlich kuerzer werden, beste zuerst.
/// `far`: auch weiter entfernte Staemme, je hoeher desto weiter. So laufen hohe Stuetzen auch weiter unten zusammen.
fn join_candidates(ctx: &Context, nodes: &[Node], tips: &[Tip], far: bool) -> Vec<Merge> {
    let widest = if far { MERGE_FAR } else { MERGE_DISTANCE };
    let reach = |z: f64| if far { (MERGE_FAR_SHARE * z).clamp(MERGE_DISTANCE, MERGE_FAR) } else { MERGE_DISTANCE };
    // Nur echte Baeume wachsen zusammen. Ersatz fuer Faecher und Knotenblech bleibt einzeln und gerade.
    let open: Vec<usize> = (0..nodes.len())
        .filter(|&i| nodes[i].route.is_some() && !nodes[i].tips.iter().any(|&t| tips[t].as_tree || tips[t].aside))
        .collect();
    let cell = |x: f64, y: f64| ((x / widest).floor() as i32, (y / widest).floor() as i32);
    let mut cells: FastMap<(i32, i32), Vec<usize>> = FastMap::default();
    for (i, &node) in open.iter().enumerate() {
        cells.entry(cell(nodes[node].at[0], nodes[node].at[1])).or_default().push(i);
    }
    let per_node = par_map_heavy(&open, |i, &a| {
        let mut found = Vec::new();
        if crate::supports::plan::cancelled() { return found; }
        let at = nodes[a].at;
        let mut near = Vec::new();
        for dx in -1..=1 {
            for dy in -1..=1 {
                let key = cell(at[0] + f64::from(dx) * widest, at[1] + f64::from(dy) * widest);
                for &j in cells.get(&key).map_or(&[][..], Vec::as_slice) {
                    let other = &nodes[open[j]];
                    let d = flat(&at, &other.at);
                    if j > i && d <= reach(at[2].min(other.at[2])) && nodes[a].tips.len() + other.tips.len() <= MERGE_MOST {
                        keep_nearest_five(&mut near, (d, open[j]));
                    }
                }
            }
        }
        for &(_, b) in near.iter().take(5) {
            if crate::supports::plan::cancelled() { break; }
            if let Some((saving, node)) = junction(ctx, &nodes[a], &nodes[b]) {
                found.push(Merge { a, b, saving, node });
            }
        }
        found
    });
    let mut found: Vec<Merge> = per_node.into_iter().flatten().collect();
    found.sort_by(|p, q| q.saving.total_cmp(&p.saving));
    found
}

fn junction(ctx: &Context, a: &Node, b: &Node) -> Option<(f64, Node)> {
    let (least, least_share) = (MERGE_SAVING, 0.2);
    let (route_a, route_b) = (a.route.as_ref()?, b.route.as_ref()?);
    let tan = a.tan.min(b.tan);
    let (wa, wb) = (a.tips.len() as f64, b.tips.len() as f64);
    let (end_of_a, end_of_b) = (route_a.points[route_a.points.len() - 1], route_b.points[route_b.points.len() - 1]);
    let spots = [
        [(a.at[0] * wa + b.at[0] * wb) / (wa + wb), (a.at[1] * wa + b.at[1] * wb) / (wa + wb)],
        [end_of_a[0], end_of_a[1]], // auf den geraden Weg des einen, der andere stoesst dazu
        [end_of_b[0], end_of_b[1]],
    ];
    let apart = route_a.cost + route_b.cost;
    let mut best: Option<(f64, Node)> = None;
    for [x, y] in spots {
        if crate::supports::plan::cancelled() { return None; }
        let (da, db) = ((x - a.at[0]).hypot(y - a.at[1]), (x - b.at[0]).hypot(y - b.at[1]));
        let z = (a.at[2] - da / tan).min(b.at[2] - db / tan);
        if z < 1.0 {
            continue;
        }
        let at = [x, y, z, a.at[3].max(b.at[3])];
        let arms = length(&a.at, &at) + length(&b.at, &at);
        if apart - arms < least {
            continue;
        }
        let (end_a, end_b) = ([x, y, z, a.at[3]], [x, y, z, b.at[3]]);
        let (ha, hb) = (heading(&a.at, &at), heading(&b.at, &at));
        if a.incoming.iter().any(|&h| turns_back(h, ha)) || b.incoming.iter().any(|&h| turns_back(h, hb)) {
            continue;
        }
        if !ctx.clear(a.at, end_a) || !ctx.clear(b.at, end_b) {
            continue;
        }
        let incoming = vec![mean_heading(ha, wa, hb, wb)];
        // Unter einer Vereinigung laeuft der Stamm gerade, sonst bleiben die Aeste lieber einzeln.
        let worth = (apart - arms - least).min((1.0 - least_share) * apart - arms);
        if worth <= 0.0 {
            continue;
        }
        let Some(route) = straight_route(ctx, at, tan, &incoming, Search { limit: worth, bend: false }) else { continue };
        if route.points.len() < 2 { continue; }
        // Auf einer schmalen Notauflage steht kein Stamm mit vielen Spitzen.
        if route.pad.is_some() && a.tips.len() + b.tips.len() > 4 && route.points.last().is_some_and(|foot| foot[3] < at[3] - 1e-9) {
            continue;
        }
        let saving = apart - arms - route.cost;
        if saving < least || saving < least_share * apart || best.as_ref().is_some_and(|(s, _)| saving <= *s) {
            continue;
        }
        // Aeste, die schon mehrere Spitzen tragen, werden nach unten dicker, wo Platz ist. Jeder beginnt so breit, wie die Aeste
        // darueber enden; geht das nicht, entfaellt diese Vereinigung.
        let mut arms: Vec<(Vec<Point>, Arc<[usize]>)> = Vec::new();
        let mut thick: f64 = at[3];
        let mut possible = true;
        for (node, end) in [(a, end_a), (b, end_b)] {
            let run = length(&node.at, &end);
            if run <= 1e-3 {
                thick = thick.max(node.thick);
                continue;
            }
            let wanted = carrying_radius(&node.shape, node.tips.len()).max(node.thick);
            let grown = wanted.min(node.thick + GROWTH * run);
            let sides = |r: f64| [[node.at[0], node.at[1], node.at[2], node.thick], [x, y, z, r]];
            let arm = [grown, node.thick].into_iter().map(sides)
                .find(|[p, q]| q[3] > end[3] + 0.01 && ctx.clear(*p, *q) && collar_fits(ctx, at, route.points[1], q[3]))
                .map(|pair| pair.to_vec());
            let arm = match arm {
                Some(arm) => arm,
                None if collar_fits(ctx, node.at, end, node.thick) => collared(&[node.at, end], node.thick),
                None => { possible = false; break; }
            };
            thick = thick.max(arm[arm.len() - 1][3]);
            arms.push((arm, Arc::from(node.tips.as_slice())));
        }
        if !possible || !collar_fits(ctx, at, route.points[1], thick) { continue; }
        let mut parts: Vec<_> = a.parts.iter().chain(&b.parts).cloned().collect();
        parts.extend(arms);
        let node = Node {
            thick,
            at,
            tan,
            shape: if wa >= wb { a.shape } else { b.shape },
            tips: a.tips.iter().chain(&b.tips).copied().collect(),
            parts,
            incoming,
            route: Some(route),
        };
        best = Some((saving, node));
    }
    best
}

// Faecher: gerade Strahlen auf einen Stamm

/// Größter Abstand zweier Spitzen im selben Fächer: eine Rundung soll ein großer Fächer werden, nicht viele kleine.
const FAN_REACH: f64 = 22.0;

fn neighbours(tips: &[Tip], mut left: Vec<usize>) -> Vec<Vec<usize>> {
    let mut groups = Vec::new();
    while !left.is_empty() {
        let mut first = 0;
        for i in 1..left.len() {
            let (p, q) = (&tips[left[i]], &tips[left[first]]);
            if p.x < q.x || (p.x == q.x && p.y < q.y) {
                first = i;
            }
        }
        let start = left.remove(first);
        let mut group = vec![start];
        while (group.len() as f64) < round_up(tips[start].shape.fan_count) {
            let mut best = None;
            let mut nearest = FAN_REACH;
            for (i, &candidate) in left.iter().enumerate() {
                for &member in &group {
                    let (p, q) = (&tips[candidate], &tips[member]);
                    let d = hypot3(p.x - q.x, p.y - q.y, p.top - q.top);
                    if d < nearest {
                        nearest = d;
                        best = Some(i);
                    }
                }
            }
            let Some(best) = best else { break };
            group.push(left.remove(best));
        }
        groups.push(group);
    }
    groups
}

/// Faecher: ein gerader Stamm, alle Arme gehen von genau einem Punkt aus, keine Untergabeln. Erst ab `FAN_LEAST` Spitzen.
/// Gibt die uebrigen Spitzen zurueck; sie werden gerade Einzelstuetzen.
fn fan(ctx: &Context, tips: &mut [Tip], group: Vec<usize>, out: &mut Output, cache: &RouteCache) -> Vec<usize> {
    let mut open = group.clone();
    while open.len() >= FAN_LEAST && !crate::supports::plan::cancelled() {
        let Some(node) = star(ctx, tips, &open) else { break };
        let used = node.tips.clone();
        trees(ctx, tips, &used, out, cache, Some(node));
        open.retain(|t| !used.contains(t));
    }
    group.into_iter().filter(|&t| !tips[t].done).collect()
}

/// Sterne mit weniger Armen sind kein Faecher.
const FAN_LEAST: usize = 3;

/// Bester Verzweigungspunkt: moeglichst viele Arme im erlaubten Astwinkel, dann moeglichst hoch, darunter ein senkrechter Stamm.
fn star(ctx: &Context, tips: &[Tip], members: &[usize]) -> Option<Node> {
    let neck = |t: usize| tips[t].points[tips[t].points.len() - 1];
    let shape = tips[members[0]].shape;
    let tan = (shape.branch_angle * PI / 180.0).tan();
    let count = members.len() as f64;
    let centre = members.iter().fold([0.0, 0.0], |sum, &t| [sum[0] + neck(t)[0] / count, sum[1] + neck(t)[1] / count]);
    let mut spots = vec![centre];
    for d in [2.0, 4.0, 6.0, 9.0] {
        spots.extend(ctx.around16.iter().map(|[ux, uy]| [centre[0] + ux * d, centre[1] + uy * d]));
    }
    let mut best: Option<(usize, f64, Node)> = None;
    for [x, y] in spots {
        // Hoehe, ab der ein Arm im Astwinkel bleibt; die tiefste aller Spitzen bestimmt den Punkt.
        let reach = |t: usize| neck(t)[2] - (x - neck(t)[0]).hypot(y - neck(t)[1]) / tan;
        let mut heights: Vec<f64> = members.iter().map(|&t| reach(t)).filter(|z| *z >= 1.0).collect();
        heights.sort_by(|a, b| b.total_cmp(a));
        // Von „alle Arme“ abwaerts: ein tiefer Ausreisser soll den Faecher der anderen nicht herunterziehen.
        for &z in heights.iter().skip(FAN_LEAST - 1).rev() {
            let arms: Vec<usize> = members.iter().copied()
                .filter(|&t| reach(t) >= z - 1e-9 && ctx.clear(neck(t), [x, y, z, neck(t)[3]]))
                .collect();
            if arms.len() < FAN_LEAST || best.as_ref().is_some_and(|(n, high, _)| (arms.len(), z) <= (*n, *high)) { continue; }
            let thick = arms.iter().map(|&t| neck(t)[3]).fold(0.0, f64::max);
            let at = [x, y, z, thick];
            let Some(route) = straight_route(ctx, at, tan, &[], Search { limit: f64::INFINITY, bend: false }) else { continue };
            if route.points.len() < 2 || route.points.iter().any(|p| flat(&at, p) > 0.05) { continue; }
            let parts = arms.iter().map(|&t| {
                let mut points = tips[t].points.clone();
                points.push([x, y, z, neck(t)[3]]);
                (points, Arc::from([t]))
            }).collect();
            best = Some((arms.len(), z, Node { thick, at, tan, shape, tips: arms, parts, incoming: Vec::new(), route: Some(route) }));
        }
        if best.as_ref().is_some_and(|(n, _, _)| *n == members.len()) { break; }
    }
    best.map(|(_, _, node)| node)
}

// Knotenblech: schraeg von der naechsten Wand, ohne Material bis zum Bett

fn along_rows(tips: &[Tip], mut members: Vec<usize>) -> Vec<usize> {
    members.sort_by(|&a, &b| {
        let (p, q) = (&tips[a], &tips[b]);
        round_up(p.top)
            .total_cmp(&round_up(q.top))
            .then(round_up(p.y).total_cmp(&round_up(q.y)))
            .then(p.x.total_cmp(&q.x))
    });
    members
}

struct Anchor {
    score: f64,
    points: Vec<Point>,
    direction: [f64; 2],
    floor: f64,
}

/// Gesetzter Wandschuh mit dem letzten Aststueck davor.
struct Placed {
    shoe: super::anchor::Shoe,
    tail: [Point; 2],
}

/// Zwei versetzte Wandschuhe fast an derselben Stelle schliessen beim Slicen winzige Zwickel ein
/// (am G-Code nachgewiesen 2026-12-26, Stuetzenteil: verschmolzene Bahnen).
fn crowded(placed: &[Placed], new: &super::anchor::Shoe, line_width: f64) -> bool {
    placed.iter().any(|Placed { shoe: old, .. }| {
        (old.wall[2] - new.wall[2]).abs() < old.height + line_width
            && (old.wall[0] - new.wall[0]).hypot(old.wall[1] - new.wall[1]) < 0.5
    })
}

/// Gibt es knapp neben der eigenen Bahn schon einen Wandschuh, laeuft die Strebe in genau diesen: ein Schuh fuer mehrere.
fn shared(ctx: &Context, placed: &[Placed], end: Point, tan: f64) -> Option<usize> {
    let away = |i: usize| flat(&end, &placed[i].tail[0]);
    (0..placed.len())
        .filter(|&i| {
            let (join, [ux, uy]) = (placed[i].tail[0], placed[i].shoe.into);
            let (drop, dx, dy) = (end[2] - join[2], join[0] - end[0], join[1] - end[1]);
            let aside = (dx * uy - dy * ux).abs();
            // Vor der Spitze und kaum daneben, im Astwinkel (kleine Toleranz) oder so dicht, dass sich die Koerper ohnehin ueberlappen.
            let reachable = dx * ux + dy * uy >= 0.0 && aside <= 1.0 && drop >= 0.0 && away(i) <= drop * tan + 0.3;
            (reachable || (away(i) <= end[3] && drop.abs() <= end[3])) && ctx.clear_by(end, join, 0.0)
        })
        .min_by(|&a, &b| away(a).total_cmp(&away(b)))
}

fn gusset(ctx: &Context, tip: &mut Tip, towards: Option<[f64; 2]>, placed: &mut Vec<Placed>, out: &mut Output) -> Option<[f64; 2]> {
    let tan = (tip.shape.branch_angle.min(45.0) * PI / 180.0).tan();
    let end = tip.points[tip.points.len() - 1];
    let [x, y, z, r] = end;
    if let Some(i) = shared(ctx, placed, end, tan) {
        let [join, last] = placed[i].tail;
        let mut points = tip.points.clone();
        points.extend([join, last]);
        let shoe = &placed[i].shoe;
        out.push(points, std::iter::once(tip.id.clone()));
        tip.done = true;
        tip.floor = shoe.wall[2];
        return Some(shoe.into);
    }
    let mut best: Option<Anchor> = None;
    for [ux, uy] in ctx.around24 {
        // Nachbarn sollen parallel laufen.
        let penalty = towards.map_or(0.0, |t| 3.0 * (1.0 - ux * t[0] - uy * t[1]));
        let mut d = 0.4;
        while d <= 40.0 {
            let here = d;
            d += 0.4;
            if best.as_ref().is_some_and(|b| here + penalty >= b.score) {
                break;
            }
            let (px, py, pz) = (x + ux * here, y + uy * here, z - here / tan);
            if pz < 1.0 || !ctx.on_bed(px, py, r) {
                break;
            }
            if !ctx.field.inside(px, py, pz) {
                continue;
            }
            // Genauer Wandpunkt
            let (mut outside, mut within) = (here - 0.4, here);
            for _ in 0..12 {
                let mid = (outside + within) / 2.0;
                if ctx.field.inside(x + ux * mid, y + uy * mid, z - mid / tan) {
                    within = mid;
                } else {
                    outside = mid;
                }
            }
            let wall = outside;
            // Nur an Waenden ankern. Auf einer Oberseite wuerde der Ast festschmelzen und Narben lassen.
            let over = pz + r.max(1.0);
            let (beyond, before) = (wall + 0.5, (wall - 0.5).max(0.0));
            if !ctx.field.inside(x + ux * beyond, y + uy * beyond, z - wall / tan + r.max(1.0))
                || ctx.field.inside(x + ux * before, y + uy * before, z - wall / tan - 0.5f64.max(r / 2.0))
                || over >= tip.top
            {
                break;
            }
            let along = |dist: f64, radius: f64| [x + ux * dist, y + uy * dist, z - dist / tan, radius];
            let foot = r.min(1.2 * ctx.env.line_width);
            // Ab hier beruehrt der Ast die Wand absichtlich, sonst hinge er in der Luft.
            let near = (wall - r - ctx.env.xy_gap - 0.6).max(0.0);
            if near > 0.05 && !ctx.clear_by(end, along(near, r), 0.0) {
                break;
            }
            let mut points = tip.points.clone();
            if near > 0.05 {
                points.push(along(near, r));
            }
            // Der Ast endet tangential vor der Wand; den Kontakt macht der Wandschuh (`anchor`).
            if wall - foot <= near + 0.05 {
                break;
            }
            points.push(along(wall - foot, foot));
            if !super::anchor::Shoe::of(&points, ctx.env).is_some_and(|shoe| !crowded(placed, &shoe, ctx.env.line_width) && shoe.fits(ctx.field, ctx.env)) {
                break;
            }
            best = Some(Anchor { score: wall + penalty, points, direction: [ux, uy], floor: z - wall / tan });
            break;
        }
    }
    let best = best?;
    let n = best.points.len();
    placed.extend(super::anchor::Shoe::of(&best.points, ctx.env).map(|shoe| Placed { shoe, tail: [best.points[n - 2], best.points[n - 1]] }));
    out.push(best.points, std::iter::once(tip.id.clone()));
    tip.done = true;
    tip.floor = best.floor;
    Some(best.direction)
}
