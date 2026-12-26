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

mod fan;
mod gusset;
mod join;
mod route;
mod trunk;

use fan::*;
use gusset::*;
use join::*;
use route::*;
use trunk::*;
pub use route::{route_scene, RouteCache};
#[cfg(test)]
pub(crate) use route::clear_shared_routes;
pub(super) use trunk::{collared, thickened, widened_to_foot};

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

/// Radius, den ein Ast oder Stamm mit so vielen Spitzen haben soll.
fn carrying_radius(shape: &Shape, tips: usize) -> f64 {
    let body = shape.body_width / 2.0;
    (body * BODY_LIMIT).min(body * (1.0 + shape.thicken / 100.0 * tips.saturating_sub(1) as f64).sqrt())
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
