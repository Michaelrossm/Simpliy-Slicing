//! Baum: Spitzen zu gemeinsamen Staemmen vereinigen und hohe Staemme verstreben.
use super::*;

/// Runde fuer Runde die besten Paare vereinigen, bis nichts mehr lohnt.
pub(super) fn joined_up(ctx: &Context, mut nodes: Vec<Node>, tips: &[Tip]) -> Vec<Node> {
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

/// Größte Neigung einer Strebe gegen die Senkrechte (Grad): steiler als jeder übliche Überhang, damit jede Schicht auf
/// der vorigen liegt.
pub(super) const BRACE_ANGLE: f64 = 40.0;
pub(super) const BRACE_MIN_GAP: f64 = 2.0; // mm zwischen den Stammachsen
pub(super) const BRACE_MAX_GAP: f64 = 12.0;

pub(super) struct Brace {
    pub(super) a: usize,
    pub(super) b: usize,
    pub(super) diagonals: Vec<[Point; 2]>,
}

/// Lage einer Stammachse auf Höhe `z` (Punkte von oben nach unten).
pub(super) fn axis_at(points: &[Point], z: f64) -> Option<Point> {
    points.windows(2).find_map(|pair| {
        let (hi, lo) = (pair[0], pair[1]);
        if z > hi[2] + 1e-9 || z < lo[2] - 1e-9 { return None; }
        let f = if (hi[2] - lo[2]).abs() < 1e-9 { 0.0 } else { (hi[2] - z) / (hi[2] - lo[2]) };
        Some([hi[0] + (lo[0] - hi[0]) * f, hi[1] + (lo[1] - hi[1]) * f, z, hi[3] + (lo[3] - hi[3]) * f])
    })
}

/// Paare hoher, frei stehender Stämme, bei denen ein X-Kreuz in halber Höhe weniger Material kostet als die
/// Verdickung, die die Ziel-Schlankheit sonst verlangt. Nur mit adaptivem Ziel; ohne Ziel bleibt alles wie bisher.
pub(super) fn brace_pairs(ctx: &Context, nodes: &[Node], plain: &[f64], targets: &[Option<f64>]) -> Vec<Brace> {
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

pub(super) struct Merge {
    pub(super) a: usize,
    pub(super) b: usize,
    pub(super) saving: f64,
    pub(super) node: Node,
}

pub(super) fn keep_nearest_five(near: &mut Vec<(f64, usize)>, candidate: (f64, usize)) {
    // Wie der bisherige stabile Sort: Gleichstaende behalten die urspruengliche Reihenfolge.
    let at = near.partition_point(|entry| entry.0.total_cmp(&candidate.0) != std::cmp::Ordering::Greater);
    if at < 5 {
        near.insert(at, candidate);
        near.truncate(5);
    }
}

/// Nachbarn, die mit zwei geraden Aesten und einem Stamm deutlich kuerzer werden, beste zuerst.
/// `far`: auch weiter entfernte Staemme, je hoeher desto weiter. So laufen hohe Stuetzen auch weiter unten zusammen.
pub(super) fn join_candidates(ctx: &Context, nodes: &[Node], tips: &[Tip], far: bool) -> Vec<Merge> {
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

pub(super) fn junction(ctx: &Context, a: &Node, b: &Node) -> Option<(f64, Node)> {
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
