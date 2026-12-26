//! Faecher: ein gerader Stamm, alle Arme aus einem Punkt.
use super::*;

/// Größter Abstand zweier Spitzen im selben Fächer: eine Rundung soll ein großer Fächer werden, nicht viele kleine.
pub(super) const FAN_REACH: f64 = 22.0;

pub(super) fn neighbours(tips: &[Tip], mut left: Vec<usize>) -> Vec<Vec<usize>> {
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
pub(super) fn fan(ctx: &Context, tips: &mut [Tip], group: Vec<usize>, out: &mut Output, cache: &RouteCache) -> Vec<usize> {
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
pub(super) const FAN_LEAST: usize = 3;

/// Bester Verzweigungspunkt: moeglichst viele Arme im erlaubten Astwinkel, dann moeglichst hoch, darunter ein senkrechter Stamm.
pub(super) fn star(ctx: &Context, tips: &[Tip], members: &[usize]) -> Option<Node> {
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
