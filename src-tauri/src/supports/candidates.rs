//! Bewertung der Stützen-Kandidaten bei „Gemischt“: Knotenblech oder Fächer gegen Baum und Säule.
//! Jeder Kandidat wird wirklich gebaut. Ungültige fallen heraus, unter den gültigen gewinnt die kleinste Wertung aus
//! Material, Standfestigkeit, Kontaktfläche und Entfernbarkeit. Den Nachweis am G-Code führt danach `slicing`.
use super::{
    adaptive::{Goal, Weights},
    context::{Context, Env},
    shapes::{route_supports, RouteCache, Routed},
    types::Support,
};
use std::f64::consts::PI;

/// Steiler gegen die Senkrechte legt keine Bahn mehr sicher auf die darunter.
const MAX_LEAN_DEG: f64 = 60.0;
/// Weniger Kontakt um den gesetzten Punkt stützt nicht.
const LEAST_REACHED: f64 = 0.2;
/// Länge je Durchmesser, darüber kippt oder schwingt ein einzelner Ast.
const MAX_SLENDER: f64 = 45.0;

#[derive(Clone, Copy, Debug)]
pub struct Rating {
    /// Material in mm³ (Äste als Wand, Kontakt und Füße als Quader).
    pub volume: f64,
    /// Größte Länge je Durchmesser.
    pub slender: f64,
    /// Anteil mit Kontakt, schlechteste Stütze der Gruppe.
    pub contact: f64,
    /// Stellen, an denen die Stütze am Bauteil sitzt und beim Entfernen Spuren lässt.
    pub marks: usize,
    /// Steilste Neigung eines Aststücks gegen die Senkrechte in Grad.
    pub lean: f64,
    /// Getrennt gedruckte Aststücke (mehr Stücke = mehr Fahrwege und Rückzüge).
    pub pieces: usize,
}

impl Rating {
    /// Druckbarkeit ist eine harte Bedingung und geht jeder Einsparung vor; „Stabilität“ verlangt zusätzlich gedrungenere Äste.
    pub fn printable_for(&self, goal: Goal) -> bool {
        self.lean <= MAX_LEAN_DEG && self.contact >= LEAST_REACHED && self.slender <= MAX_SLENDER.min(goal.max_slender())
    }

    /// Kleiner ist besser, je Stütze gerechnet. Wertung mit den Gewichten einer Zielrichtung. Mit den Standardgewichten genau die bisherige Wertung.
    pub fn weighted(&self, supports: usize, w: Weights) -> f64 {
        let n = supports.max(1) as f64;
        w.volume * self.volume / n / 100.0 + w.slender * self.slender / 20.0 + w.contact * (1.0 - self.contact)
            + w.marks * 0.5 * self.marks as f64 / n + w.pieces * 0.2 * self.pieces as f64 / n
    }
}

/// Wertung eines gebauten Kandidaten. `None`: Mindestens eine Stütze fand keinen Weg.
pub fn rate(routed: &Routed, env: Env, wall_anchored: bool) -> Option<Rating> {
    if routed.routes.is_empty() || routed.routes.iter().any(|route| !route.ok) {
        return None;
    }
    let (mut volume, mut slender, mut lean) = (0.0f64, 0.0f64, 0.0f64);
    for branch in &routed.branches {
        let (mut length, mut thickest) = (0.0f64, env.line_width / 2.0);
        for pair in branch.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            let (across, up) = ((b[0] - a[0]).hypot(b[1] - a[1]), (b[2] - a[2]).abs());
            let long = across.hypot(up);
            length += long;
            thickest = thickest.max(a[3]).max(b[3]);
            // Aeste sind hohl: Gedruckt wird die Wand, nur ganz duenne sind voll. Voll gerechnet kaemen dicke gemeinsame Staemme
            // zu schlecht weg.
            let solid = PI * long / 3.0 * (a[3] * a[3] + a[3] * b[3] + b[3] * b[3]);
            volume += solid.min(PI * (a[3] + b[3]) * long * env.line_width);
            // Kürzer als eine Bahn zählt nicht als Überhang.
            if across > env.line_width {
                lean = lean.max(across.atan2(up).to_degrees());
            }
        }
        slender = slender.max(length / (2.0 * thickest));
    }
    for b in routed.dense.iter().chain(&routed.strips).chain(&routed.feet).chain(&routed.solids) {
        volume += (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]);
    }
    let contact = routed.routes.iter().map(|route| route.reached).fold(1.0, f64::min);
    let on_model = routed.groups.iter().filter(|group| !group.feet.is_empty()).count();
    let anchored = if wall_anchored { routed.routes.iter().filter(|route| !route.as_tree).count() } else { 0 };
    let marks = anchored + on_model;
    Some(Rating { volume, slender, contact, marks, lean, pieces: routed.branches.len() })
}

/// Der beste druckbare Kandidat. Bei Gleichstand gewinnt der frühere.
#[cfg(test)]
pub fn best(ratings: &[Option<Rating>], supports: usize) -> Option<usize> {
    best_for(ratings, supports, Goal::Off)
}

/// Der beste Kandidat für eine Zielrichtung; nicht druckbare scheiden immer aus.
pub fn best_for(ratings: &[Option<Rating>], supports: usize, goal: Goal) -> Option<usize> {
    let weights = goal.weights();
    ratings
        .iter()
        .enumerate()
        .filter_map(|(i, rating)| rating.filter(|r| r.printable_for(goal)).map(|r| (i, r.weighted(supports, weights))))
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(i, _)| i)
}

/// Dieselbe Form mit anderer Astbreite (innerhalb der Grenzen).
fn resized(support: &Support, factor: f64) -> Support {
    let mut shape = super::types::Shape::of(support.shape.as_ref());
    let (_, low, high) = super::types::SHAPE.iter().find(|(n, ..)| *n == "bodyWidth").map_or((0.0, 1.2, 20.0), |(_, d, l, h)| (*d, *l, *h));
    shape.body_width = ((shape.body_width * factor).clamp(low, high) * 20.0).round() / 20.0;
    shape.tip_width = shape.tip_width.min(shape.body_width);
    let mut out = support.clone();
    out.shape = Some(shape.to_map());
    out
}

/// So viel aufwendiger als der Baum darf ein Fächer auf dem Teil sein.
const FAN_ALLOWANCE: f64 = 1.15;

/// Knotenbleche einer Reihe: Nachbarn bis 7 mm mit höchstens 4 mm Höhenunterschied.
fn rows(contacts: &[Support], members: &[usize]) -> Vec<Vec<usize>> {
    let near = |a: &Support, b: &Support| (a.x - b.x).hypot(a.y - b.y) <= 7.0 && (a.surface_z - b.surface_z).abs() <= 4.0;
    let mut left: Vec<usize> = members.to_vec();
    let mut rows = Vec::new();
    while let Some(first) = left.pop() {
        let mut row = vec![first];
        let mut next = 0;
        while next < row.len() {
            let at = row[next];
            let (found, rest): (Vec<usize>, Vec<usize>) = left.into_iter().partition(|&i| near(&contacts[at], &contacts[i]));
            row.extend(found);
            left = rest;
            next += 1;
        }
        row.sort_unstable();
        rows.push(row);
    }
    rows
}

fn as_tree(support: &Support) -> Support {
    let mut tree = support.clone();
    tree.style = Some("tree".into());
    tree
}

/// Entscheidet für jede von „Gemischt“ gesetzte Form. `column` baut aus einer Stütze die gerade Säule.
/// Ist kein Kandidat druckbar, wächst die Stütze normal im Baum mit (dort greift der Pfeiler-Rückfall der Planung).
pub fn choose(ctx: &Context, contacts: &mut [Support], goal: Goal, column: impl Fn(Support) -> Support + Sync) {
    let wanted = |style: &str, contacts: &[Support]| -> Vec<usize> {
        (0..contacts.len()).filter(|&i| contacts[i].mixed == Some(true) && contacts[i].style() == Some(style)).collect()
    };
    // Ein gemeinsamer Wegespeicher für alle Kandidaten: Baum und Säule derselben Spitze starten gleich, die Anfangswege sind dieselben.
    let cache = RouteCache::default();
    let build = |list: &[Support]| route_supports(ctx, list, &cache);
    // Knotenbleche einzeln.
    let gussets = wanted("gusset", contacts);
    let picked: Vec<Option<Support>> = super::shapes::par_map_heavy(&gussets, |_, &i| {
        if super::plan::cancelled() {
            return None;
        }
        // Knotenblech in mehreren Größen (bei eingeschalteter Optimierung), dann Baum und Säule.
        let mut options = vec![contacts[i].clone()];
        options.extend(goal.size_variants().iter().map(|&f| resized(&contacts[i], f)));
        let gussets_end = options.len();
        options.extend([as_tree(&contacts[i]), column(as_tree(&contacts[i]))]);
        let ratings: Vec<Option<Rating>> = options
            .iter()
            .enumerate()
            .map(|(k, option)| {
                let routed = build(std::slice::from_ref(option));
                // Ein Knotenblech, das auf die Baumform ausweicht, ist kein eigener Kandidat.
                if k < gussets_end && routed.routes.iter().any(|route| route.as_tree) {
                    return None;
                }
                rate(&routed, ctx.env, k < gussets_end)
            })
            .collect();
        Some(match best_for(&ratings, 1, goal) {
            Some(k) => options[k].clone(),
            None => options[gussets_end].clone(),
        })
    });
    for (&i, choice) in gussets.iter().zip(picked) {
        if let Some(choice) = choice {
            contacts[i] = choice;
        }
    }
    // Einzeln verglichen muss jeder Baum seinen ganzen Stamm allein bezahlen. Nebeneinander teilen sie ihn: Deshalb entscheidet
    // zuletzt die ganze Reihe gemeinsam, Knotenbleche oder ein gemeinsamer Baum. Das ergibt auch ein einheitliches Bild.
    let rows = rows(contacts, &gussets);
    let shared: Vec<bool> = super::shapes::par_map_heavy(&rows, |_, row| {
        if row.len() < 2 || super::plan::cancelled() { return false; }
        let own: Vec<Support> = row.iter().map(|&i| contacts[i].clone()).collect();
        if own.iter().all(|p| p.style() == Some("tree")) { return false; }
        let trees: Vec<Support> = own.iter().map(as_tree).collect();
        let mut mixed = rate(&build(&own), ctx.env, false);
        if let Some(rating) = &mut mixed { rating.marks += own.iter().filter(|p| p.style() == Some("gusset")).count(); }
        let common = rate(&build(&trees), ctx.env, false);
        super::plan::profile(&format!("    Reihe {}: {:?} einzeln {mixed:?} {:.2} | Baum {common:?} {:.2}", row.len(), own.iter().filter(|p| p.style() == Some("gusset")).count(),
            mixed.map_or(f64::NAN, |r| r.weighted(row.len(), goal.weights())), common.map_or(f64::NAN, |r| r.weighted(row.len(), goal.weights()))));
        best_for(&[mixed, common], row.len(), goal) == Some(1)
    });
    for (row, _) in rows.iter().zip(shared).filter(|(_, shared)| *shared) {
        for &i in row { contacts[i] = as_tree(&contacts[i]); }
    }
    // Fächer als Gruppe: erst bauen, welche zusammenfinden, dann jede Gruppe gegen einen Baum aus denselben Stützen.
    let fans = wanted("fan", contacts);
    if fans.is_empty() || super::plan::cancelled() {
        return;
    }
    let list: Vec<Support> = fans.iter().map(|&i| contacts[i].clone()).collect();
    let joined = build(&list);
    let mut grouped = vec![false; fans.len()];
    let mut list_choice: Vec<Option<Support>> = vec![None; fans.len()];
    for group in joined.groups.iter().filter(|group| group.contacts.len() >= 2) {
        let members: Vec<usize> = (0..list.len()).filter(|&k| group.contacts.contains(&list[k].id) && !joined.routes.iter().any(|r| r.support == k && r.as_tree)).collect();
        if members.len() < 2 || super::plan::cancelled() {
            continue;
        }
        let fan: Vec<Support> = members.iter().map(|&k| list[k].clone()).collect();
        let tree: Vec<Support> = fan.iter().map(as_tree).collect();
        // Fächer in der eingestellten Größe und in den Größenvarianten, dagegen der Baum aus denselben Stützen.
        let mut variants: Vec<Vec<Support>> = vec![fan.clone()];
        variants.extend(goal.size_variants().iter().map(|&f| fan.iter().map(|p| resized(p, f)).collect()));
        let mut ratings: Vec<Option<Rating>> = variants.iter().map(|v| rate(&build(v), ctx.env, false)).collect();
        // Über dem Bett entscheidet die Bewertung. Auf dem Teil (Bohrung, Rundung) hinterlässt ein gemeinsamer Fächer weniger Spuren
        // als mehrere Stämme: Er gewinnt auch, wenn er etwas aufwendiger ist, aber nicht mehr um jeden Preis.
        let on_part = fan.iter().all(|p| p.landing.as_deref() == Some("model"));
        let fan_only = best_for(&ratings, members.len(), goal);
        ratings.push(rate(&build(&tree), ctx.env, false));
        let score = |k: usize| ratings[k].map_or(f64::INFINITY, |r| r.weighted(members.len(), goal.weights()));
        super::plan::profile(&format!("    Fächer {} Spitzen, auf Teil {on_part}: Fächer {:?} {:.2} | Baum {:?} {:.2}", members.len(), ratings[0], score(0), ratings[ratings.len() - 1], score(ratings.len() - 1)));
        let pick = match (fan_only, best_for(&ratings, members.len(), goal)) {
            (Some(own), Some(best)) if on_part && score(own) <= FAN_ALLOWANCE * score(best) => Some(own),
            (_, best) => best,
        };
        if let Some(k) = pick.filter(|&k| k < variants.len()) {
            members.iter().for_each(|&k| grouped[k] = true);
            for (&m, chosen) in members.iter().zip(&variants[k]) {
                list_choice[m] = Some(chosen.clone());
            }
        }
    }
    for (k, &i) in fans.iter().enumerate() {
        if !grouped[k] {
            contacts[i] = as_tree(&contacts[i]);
        } else if let Some(chosen) = list_choice[k].take() {
            contacts[i] = chosen;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rating(volume: f64, contact: f64, lean: f64) -> Rating {
        Rating { volume, slender: 5.0, contact, marks: 0, lean, pieces: 1 }
    }

    #[test]
    fn unprintable_candidates_are_dropped_even_when_cheapest() {
        let ratings = [Some(rating(10.0, 0.9, 75.0)), Some(rating(10.0, 0.1, 10.0)), None, Some(rating(500.0, 0.8, 40.0))];
        assert_eq!(best(&ratings, 1), Some(3));
        assert_eq!(best(&ratings[..3], 1), None);
    }

    #[test]
    fn less_material_and_more_contact_win() {
        assert_eq!(best(&[Some(rating(300.0, 0.8, 40.0)), Some(rating(80.0, 0.8, 40.0))], 1), Some(1));
        assert_eq!(best(&[Some(rating(80.0, 0.4, 40.0)), Some(rating(80.0, 0.9, 40.0))], 1), Some(1));
        let marked = Rating { marks: 1, ..rating(80.0, 0.8, 40.0) };
        assert_eq!(best(&[Some(marked), Some(rating(80.0, 0.8, 40.0))], 1), Some(1));
    }

    #[test]
    fn goals_shift_the_choice_but_never_admit_unprintable_candidates() {
        // Schlank und sparsam gegen gedrungen und schwer.
        let lean = Rating { slender: 28.0, ..rating(60.0, 0.8, 40.0) };
        let sturdy = Rating { slender: 8.0, ..rating(260.0, 0.8, 40.0) };
        let both = [Some(lean), Some(sturdy)];
        assert_eq!(best_for(&both, 1, Goal::Material), Some(0));
        assert_eq!(best_for(&both, 1, Goal::Stability), Some(1));
        // Ausgewogen = bisherige Wertung.
        assert_eq!(best_for(&both, 1, Goal::Balanced), best(&both, 1));
        // Zu schlank für „Stabilität“ fällt dort ganz heraus, auch wenn es der einzige ist.
        let thin = Rating { slender: 40.0, ..rating(30.0, 0.9, 30.0) };
        assert_eq!(best_for(&[Some(thin)], 1, Goal::Stability), None);
        assert_eq!(best_for(&[Some(thin)], 1, Goal::Material), Some(0));
        // Nicht druckbar bleibt für jede Zielrichtung ausgeschlossen.
        let steep = rating(1.0, 0.9, 80.0);
        for goal in [Goal::Off, Goal::Balanced, Goal::Stability, Goal::Material, Goal::Time, Goal::Removal] {
            assert_eq!(best_for(&[Some(steep)], 1, goal), None);
        }
        // Kurze Druckzeit bevorzugt weniger getrennte Stücke bei sonst gleicher Wertung.
        let many = Rating { pieces: 6, ..rating(80.0, 0.8, 40.0) };
        let few = Rating { pieces: 1, ..rating(80.0, 0.8, 40.0) };
        assert_eq!(best_for(&[Some(many), Some(few)], 1, Goal::Time), Some(1));
    }
}
