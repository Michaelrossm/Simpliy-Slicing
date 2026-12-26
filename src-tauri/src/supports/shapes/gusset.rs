//! Knotenblech: schraeg von der naechsten Wand, ohne Material bis zum Bett.
use super::*;

pub(super) fn along_rows(tips: &[Tip], mut members: Vec<usize>) -> Vec<usize> {
    members.sort_by(|&a, &b| {
        let (p, q) = (&tips[a], &tips[b]);
        round_up(p.top)
            .total_cmp(&round_up(q.top))
            .then(round_up(p.y).total_cmp(&round_up(q.y)))
            .then(p.x.total_cmp(&q.x))
    });
    members
}

pub(super) struct Anchor {
    pub(super) score: f64,
    pub(super) points: Vec<Point>,
    pub(super) direction: [f64; 2],
    pub(super) floor: f64,
}

/// Gesetzter Wandschuh mit dem letzten Aststueck davor.
pub(super) struct Placed {
    pub(super) shoe: crate::supports::anchor::Shoe,
    pub(super) tail: [Point; 2],
}

/// Zwei versetzte Wandschuhe fast an derselben Stelle schliessen beim Slicen winzige Zwickel ein
/// (am G-Code nachgewiesen 2026-12-26, Stuetzenteil: verschmolzene Bahnen).
pub(super) fn crowded(placed: &[Placed], new: &crate::supports::anchor::Shoe, line_width: f64) -> bool {
    placed.iter().any(|Placed { shoe: old, .. }| {
        (old.wall[2] - new.wall[2]).abs() < old.height + line_width
            && (old.wall[0] - new.wall[0]).hypot(old.wall[1] - new.wall[1]) < 0.5
    })
}

/// Gibt es knapp neben der eigenen Bahn schon einen Wandschuh, laeuft die Strebe in genau diesen: ein Schuh fuer mehrere.
pub(super) fn shared(ctx: &Context, placed: &[Placed], end: Point, tan: f64) -> Option<usize> {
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

pub(super) fn gusset(ctx: &Context, tip: &mut Tip, towards: Option<[f64; 2]>, placed: &mut Vec<Placed>, out: &mut Output) -> Option<[f64; 2]> {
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
            if !crate::supports::anchor::Shoe::of(&points, ctx.env).is_some_and(|shoe| !crowded(placed, &shoe, ctx.env.line_width) && shoe.fits(ctx.field, ctx.env)) {
                break;
            }
            best = Some(Anchor { score: wall + penalty, points, direction: [ux, uy], floor: z - wall / tan });
            break;
        }
    }
    let best = best?;
    let n = best.points.len();
    placed.extend(crate::supports::anchor::Shoe::of(&best.points, ctx.env).map(|shoe| Placed { shoe, tail: [best.points[n - 2], best.points[n - 1]] }));
    out.push(best.points, std::iter::once(tip.id.clone()));
    tip.done = true;
    tip.floor = best.floor;
    Some(best.direction)
}
