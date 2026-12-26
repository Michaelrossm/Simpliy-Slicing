//! Wege: senkrecht, eine Gerade zum Bett, hoechstens ein Knick; gemeinsamer Zwischenspeicher.
use super::*;

pub(super) fn length(a: &Point, b: &Point) -> f64 {
    hypot3(b[0] - a[0], b[1] - a[1], b[2] - a[2])
}

/// Waagerechte Richtung, None bei senkrecht.
pub(super) fn heading(a: &Point, b: &Point) -> Option<[f64; 2]> {
    let d = flat(a, b);
    (d > 0.05).then(|| [(b[0] - a[0]) / d, (b[1] - a[1]) / d])
}

pub(super) fn turns_back(before: [f64; 2], after: Option<[f64; 2]>) -> bool {
    after.is_some_and(|after| before[0] * after[0] + before[1] * after[1] < -0.35)
}

/// Mittlere Laufrichtung zweier vereinigter Aeste, gewichtet nach Spitzen. Kommen sie von beiden Seiten, hebt sie sich auf:
/// Der Stamm darf dann in jede Richtung weiterlaufen und sich weiter unten erneut vereinigen.
pub(super) fn mean_heading(a: Option<[f64; 2]>, wa: f64, b: Option<[f64; 2]>, wb: f64) -> [f64; 2] {
    let (a, b) = (a.unwrap_or_default(), b.unwrap_or_default());
    [0, 1].map(|k| (a[k] * wa + b[k] * wb) / (wa + wb))
}

#[derive(Clone)]
pub(super) struct Path {
    pub(super) points: Vec<Point>,
    pub(super) cost: f64,
    pub(super) floor: f64,
    pub(super) pad: Option<Vec<Block>>,
}

/// Nur fuer eine unveraenderte Kollisionsstruktur und einen Planungslauf gueltig.
/// Bitgenaue Schluessel erhalten auch die bisherigen Rundungsentscheidungen.
#[derive(Default)]
pub struct RouteCache(Mutex<FastMap<[u64; 5], Option<Path>>>, Option<(u64, Vec<u8>)>);

pub(super) type SharedRouteKey = (Vec<u8>, [u64; 5], Vec<[u64; 6]>);

#[derive(Default)]
pub(super) struct SharedRoutes {
    pub(super) scene: u64,
    pub(super) triangles: Vec<[f64; 9]>,
    pub(super) paths: FastMap<SharedRouteKey, Option<Path>>,
    pub(super) bytes: usize,
}

pub(super) static SHARED_ROUTES: Mutex<Option<SharedRoutes>> = Mutex::new(None);

#[cfg(test)]
pub(crate) fn clear_shared_routes() {
    if let Some(cache) = SHARED_ROUTES.lock().unwrap().as_mut() {
        cache.paths.clear();
        cache.bytes = 0;
    }
}

pub fn route_scene(field: &crate::supports::field::SolidField) -> Option<u64> {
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
    pub fn for_scene(scene: Option<u64>, env: crate::supports::context::Env, bed: crate::supports::context::Bed, bed_only: bool) -> Self {
        let shared = scene.and_then(|id| serde_json::to_vec(&(env, bed, bed_only)).ok().map(|key| (id, key)));
        Self(Mutex::new(FastMap::default()), shared)
    }
    pub fn clear(&self) { self.0.lock().unwrap().clear(); }

    pub(super) fn initial(&self, ctx: &Context, at: Point, tan: f64) -> Option<Path> {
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
    pub(super) fn to_bed(points: Vec<Point>, cost: f64) -> Path {
        Path { points, cost, floor: 0.0, pad: None }
    }
}

pub(super) struct Search {
    pub(super) limit: f64,
    pub(super) bend: bool,
}

pub(super) const ROUTE_REACH: f64 = 40.0;

/// Reihenfolge: senkrecht (Bett oder Teil), eine Gerade zum Bett, hoechstens ein Knick.
/// `incoming`: Richtungen der ankommenden Aeste. Zurueck geht es nie.
pub(super) fn straight_route(ctx: &Context, at: Point, tan: f64, incoming: &[[f64; 2]], search: Search) -> Option<Path> {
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
