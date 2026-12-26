//! Staemme: verdicken, Kragen und Fuss, jeweils nur so weit Platz ist.
use super::*;

/// Stamm unterhalb einer Vereinigung allmaehlich dicker, soweit Platz ist.
pub(in crate::supports) fn thickened(ctx: &Context, points: &[Point], wanted: f64, landed: bool) -> Vec<Point> {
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
pub(super) const COLLAR: f64 = 0.4;

/// Beginnt den Weg genau mit `radius` und geht erst darunter stetig in seinen eigenen Radius ueber. Aeste und Stamm sind hohl:
/// Spraenge der Radius an der Vereinigung, stuende die Wand der Aeste ueber dem Hohlraum oder neben dem Stamm in der Luft
/// (am G-Code nachgewiesen: Stamm r 2,7 unter Aesten r 2,2). Schmaler als geprueft ist immer frei; breiter prueft `junction`.
pub(in crate::supports) fn collared(points: &[Point], radius: f64) -> Vec<Point> {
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
pub(super) fn collar_fits(ctx: &Context, a: Point, b: Point, radius: f64) -> bool {
    if radius <= a[3] + 0.01 { return true; }
    let drop = a[2] - b[2];
    let need = (radius - a[3]) / COLLAR;
    if drop < need { return false; }
    let at = |share: f64| [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] - drop * share, radius];
    ctx.clear(at(0.0), at(need / drop))
}

/// Groesste Auflage auf dem Teil als Vielfaches der Astbreite: Breiter hinterliesse sie unnoetig grosse Spuren.
pub(super) const LANDED_LIMIT: f64 = 1.8;

/// Breitere Auflage auf dem Teil fuer einen vereinigten, senkrechten Stamm; None, wenn dort kein Platz ist.
pub(super) fn broad_landing(ctx: &Context, points: &[Point], wanted: f64) -> Option<crate::supports::context::Landing> {
    let [at, foot] = [points[0], points[1]];
    [1.0, 0.7, 0.4].into_iter().map(|share| at[3] + (wanted - at[3]) * share).filter(|r| *r > at[3] + 0.1).find_map(|r| {
        ctx.landing([foot[0], foot[1], at[2], r]).filter(|below| (below.foot[3] - r).abs() < 1e-9 && at[2] - below.foot[2] > r)
    })
}

/// Stamm gleichmaessig zum Fuss hin breiter bis `wanted`. Jedes Stueck wird geprueft; passt es nicht, wird der Zuwachs
/// kleiner, zuletzt bleibt der gepruefte Weg.
pub(in crate::supports) fn widened_to_foot(ctx: &Context, points: &[Point], wanted: f64, landed: bool) -> Vec<Point> {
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
