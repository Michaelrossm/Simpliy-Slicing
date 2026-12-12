//! Adaptive Dimensionierung und Zielrichtung der automatischen Stützen.
//! Nur für automatisch erzeugte Stützen mit eigenem Körper (Baum, Fächer, Knotenblech). Manuelle Stützen und Pfeiler
//! bleiben unverändert. Mit Zielrichtung „aus“ (Standard) verhält sich der Generator exakt wie bisher.
//! Die Maße sind geometrische Regeln (Schlankheit, Standfläche, Mindestbahnbreiten), kein mechanischer Nachweis.
use super::types::{Shape, Support, SHAPE};
use serde_json::{Map, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Goal {
    Off,
    Balanced,
    Stability,
    Material,
    Time,
    Removal,
}

pub const GOALS: [&str; 6] = ["off", "balanced", "stability", "material", "time", "removal"];

impl Goal {
    pub fn of(name: &str) -> Goal {
        match name {
            "balanced" => Goal::Balanced,
            "stability" => Goal::Stability,
            "material" => Goal::Material,
            "time" => Goal::Time,
            "removal" => Goal::Removal,
            _ => Goal::Off,
        }
    }

    pub fn name(self) -> &'static str {
        GOALS[self as usize]
    }

    /// Gewichte der Kandidatenwertung. „aus“ und „ausgewogen“ entsprechen genau der bisherigen Wertung.
    pub fn weights(self) -> Weights {
        let w = |volume, slender, contact, marks, pieces| Weights { volume, slender, contact, marks, pieces };
        match self {
            Goal::Off | Goal::Balanced => w(1.0, 1.0, 1.0, 1.0, 0.0),
            Goal::Stability => w(0.5, 3.0, 1.5, 0.5, 0.0),
            Goal::Material => w(3.0, 0.5, 1.0, 1.0, 0.0),
            Goal::Time => w(1.5, 0.5, 1.0, 1.0, 1.0),
            Goal::Removal => w(1.0, 1.0, 0.7, 3.0, 0.0),
        }
    }

    /// Höchste Schlankheit (Länge je Durchmesser), die ein Kandidat haben darf. Druckbarkeit geht vor.
    pub fn max_slender(self) -> f64 {
        match self {
            Goal::Stability => 30.0,
            _ => 45.0,
        }
    }

    /// Ziel-Schlankheit der Dimensionierung (freie Länge je Durchmesser).
    pub fn slender_target(self) -> f64 {
        match self {
            Goal::Stability => 12.0,
            Goal::Balanced | Goal::Removal => 18.0,
            Goal::Time => 22.0,
            Goal::Material => 25.0,
            Goal::Off => f64::INFINITY,
        }
    }

    /// Faktor, um den der Stützenabstand im Inneren großer ebener Flächen wachsen darf (1 = nicht ausdünnen).
    pub fn spacing_factor(self) -> f64 {
        match self {
            Goal::Material | Goal::Time | Goal::Removal => std::f64::consts::SQRT_2,
            _ => 1.0,
        }
    }

    /// Größenvarianten derselben Form, die bei der Kandidatenwertung zusätzlich gebaut werden (Astbreite × Faktor).
    pub fn size_variants(self) -> &'static [f64] {
        match self {
            Goal::Off => &[],
            _ => &[0.75, 1.25],
        }
    }

    /// Zielrichtungen, die einen Ast schlanker als eingestellt machen dürfen, wenn er kurz ist.
    fn lean(self) -> bool {
        matches!(self, Goal::Material | Goal::Time)
    }
}

/// Entscheidung nach echten Engine-Werten (Sekunden, Filament in mm) zwischen der optimierten Variante und der gültigen
/// Variante ohne Optimierung. Beide müssen die Stützenprüfung bereits bestanden haben – Druckbarkeit geht vor.
/// Gibt den Grund zurück, wenn die Variante ohne Optimierung gedruckt werden soll.
/// - Zeit: nur, was laut Engine schneller ist.
/// - Material: weniger Filament, aber nicht um den Preis unverhältnismäßig längerer Druckzeit
///   (Zeitzuwachs höchstens doppelt so groß wie die relative Filamentersparnis, mindestens 2 % erlaubt).
/// - Intelligente Automatik: relative Zeit- und Filamentänderung zusammen dürfen nicht schlechter sein.
/// - Stabilität, Entfernbarkeit: kaufen bewusst Material oder Zeit, keine Rücknahme aus Effizienzgründen.
pub fn prefer_plain(goal: Goal, adapted: (f64, f64), plain: (f64, f64)) -> Option<&'static str> {
    let ((ta, fa), (tp, fp)) = (adapted, plain);
    if !(ta > 0.0 && tp > 0.0 && fa > 0.0 && fp > 0.0) {
        return None;
    }
    let time = ta / tp - 1.0;
    let filament = fa / fp - 1.0;
    match goal {
        Goal::Time => (time > 0.0).then_some("die Engine schätzt die Variante ohne Optimierung schneller"),
        Goal::Material if filament >= 0.0 => Some("die Engine braucht für die Variante ohne Optimierung weniger Filament"),
        Goal::Material => (time > f64::max(0.02, 2.0 * -filament))
            .then_some("die Filamentersparnis ist im Verhältnis zur längeren Druckzeit zu gering"),
        // Entscheidungsmaß, kein Rauschen: Die Engine liefert bei identischer Eingabe bis auf 0,03 % dieselbe Schätzung.
        // An 40 Vergleichsfällen (balanced gegen off) nimmt die Schwelle 0,5 % genau 4 zurück (hohe Platte, +0,9 bis +1,0 %
        // ohne Schlankheitsgewinn); bei 0 % wären es 13, bei 1 % keiner. Darunter bleibt die optimierte Bemessung.
        Goal::Balanced => (time + filament > 0.005).then_some("die Variante ohne Optimierung ist laut Engine insgesamt günstiger (Zeit und Filament)"),
        _ => None,
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Weights {
    pub volume: f64,
    pub slender: f64,
    pub contact: f64,
    pub marks: f64,
    pub pieces: f64,
}

/// Was die Dimensionierung vom Prozess braucht.
#[derive(Clone, Copy, Debug)]
pub struct Process {
    pub line_width: f64,
    pub layer: f64,
    /// TPU/Flex: weich, knickt früher.
    pub flexible: bool,
}

impl Process {
    pub fn of(resolved: &Map<String, Value>, range_heights: &[Value]) -> Process {
        let env = super::plan::env_of(resolved, range_heights);
        let kind = resolved
            .get("filament_type")
            .map(|v| match v {
                Value::Array(list) => list.first().and_then(Value::as_str).unwrap_or_default().to_owned(),
                Value::String(s) => s.split(';').next().unwrap_or_default().to_owned(),
                _ => String::new(),
            })
            .unwrap_or_default()
            .to_ascii_uppercase();
        Process { line_width: env.line_width.max(0.1), layer: env.layer.max(0.02), flexible: kind.contains("FLEX") || kind.contains("TPU") }
    }
}

fn limit(name: &str) -> (f64, f64) {
    SHAPE.iter().find(|(n, ..)| *n == name).map_or((0.0, f64::MAX), |(_, _, low, high)| (*low, *high))
}

fn round(v: f64) -> f64 {
    (v * 20.0).round() / 20.0
}

/// Maße einer einzelnen Stütze aus ihrer Höhe. `user`: eingestellte Form als Ausgangspunkt.
/// `spacing`: Rasterabstand der Stützen; breitere Äste würden den Nachbarn den Weg nehmen und lange Umwege erzwingen.
pub fn dimensioned(user: Shape, height: f64, spacing: f64, process: Process, goal: Goal) -> Shape {
    if goal == Goal::Off {
        return user;
    }
    let lw = process.line_width;
    let clamp = |name: &str, v: f64| {
        let (low, high) = limit(name);
        round(v.clamp(low, high))
    };
    // Ein hohler Ast braucht mindestens drei Bahnbreiten, sonst verschmilzt die Wand zu einem unsauberen Strich.
    let least_body = (3.0 * lw).max(limit("bodyWidth").0);
    let target = goal.slender_target() * if process.flexible { 0.6 } else { 1.0 };
    let need = height / target;
    // Höchstens drei Viertel des Stützenabstands (nie unter dem eingestellten Wert): Hohe Stützen gewinnen Stabilität
    // über gemeinsame, verdickte Stämme statt über einzelne breite Äste, die sich gegenseitig verdrängen.
    let cap = f64::max(f64::min(if goal == Goal::Stability { 8.0 } else { 6.0 }, 0.75 * spacing), user.body_width);
    let body = if goal.lean() { need.max(least_body).min(cap) } else { need.max(user.body_width).max(least_body).min(cap) };
    let body = clamp("bodyWidth", body);

    let tip_factor = match goal {
        Goal::Removal => 0.85,
        Goal::Stability => 1.15,
        _ => 1.0,
    };
    let tip = clamp("tipWidth", (user.tip_width * tip_factor).max(2.0 * lw).min(body));
    let contact_factor = match goal {
        Goal::Removal => 0.8,
        Goal::Stability => 1.15,
        _ => 1.0,
    };
    let contact = clamp("contactWidth", (user.contact_width * contact_factor).max(tip).max(3.0 * lw));
    let tip_height = clamp("tipHeight", user.tip_height.max(2.0 * process.layer));

    // Standfläche gegen Kippen: wächst mit der Höhe.
    let spread = match goal {
        Goal::Stability => 0.12,
        Goal::Balanced | Goal::Removal => 0.08,
        _ => 0.06,
    };
    let base = 1.5 * body + spread * height;
    let base = if goal.lean() { base } else { base.max(user.base_width) };
    // Die Fußschräge darf nicht flacher als 45° werden, sonst hängt ihr Rand in der Luft (am G-Code nachgewiesen bei
    // breitem Fuß und 0,3-mm-Schichten). Darum wächst die Fußhöhe mit; reicht die größte Fußhöhe nicht, wird der Fuß schmaler.
    let (_, tallest) = limit("baseHeight");
    let base_width = clamp("baseWidth", base.max(body).min(body + 2.0 * tallest));
    let base_height = clamp("baseHeight", user.base_height.max(3.0 * process.layer).max((base_width - body) / 2.0));

    let branch_angle = if goal == Goal::Stability { user.branch_angle.min(35.0) } else { user.branch_angle };
    let thicken = match goal {
        Goal::Stability => user.thicken.max(50.0),
        Goal::Material => user.thicken.min(15.0),
        _ => user.thicken,
    };
    Shape { body_width: body, tip_width: tip, contact_width: contact, tip_height, base_width, base_height, branch_angle: clamp("branchAngle", branch_angle), thicken: clamp("thicken", thicken), fan_count: user.fan_count }
}

/// Größter Abstand zwischen verbleibenden Kontakten, den die Ausdünnung zulässt (mm). Darüber trägt die Kontaktlage
/// zwischen zwei Spitzen nicht mehr sicher.
const MOST_THINNED_GAP: f64 = 8.0;

/// Rasterzelle aus der Kennung automatischer Flächenstützen („auto-<ix>-<iy>-<ebene>“).
fn cell_of(id: &str) -> Option<(i64, i64, i64)> {
    let mut parts = id.strip_prefix("auto-")?.split('-');
    let ix = parts.next()?.parse().ok()?;
    let iy = parts.next()?.parse().ok()?;
    let level = parts.next()?.parse().ok()?;
    parts.next().is_none().then_some((ix, iy, level))
}

/// Örtliche Ausdünnung: Im Inneren ebener Überhangflächen (alle acht Nachbarn vorhanden, gleiche Höhe) entfällt jede
/// zweite Baumstütze im Schachbrett. Ränder, Kanten, Tiefpunkte, Pfeiler, Knotenbleche und Fächer bleiben vollständig.
/// Ergibt lokal unterschiedliche Abstände innerhalb eines Bauteils. Gibt die Zahl entfernter Stützen zurück.
pub fn thin_out(supports: &mut Vec<Support>, spacing: f64, goal: Goal) -> usize {
    let factor = goal.spacing_factor();
    if factor <= 1.0 || spacing * factor > MOST_THINNED_GAP {
        return 0;
    }
    let flat = (0.25 * spacing).min(1.0);
    let thinnable = |p: &Support| p.style() == Some("tree") && p.source.as_deref() != Some("manual") && p.placed.is_none() && p.mixed.is_none();
    let mut grid: std::collections::HashMap<(i64, i64), Vec<(f64, bool)>> = std::collections::HashMap::new();
    for p in supports.iter() {
        if let Some((ix, iy, _)) = cell_of(&p.id) {
            grid.entry((ix, iy)).or_default().push((p.surface_z, thinnable(p)));
        }
    }
    let interior = |ix: i64, iy: i64, z: f64| {
        (-1..=1).all(|dx| (-1..=1).all(|dy| (dx == 0 && dy == 0) || grid.get(&(ix + dx, iy + dy)).is_some_and(|list| list.iter().any(|&(other, ok)| ok && (other - z).abs() <= flat))))
    };
    let before = supports.len();
    supports.retain(|p| {
        let Some((ix, iy, _)) = cell_of(&p.id) else { return true };
        !(thinnable(p) && (ix + iy).rem_euclid(2) == 1 && interior(ix, iy, p.surface_z))
    });
    before - supports.len()
}

/// Wendet die Dimensionierung auf frisch erzeugte automatische Stützen an. Gibt die Anzahl angepasster Stützen zurück.
pub fn dimension_all(supports: &mut [Support], user: Shape, spacing: f64, goal: Goal, process: Process) -> usize {
    if goal == Goal::Off {
        return 0;
    }
    let mut changed = 0;
    for support in supports.iter_mut() {
        if support.source.as_deref() == Some("manual") || !super::types::is_body(support.style()) {
            continue;
        }
        let height = (support.surface_z - support.bottom_z).max(0.0);
        let mut shape = dimensioned(user, height, spacing, process, goal);
        // Knotenblech und Fächer (noch nicht freigegeben): Spitze und Kontakt bleiben wie eingestellt. Mit schmalerer Spitze
        // hing der Wandschuh eines Knotenblechs nachweislich in der Luft (G-Code, Stützenteil, „Entfernbarkeit“).
        if matches!(support.style(), Some("gusset" | "fan")) || support.mixed == Some(true) {
            shape.tip_width = user.tip_width;
            shape.contact_width = user.contact_width;
            shape.tip_height = user.tip_height;
        }
        support.shape = Some(shape.to_map());
        support.extra.insert("adaptive".into(), Value::String(goal.name().into()));
        changed += 1;
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;

    const P: Process = Process { line_width: 0.45, layer: 0.2, flexible: false };
    const S: f64 = 10.0;

    #[test]
    fn engine_decision_follows_the_goal() {
        // (Sekunden, Filament)
        let plain = (1000.0, 1000.0);
        assert!(prefer_plain(Goal::Time, (1001.0, 900.0), plain).is_some());
        assert!(prefer_plain(Goal::Time, (990.0, 1100.0), plain).is_none());
        assert!(prefer_plain(Goal::Material, (990.0, 1001.0), plain).is_some());
        // 6 % weniger Filament bei 3 % mehr Zeit: verhältnismäßig.
        assert!(prefer_plain(Goal::Material, (1030.0, 940.0), plain).is_none());
        // 1 % weniger Filament bei 5 % mehr Zeit: unverhältnismäßig.
        assert!(prefer_plain(Goal::Material, (1050.0, 990.0), plain).is_some());
        assert!(prefer_plain(Goal::Balanced, (1010.0, 1005.0), plain).is_some());
        assert!(prefer_plain(Goal::Balanced, (1002.0, 1001.0), plain).is_none());
        assert!(prefer_plain(Goal::Balanced, (1010.0, 950.0), plain).is_none());
        for goal in [Goal::Stability, Goal::Removal, Goal::Off] {
            assert!(prefer_plain(goal, (2000.0, 2000.0), plain).is_none());
        }
        assert!(prefer_plain(Goal::Time, (0.0, 0.0), plain).is_none());
    }

    #[test]
    fn off_keeps_the_user_shape() {
        let user = Shape::of(None);
        assert_eq!(dimensioned(user, 80.0, S, P, Goal::Off).values(), user.values());
    }

    #[test]
    fn tall_supports_get_thicker_and_wider_than_short_ones() {
        let user = Shape::of(None);
        for goal in [Goal::Balanced, Goal::Stability, Goal::Material, Goal::Time, Goal::Removal] {
            let short = dimensioned(user, 8.0, S, P, goal);
            let tall = dimensioned(user, 90.0, S, P, goal);
            assert!(tall.body_width > short.body_width, "{goal:?}");
            assert!(tall.base_width > short.base_width, "{goal:?}");
            // Nie dünner als drei Bahnbreiten, nie außerhalb der Grenzen.
            for shape in [short, tall] {
                assert!(shape.body_width >= 3.0 * P.line_width - 1e-9);
                assert!(shape.tip_width >= 2.0 * P.line_width - 1e-9 && shape.tip_width <= shape.body_width + 1e-9);
                for ((name, _, low, high), v) in SHAPE.iter().zip(shape.values()) {
                    assert!(v >= *low && v <= *high, "{name} {v}");
                }
            }
        }
    }

    #[test]
    fn material_goal_saves_on_short_supports_stability_never_goes_below_the_user() {
        let user = Shape::of(None);
        assert!(dimensioned(user, 5.0, S, P, Goal::Material).body_width < user.body_width);
        assert!(dimensioned(user, 5.0, S, P, Goal::Stability).body_width >= user.body_width);
        assert!(dimensioned(user, 60.0, S, P, Goal::Stability).body_width > dimensioned(user, 60.0, S, P, Goal::Material).body_width);
        assert!(dimensioned(user, 60.0, S, P, Goal::Removal).contact_width < dimensioned(user, 60.0, S, P, Goal::Stability).contact_width);
    }

    #[test]
    fn the_foot_flare_is_never_flatter_than_45_degrees() {
        let user = Shape::of(None);
        for goal in [Goal::Balanced, Goal::Stability, Goal::Material, Goal::Time, Goal::Removal] {
            for height in [5.0, 30.0, 110.0, 200.0] {
                for layer in [0.1, 0.2, 0.3] {
                    let shape = dimensioned(user, height, S, Process { layer, ..P }, goal);
                    assert!((shape.base_width - shape.body_width) / 2.0 <= shape.base_height + 1e-9, "{goal:?} {height} {layer}: {shape:?}");
                }
            }
        }
    }

    fn auto(ix: i64, iy: i64, z: f64, style: &str) -> Support {
        Support {
            id: format!("auto-{ix}-{iy}-0"), x: ix as f64 * 4.0, y: iy as f64 * 4.0, bottom_z: 0.0, top_z: z - 0.2, surface_z: z, landing: Some("bed".into()),
            source: Some("automatic".into()), face_id: None, style: Some(style.into()), size: None, shape: None, placed: None, mixed: None, slim: false, extra: Map::new(),
        }
    }

    #[test]
    fn thinning_removes_only_interior_flat_tree_contacts_in_a_checkerboard() {
        // 5 × 5 ebene Fläche: Inneres 3 × 3, davon 4 Felder mit ungerader Summe.
        let mut list: Vec<Support> = (0..5).flat_map(|ix| (0..5).map(move |iy| auto(ix, iy, 20.0, "tree"))).collect();
        assert_eq!(thin_out(&mut list.clone(), 4.0, Goal::Balanced), 0);
        assert_eq!(thin_out(&mut list.clone(), 4.0, Goal::Stability), 0);
        assert_eq!(thin_out(&mut list, 4.0, Goal::Material), 4);
        // Ränder bleiben vollständig.
        assert_eq!(list.iter().filter(|p| p.x == 0.0 || p.y == 0.0 || p.x == 16.0 || p.y == 16.0).count(), 16);
        // Kein verbleibender Kontakt im Inneren ist weiter als Raster × √2 vom nächsten entfernt.
        for p in &list {
            let nearest = list.iter().filter(|q| q.id != p.id).map(|q| (q.x - p.x).hypot(q.y - p.y)).fold(f64::INFINITY, f64::min);
            assert!(nearest <= 4.0 * std::f64::consts::SQRT_2 + 1e-9);
        }
    }

    #[test]
    fn thinning_keeps_slopes_pillars_manual_and_wide_grids() {
        // Schräge: Nachbarn deutlich höher oder tiefer.
        let mut slope: Vec<Support> = (0..5).flat_map(|ix| (0..5).map(move |iy| auto(ix, iy, 20.0 + 2.0 * ix as f64, "tree"))).collect();
        assert_eq!(thin_out(&mut slope, 4.0, Goal::Material), 0);
        let mut pillars: Vec<Support> = (0..5).flat_map(|ix| (0..5).map(move |iy| auto(ix, iy, 20.0, "pillar"))).collect();
        assert_eq!(thin_out(&mut pillars, 4.0, Goal::Material), 0);
        let mut manual: Vec<Support> = (0..5).flat_map(|ix| (0..5).map(move |iy| Support { source: Some("manual".into()), ..auto(ix, iy, 20.0, "tree") })).collect();
        assert_eq!(thin_out(&mut manual, 4.0, Goal::Material), 0);
        // 6 mm × √2 > 8 mm: zu weit für eine sichere Kontaktlage dazwischen.
        let mut wide: Vec<Support> = (0..5).flat_map(|ix| (0..5).map(move |iy| auto(ix, iy, 20.0, "tree"))).collect();
        assert_eq!(thin_out(&mut wide, 6.0, Goal::Material), 0);
    }

    #[test]
    fn dense_grids_cap_the_branch_width_but_never_below_the_user_value() {
        let user = Shape::of(None);
        let dense = dimensioned(user, 120.0, 4.0, P, Goal::Stability);
        assert!(dense.body_width <= user.body_width + 1e-9, "{}", dense.body_width);
        assert!(dense.body_width >= user.body_width - 1e-9);
        assert!(dense.thicken >= 50.0);
    }

    #[test]
    fn wide_nozzles_and_flexible_material_raise_the_minimum() {
        let user = Shape::of(None);
        let wide = Process { line_width: 1.0, ..P };
        assert!(dimensioned(user, 5.0, S, wide, Goal::Material).body_width >= 3.0);
        let flex = Process { flexible: true, ..P };
        assert!(dimensioned(user, 70.0, S, flex, Goal::Balanced).body_width > dimensioned(user, 70.0, S, P, Goal::Balanced).body_width);
    }

    #[test]
    fn manual_and_pillars_stay_untouched() {
        let make = |style: &str, source: &str| Support {
            id: "a".into(), x: 0.0, y: 0.0, bottom_z: 0.0, top_z: 50.0, surface_z: 50.0, landing: Some("bed".into()), source: Some(source.into()),
            face_id: None, style: Some(style.into()), size: None, shape: None, placed: None, mixed: None, slim: false, extra: Map::new(),
        };
        let mut list = vec![make("tree", "manual"), make("pillar", "automatic"), make("tree", "automatic"), make("gusset", "automatic")];
        assert_eq!(dimension_all(&mut list, Shape::of(None), S, Goal::Removal, P), 2);
        let gusset = Shape::of(list[3].shape.as_ref());
        assert_eq!((gusset.tip_width, gusset.contact_width), (Shape::of(None).tip_width, Shape::of(None).contact_width));
        assert!(list[0].shape.is_none() && list[1].shape.is_none() && list[2].shape.is_some());
        assert_eq!(dimension_all(&mut list, Shape::of(None), S, Goal::Off, P), 0);
    }
}
