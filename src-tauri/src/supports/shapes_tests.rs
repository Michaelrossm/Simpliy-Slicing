use super::{
    context::{Bed, Context, Env, Point},
    field::{Solid, SolidField},
    generate,
    input::{aligned, Item, ModelInput},
    shapes::{route_supports, RouteCache, Routed},
    test_support::{box_mesh, boxes},
    types::{Settings, Support},
};
use serde_json::{json, Value};

const BED: Bed = Bed { min_x: 0.0, max_x: 100.0, min_y: 0.0, max_y: 100.0 };

fn env() -> Env {
    Env { layer: 0.2, first_layer: 0.2, variable: false, gap: 0.2, bottom_gap: 0.2, xy_gap: 0.3, line_width: 0.45, interfaces: 2.0, spacing: 0.2, contact_gap: 2.5, angle: 0.0, grid: false, loops: false, bottom_layers: 0.0, bottom_pitch: 0.65, raft: false }
}

fn contact(style: &str, z: f64) -> Support {
    serde_json::from_value(json!({"id": "a", "x": 50.0, "y": 50.0, "bottomZ": 0.0, "topZ": z - 0.2, "surfaceZ": z, "style": style})).unwrap()
}

fn route(solid: &[[f64; 6]], contacts: &[Support], bed_only: bool) -> Routed {
    let (vertices, indices) = box_mesh(solid);
    let field = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
    route_supports(&Context::new(&field, env(), BED, bed_only), contacts, &RouteCache::default())
}

fn straight(routed: &Routed) {
    for p in routed.branches.iter().flatten() {
        assert!((p[0] - 50.0).hypot(p[1] - 50.0) < 1e-6, "{p:?}");
    }
}

fn bends(branch: &[Point]) -> usize {
    let mut before: Option<[f64; 3]> = None;
    let mut count = 0;
    for pair in branch.windows(2) {
        let d = [0, 1, 2].map(|k| pair[1][k] - pair[0][k]);
        let length = crate::util::hypot3(d[0], d[1], d[2]);
        if length < 0.05 {
            continue;
        }
        let d = d.map(|v| v / length);
        if before.is_some_and(|b| b[0] * d[0] + b[1] * d[1] + b[2] * d[2] < 0.985) {
            count += 1;
        }
        before = Some(d);
    }
    count
}

#[test]
fn the_field_sees_walls_floors_and_free_bands() {
    let (vertices, indices) = box_mesh(&[[10.0, 10.0, 10.0, 50.0, 50.0, 15.0]]);
    let field = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
    assert!(field.free(50.0, 50.0, 1.0, 1.0, 9.9));
    assert!(!field.free(50.0, 50.0, 1.0, 1.0, 10.1));
    assert!(!field.free(50.0, 50.0, 1.0, 14.0, 16.0));
    assert!(field.free(56.0, 50.0, 0.9, 12.0, 14.0));
    assert!(!field.free(56.0, 50.0, 1.1, 12.0, 14.0));
    assert_eq!(field.floor_below(50.0, 50.0, 30.0), 20.0);
}

#[test]
fn every_shape_reaches_its_contacts_below_the_gap() {
    let table = [[24.0, 20.0, 3.0, 50.0, 50.0, 21.5], [4.0, 20.0, 20.0, 40.0, 50.0, 10.0]];
    for style in ["tree", "fan", "gusset"] {
        let settings = Settings { style: style.into(), ..Settings::default() };
        let contacts: Vec<Support> =
            generate::automatic(&boxes(&table), &settings, None).supports.into_iter().filter(|p| p.x > 45.0).collect();
        assert!(contacts.len() > 5);
        let routed = route(&table, &contacts, false);
        assert!(routed.routes.iter().all(|r| r.ok), "{style}");
        for p in routed.branches.iter().flatten() {
            assert!(p[2] <= 19.8 + 1e-6 && p[2] >= -1e-6, "{style} {p:?}");
            assert!(style == "gusset" || p[0] - p[3] >= 42.0 - 1e-3, "{style} {p:?}");
        }
    }
}

#[test]
fn a_free_overhang_gets_a_straight_column_also_instead_of_a_gusset() {
    let routed = route(&[[30.0, 30.0, 3.0, 50.0, 50.0, 41.5]], &[contact("gusset", 40.0)], false);
    assert!(routed.routes[0].ok && routed.routes[0].as_tree);
    straight(&routed);
}

#[test]
fn above_a_ledge_the_column_lands_straight_on_it() {
    let solid = [[30.0, 30.0, 10.0, 50.0, 50.0, 5.0], [10.0, 10.0, 3.0, 50.0, 50.0, 31.5]];
    let routed = route(&solid, &[contact("tree", 30.0)], false);
    assert!(routed.routes[0].ok && routed.routes[0].floor > 9.9);
    straight(&routed);
}

#[test]
fn around_an_obstacle_there_is_one_bend_at_most() {
    let solid = [[8.0, 8.0, 10.0, 50.0, 50.0, 15.0], [10.0, 10.0, 3.0, 50.0, 50.0, 51.5]];
    let routed = route(&solid, &[contact("tree", 50.0)], true);
    assert!(routed.routes[0].ok);
    assert!(routed.branches.iter().flatten().any(|p| p[2] < 1e-6));
    assert!(routed.branches.iter().all(|branch| bends(branch) <= 1));
}

#[test]
fn initial_routes_are_reused_only_until_collision_field_changes() {
    let clear = [[10.0, 10.0, 3.0, 50.0, 50.0, 51.5]];
    let blocked = [[8.0, 8.0, 10.0, 50.0, 50.0, 15.0], clear[0]];
    let (vertices, indices) = box_mesh(&clear);
    let field = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
    let cache = RouteCache::default();
    let contacts = [contact("tree", 50.0)];
    let first = route_supports(&Context::new(&field, env(), BED, true), &contacts, &cache);
    let repeated = route_supports(&Context::new(&field, env(), BED, true), &contacts, &cache);
    assert_eq!(first.branches, repeated.branches);
    let (vertices, indices) = box_mesh(&blocked);
    let field = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
    cache.clear();
    let after_change = route_supports(&Context::new(&field, env(), BED, true), &contacts, &cache);
    let fresh = route_supports(&Context::new(&field, env(), BED, true), &contacts, &RouteCache::default());
    assert_eq!(after_change.branches, fresh.branches);
    assert_ne!(first.branches, after_change.branches);
}

#[test]
fn contact_follows_a_slope() {
    let (mut vertices, indices) = box_mesh(&[[24.0, 20.0, 4.0, 0.0, 0.0, 0.0]]);
    for p in vertices.chunks_exact_mut(3) {
        let (x, y, z) = (p[0], p[1], p[2]);
        p.copy_from_slice(&[x + 50.0, y + 50.0, 0.7 * x + z + 30.0]);
    }
    let field = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
    let routed = route_supports(&Context::new(&field, env(), BED, false), &[contact("tree", 28.0)], &RouteCache::default());
    assert!(routed.routes[0].ok && routed.routes[0].samples.len() > 2);
    for [x, _, z] in &routed.routes[0].samples {
        let gap = 28.0 + (x - 50.0) * 0.7 - z;
        assert!((0.15..1.25).contains(&gap), "{x} {z} {gap}");
    }
    let highest = routed.dense.iter().chain(&routed.strips).fold(0.0, |top: f64, block| top.max(block[5]));
    assert!(highest > 28.2, "uphill must rise above the tip");
}

#[test]
fn next_to_a_wall_a_slim_tip_steps_aside() {
    let solid = [[10.0, 30.0, 28.5, 45.0, 50.0, 14.25], [30.0, 30.0, 3.0, 55.0, 50.0, 30.0], [20.0, 30.0, 4.0, 60.0, 50.0, 2.0]];
    let mut point = contact("tree", 28.5);
    point.bottom_z = 4.0;
    point.x = 50.4;
    point.slim = true;
    let routed = route(&solid, &[point], false);
    assert!(routed.routes[0].ok);
    let top = routed.branches.iter().flatten().fold([0.0; 4], |top: Point, p| if p[2] > top[2] { *p } else { top });
    assert!(top[0] > 50.9 && top[0] < 52.3, "{top:?}");
}

#[test]
fn a_branch_over_empty_space_does_not_rest() {
    let (vertices, indices) = box_mesh(&[[20.0, 20.0, 10.0, 50.0, 50.0, 5.0]]);
    let field = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
    let ctx = Context::new(&field, env(), BED, false);
    let foot = |x: f64, z: f64| super::contact::resting_foot(&ctx, [x, 50.0, z, 1.5]);
    assert!(foot(50.0, 10.2).is_some());
    assert!(foot(60.8, 10.2).is_none());
    assert!(foot(50.0, 16.0).is_none());
}

#[test]
fn moving_keeps_supports_and_rotating_marks_them_stale() {
    let signature = |x: f64, row: f64| json!(["x", 42, [[row, 0, 0], [0, 1, 0], [0, 0, 1]], [x, 80, 0], []]).to_string();
    let stored = json!({"schema": 1, "signature": signature(100.0, 1.0), "automatic": [], "manual": [contact("tree", 10.0)]});
    let input = |x: f64, row: f64| ModelInput {
        id: "m".into(),
        path: "x".into(),
        signature: signature(x, row),
        rows: [[row, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        offset: [x, 80.0, 0.0],
        cut: false,
        parts: Vec::new(),
        stored: stored.clone(),
        resolved: Default::default(),
        range_heights: Vec::new(),
        range_spans: Vec::new(),
    };
    let moved = aligned(&input(110.0, 1.0));
    assert_eq!(moved.manual[0].x, 60.0);
    assert_eq!(moved.signature, signature(110.0, 1.0));
    let mesh = std::sync::Arc::new(crate::mesh::Mesh { vertices: Vec::new(), triangles: Vec::new() });
    assert!(!Item::new(input(110.0, 1.0), mesh.clone(), BED).unwrap().stale);
    assert!(Item::new(input(100.0, 2.0), mesh, BED).unwrap().stale);
}

#[test]
fn other_path_with_same_mesh_keeps_supports() {
    // Projekt öffnen legt das Modell als Kopie unter neuem Pfad ab; Inhalts-Hash bleibt gleich.
    let signature = |path: &str, hash: Value| json!([path, hash, [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [100, 80, 0], []]).to_string();
    let input = |stored_path: &str, now_path: &str, hash: Value| ModelInput {
        id: "m".into(),
        path: now_path.into(),
        signature: signature(now_path, hash.clone()),
        rows: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        offset: [100.0, 80.0, 0.0],
        cut: false,
        parts: Vec::new(),
        stored: json!({"schema": 1, "signature": signature(stored_path, hash), "automatic": [], "manual": [contact("tree", 10.0)]}),
        resolved: Default::default(),
        range_heights: Vec::new(),
        range_spans: Vec::new(),
    };
    let mesh = || std::sync::Arc::new(crate::mesh::Mesh { vertices: Vec::new(), triangles: Vec::new() });
    assert!(!Item::new(input("alt.stl", "projekt/model-0.stl", json!(42)), mesh(), BED).unwrap().stale);
    // Ohne Inhalts-Hash bleibt ein anderer Pfad ein anderes Modell.
    assert!(Item::new(input("alt.stl", "projekt/model-0.stl", Value::Null), mesh(), BED).unwrap().stale);
}

#[test]
fn a_pillar_on_the_part_becomes_a_straight_column() {
    // Prusa legte die unterste Lage solcher Pfeiler auf Schraegen, eine Bahn hing dann in der Luft.
    let solid = [[30.0, 30.0, 2.0, 50.0, 50.0, 28.0], [30.0, 30.0, 2.0, 50.0, 50.0, 4.0]];
    let mut point = contact("pillar", 27.0);
    point.bottom_z = 5.0;
    point.size = Some(4.0);
    assert!(super::types::is_column(&point));
    let routed = route(&solid, &[point], false);
    assert!(routed.routes[0].ok);
    assert!(!routed.routes[0].as_tree, "zaehlt nicht als Ersatzform");
    straight(&routed);
}


#[test]
fn a_column_never_bends_around_an_obstacle() {
    // Pfeiler bleiben Pfeiler: Passt keine gerade Säule, übernimmt Prusas gerader Pfeiler.
    for x in [44.0, 45.0, 45.5, 46.0, 46.5, 47.0, 48.0] {
        let solid = [[8.0, 8.0, 10.0, x, 50.0, 15.0], [10.0, 10.0, 3.0, 50.0, 50.0, 51.5], [30.0, 30.0, 2.0, 50.0, 50.0, 1.0]];
        let mut point = contact("pillar", 50.0);
        point.bottom_z = 2.0;
        let routed = route(&solid, &[point], false);
        if routed.routes[0].ok {
            straight(&routed);
        }
    }
}

#[test]
fn foot_does_not_count_cells_blocked_by_xy_clearance() {
    use super::field::PostShape;
    let (vertices, indices) = box_mesh(&[[20.0, 20.0, 10.0, 50.0, 50.0, 5.0]]);
    let mut field = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
    let foot = [50.0, 50.0, 11.0, 1.5];
    let mut settings = env(); settings.xy_gap = 0.5;
    assert!(super::contact::resting_foot(&Context::new(&field, settings, BED, false), foot).is_some());
    field.add_post(PostShape { x: 50.0, y: 50.0, half: 2.0, low: 10.3, high: 11.2, round: false });
    assert!(super::contact::resting_foot(&Context::new(&field, settings, BED, false), foot).is_none());
}
#[test]
fn parallel_workers_inherit_view_cancellation_without_affecting_slicing() {
    use super::{plan, shapes};
    plan::set_view_token(u64::MAX);
    let items: Vec<_> = (0..64).collect();
    let cancelled = shapes::par_map(&items, |_, _| plan::cancelled());
    plan::end_view();
    assert!(cancelled.iter().all(|&v| v));
    let slicing = shapes::par_map(&items, |_, _| plan::cancelled());
    assert!(slicing.iter().all(|&v| !v));
}

#[test]
fn a_gusset_ends_before_the_wall_and_only_stands_on_flat_steep_walls() {
    // Sims an hoher Wand: der Ast endet um seinen Radius vor der Wand
    let ledge = [[4.0, 30.0, 40.0, 40.0, 50.0, 20.0], [8.0, 30.0, 2.0, 46.0, 50.0, 31.0]];
    let mut near = contact("gusset", 30.0);
    near.x = 48.0;
    let routed = route(&ledge, &[near.clone()], false);
    assert!(routed.routes[0].ok && !routed.routes[0].as_tree);
    let end = *routed.branches[0].last().unwrap();
    assert!(end[0] - end[3] >= 42.0 - 0.02, "{end:?}");
    let shoe = super::anchor::Shoe::of(&routed.branches[0], env()).unwrap();
    assert!((shoe.wall[0] - 42.0).abs() < 0.02, "{shoe:?}");
    // Wand schmaler als der Schuh: kein Knotenblech, sondern RÃƒÂ¼ckfall
    let thin = [[4.0, 0.5, 40.0, 40.0, 50.0, 20.0], [8.0, 30.0, 2.0, 46.0, 50.0, 31.0]];
    let routed = route(&thin, &[near], false);
    assert!(routed.routes[0].as_tree || !routed.routes[0].ok);
}

#[test]
fn thickening_never_carries_an_unchecked_radius_past_the_part() {
    // Wand 1 mm neben dem senkrechten StÃƒÂ¼ck zum Bett (x 51..55, z 10..20). Mit r 0,5 + Abstand 0,3 frei, mit r 1,5 nicht.
    // Gemessen 2026-12-08 an organisch-figur: der am Knick verdickte Stamm wurde ungeprÃƒÂ¼ft bis zum Bett weitergetragen.
    let (vertices, indices) = box_mesh(&[[4.0, 4.0, 10.0, 53.0, 50.0, 15.0]]);
    let field = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
    let ctx = Context::new(&field, env(), BED, false);
    let route = [[40.0, 50.0, 40.0, 0.5], [50.0, 50.0, 30.0, 0.5], [50.0, 50.0, 0.0, 0.5]];
    assert!(route.windows(2).all(|w| ctx.clear(w[0], w[1])), "der Weg selbst ist frei");
    let points = super::shapes::thickened(&ctx, &route, 1.5, false);
    assert!(points.windows(2).all(|w| ctx.clear(w[0], w[1])), "jedes StÃƒÂ¼ck geprÃƒÂ¼ft: {points:?}");
    assert_eq!(points.last().map(|p| [p[0], p[1], p[2]]), Some([50.0, 50.0, 0.0]));
    assert!(points.iter().any(|p| p[3] > 1.4), "oberhalb der Wand darf er dicker werden: {points:?}");
    // Niedrige Wand (x 51,2..55,2, z 0..6): oben dick, zum Bett verjÃ¼ngt.
    let (vertices, indices) = box_mesh(&[[4.0, 4.0, 6.0, 53.2, 50.0, 3.0]]);
    let low = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
    let ctx = Context::new(&low, env(), BED, false);
    let points = super::shapes::thickened(&ctx, &route, 1.5, false);
    assert!(points.windows(2).all(|w| ctx.clear(w[0], w[1])), "jedes StÃ¼ck geprÃ¼ft: {points:?}");
    assert!(points.iter().any(|p| p[3] > 1.4) && (points.last().unwrap()[3] - 0.5).abs() < 1e-9, "verjÃ¼ngt statt ungeprÃ¼ft: {points:?}");
    // Ohne Hindernis bleibt die volle Verdickung bis zum Bett.
    let empty = SolidField::new(&[]);
    let free = super::shapes::thickened(&Context::new(&empty, env(), BED, false), &route, 1.5, false);
    assert!((free.last().unwrap()[3] - 1.5).abs() < 1e-9, "{free:?}");
}

/// Dicht stehende Spitzen: Die Hälse dürfen einander nicht berühren, sonst schließen sie hohle Zwickel mit schwebenden
/// Wandschleifen ein (gemessen 2026-12-09, ueberhang-tisch ×1,6, Kontaktabstand 2 mm: Halsradius 1,3–1,5 bei 2,0 Achsabstand).
#[test]
fn necks_of_close_tips_never_touch_each_other() {
    let tip = |id: &str, x: f64, y: f64| -> Support {
        serde_json::from_value(json!({"id": id, "x": x, "y": y, "bottomZ": 0.0, "topZ": 29.8, "surfaceZ": 30.0, "style": "tree"})).unwrap()
    };
    let contacts = vec![tip("a", 48.0, 48.0), tip("b", 50.0, 48.0), tip("c", 48.0, 50.0), tip("d", 50.0, 50.0), tip("e", 52.0, 50.0)];
    let routed = route(&[[20.0, 20.0, 2.0, 50.0, 49.0, 31.0]], &contacts, true);
    assert!(!routed.branches.is_empty(), "Wege: {:?}", routed.routes.iter().map(|r| (r.ok, r.reached, r.tip)).collect::<Vec<_>>());
    let tops: Vec<&Vec<Point>> = routed.branches.iter().filter(|b| b.first().is_some_and(|p| p[2] > 29.0)).collect();
    assert!(tops.len() >= 4, "Hälse der Spitzen: {}", tops.len());
    for (i, a) in tops.iter().enumerate() {
        for b in tops.iter().skip(i + 1) {
            for p in a.iter() {
                for q in b.iter().filter(|q| (q[2] - p[2]).abs() < 1e-6) {
                    let gap = (p[0] - q[0]).hypot(p[1] - q[1]) - p[3] - q[3];
                    assert!(gap >= 0.19, "Hälse berühren sich: {p:?} {q:?} lichte Weite {gap:.3}");
                }
            }
        }
    }
}

/// Stammbegrenzung nach Nachbarabstand (gemessen 2026-12-09, ueberhang-tisch ×1,6, Kontaktabstand 2 mm, Stämme auf 4-mm-Raster:
/// r 2,64/2,37, schwebende Wandschleifen bei Z 27,4). Ohne Toleranz an der Schwelle (`room − 0,1` = 1,7999999 < 1,8) griff die
/// Begrenzung auf genau diesem Raster nie; ohne die Durchdringungsgrenze bliebe es bei 2,64.
#[test]
fn trunk_limit_applies_on_the_four_millimetre_lattice() {
    let room = (4.0 - 0.2) / 2.0; // Achsabstand 4 mm
    assert!(room - 0.1 < 1.8, "Fließkomma: {}", room - 0.1);
    let limited = super::shapes::limited_trunk(2.64, 0.9, room, 0.4);
    assert!((limited - (room - 0.1 + 1.75 * 0.4)).abs() < 1e-9, "{limited}");
    assert!(limited < 2.64);
    // Zwei Stämme mit dieser Grenze durchdringen sich um höchstens 1,0 mm.
    assert!(2.0 * limited - 4.0 <= 1.0 + 1e-9, "{}", 2.0 * limited - 4.0);
    // Zu wenig Platz (halbe lichte Weite unter 2 Linienbreiten): unverändert dicht verschmolzen.
    assert_eq!(super::shapes::limited_trunk(2.64, 0.9, 0.7, 0.4), 2.64);
    // Nie dünner als am Stammkopf.
    assert_eq!(super::shapes::limited_trunk(3.0, 2.6, room, 0.4), 2.6);
    // Die Schwelle wächst mit der Linienbreite (0,6-mm-Düse: 1,2 mm).
    assert_eq!(super::shapes::limited_trunk(2.64, 0.9, 1.1 + 0.1 - 0.01, 0.6), 2.64);
    assert!(super::shapes::limited_trunk(3.5, 0.9, 1.3 + 0.1, 0.6) < 3.5);
}

/// Bohrung vereinfacht: ein Sockel (Auflage) und darueber eine Decke. Die Stuetzen stehen auf dem Sockel, nicht auf dem Bett.
#[test]
fn contacts_over_a_ledge_form_one_fan_standing_on_the_part() {
    const STYLE: &str = "fan";
    // Sockel von der Seite haengend ist nicht noetig: breiter Block auf dem Bett reicht fuer die Auflage-Funktion.
    let solid = [[60.0, 60.0, 20.0, 50.0, 50.0, 10.0], [60.0, 60.0, 5.0, 50.0, 50.0, 42.5]];
    let contacts: Vec<Support> = (0..8)
        .map(|i| {
            let (x, y) = (38.0 + 6.0 * (i % 4) as f64, 46.0 + 8.0 * (i / 4) as f64);
            serde_json::from_value(json!({"id": format!("c{i}"), "x": x, "y": y, "bottomZ": 20.0, "topZ": 39.8, "surfaceZ": 40.0, "style": STYLE, "landing": "model"})).unwrap()
        })
        .collect();
    let routed = route(&solid, &contacts, false);
    println!("groups {} branches {} feet {} routes ok {:?} as_tree {:?}", routed.groups.len(), routed.branches.len(), routed.feet.len(), routed.routes.iter().map(|r| r.ok).collect::<Vec<_>>(), routed.routes.iter().map(|r| r.as_tree).collect::<Vec<_>>());
    assert!(routed.routes.iter().all(|r| r.ok && !r.as_tree));
    assert!(routed.groups.iter().filter(|g| g.contacts.len() >= 2).count() <= 2);
    let low = routed.branches.iter().flatten().map(|p| p[2]).fold(f64::INFINITY, f64::min);
    assert!(low >= 19.9, "Stamm steht auf dem Teil, nicht im Sockel: {low}");
}

/// Waagerechtes Rohr (Achse y), Aussenradius `ro`, Innenradius `ri`, auf dem Bett: die Bohrung ist ein runder Ueberhang.
fn tube_mesh(ro: f64, ri: f64, y0: f64, y1: f64) -> (Vec<f64>, Vec<u32>) {
    let n = 96;
    let (cx, cz) = (50.0, ro);
    let pt = |r: f64, a: f64, y: f64| [cx + r * a.cos(), y, cz + r * a.sin()];
    let mut v: Vec<[f64; 3]> = Vec::new();
    let mut tri = |p: [f64; 3], q: [f64; 3], r: [f64; 3], flip: bool| {
        if flip { v.extend([p, q, r]) } else { v.extend([p, r, q]) }
    };
    for i in 0..n {
        let (a, b) = (std::f64::consts::TAU * i as f64 / n as f64, std::f64::consts::TAU * (i + 1) as f64 / n as f64);
        // aussen (Normale nach aussen), innen (Normale zur Achse), Stirnflaechen
        for (r, flip) in [(ro, false), (ri, true)] {
            tri(pt(r, a, y0), pt(r, b, y0), pt(r, b, y1), flip);
            tri(pt(r, a, y0), pt(r, b, y1), pt(r, a, y1), flip);
        }
        tri(pt(ri, a, y0), pt(ro, a, y0), pt(ro, b, y0), false);
        tri(pt(ri, a, y0), pt(ro, b, y0), pt(ri, b, y0), false);
        tri(pt(ri, a, y1), pt(ro, b, y1), pt(ro, a, y1), false);
        tri(pt(ri, a, y1), pt(ri, b, y1), pt(ro, b, y1), false);
    }
    let vertices: Vec<f64> = v.iter().flatten().copied().collect();
    let indices = (0..(vertices.len() / 3) as u32).collect();
    (vertices, indices)
}

#[test]
fn a_small_bore_gets_no_fan_standing_on_the_part() {
    // Durchmesser 16 mm: unter der Grenze fuer Faecher auf dem Teil.
    let (vertices, indices) = tube_mesh(12.0, 8.0, 40.0, 64.0);
    let world = super::generate::World::new(vertices, indices);
    let settings = Settings { style: "auto".into(), ..Settings::default() };
    let supports = generate::automatic(&world, &settings, None).supports;
    let on_part_fans = supports.iter().filter(|p| p.style.as_deref() == Some("fan") && p.landing.as_deref() == Some("model")).count();
    assert_eq!(on_part_fans, 0, "kleine Bohrung: keine Faecher auf dem Teil");
}

#[test]
fn a_bore_gets_one_big_fan_standing_on_its_lowest_line() {
    let (vertices, indices) = tube_mesh(22.0, 16.0, 40.0, 64.0);
    let world = super::generate::World::new(vertices.clone(), indices.clone());
    let settings = Settings { style: "auto".into(), ..Settings::default() };
    let supports = generate::automatic(&world, &settings, None).supports;
    let mut counts = std::collections::BTreeMap::new();
    for p in &supports { *counts.entry((p.style.clone().unwrap_or_default(), p.landing.clone().unwrap_or_default())).or_insert(0) += 1; }
    println!("BORE {} {:?}", supports.len(), counts);
    println!("BORE heights {:?}", supports.iter().take(30).map(|p| (p.x.round(), p.bottom_z.round(), p.surface_z.round(), p.mixed)).collect::<Vec<_>>());
    let field = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
    let ctx = Context::new(&field, env(), BED, false);
    for (x, z, r) in [(50.0, 30.0, 1.4), (50.0, 20.0, 1.4), (50.0, 12.0, 1.4), (50.0, 30.0, 0.6), (52.0, 20.0, 1.4)] {
        println!("BORE landing x{x} z{z} r{r}: floor {} -> {:?}", field.floor_below(x, 52.0, z), ctx.landing([x, 52.0, z, r]).map(|l| (l.foot, l.floor, l.pad.len())));
    }
    let routed = route_supports(&ctx, &supports, &RouteCache::default());
    println!("BORE sizes {:?}", routed.groups.iter().map(|g| g.contacts.len()).filter(|n| *n >= 2).collect::<Vec<_>>());
    let biggest = routed.groups.iter().map(|g| g.contacts.len()).max().unwrap_or(0);
    assert!(biggest >= 20, "ein grosser Faecher statt vieler kleiner: {biggest}");
    assert!(routed.groups.iter().filter(|g| g.contacts.len() >= 2).count() <= 12);
    // Der Stamm des grossen Faechers steht auf dem Boden der Bohrung (z 6), nicht im Bauteil und nicht in der Luft.
    let big = routed.groups.iter().find(|g| g.contacts.len() == biggest).unwrap();
    let low = routed.branches[big.branches.clone()].iter().flatten().map(|p| p[2]).fold(f64::INFINITY, f64::min);
    assert!((5.9..=7.1).contains(&low), "Stammfuss auf der Auflage: {low}");
    println!("BORE routed groups {} multi {} ok {} tree-fallback {}", routed.groups.len(), routed.groups.iter().filter(|g| g.contacts.len() >= 2).count(), routed.routes.iter().filter(|r| r.ok).count(), routed.routes.iter().filter(|r| r.as_tree).count());
}

/// Hohe Stützen laufen auch weiter unten zusammen: ein Feld aus 4 × 4 Spitzen in 120 mm Höhe braucht nicht vier Stämme.
#[test]
fn tall_trees_keep_joining_further_down_and_stand_wider() {
    let field = |z: f64| -> (Routed, usize) {
        let contacts: Vec<Support> = (0..16).map(|i| serde_json::from_value(json!({
            "id": format!("t{i}"), "x": 44.0 + 4.0 * f64::from(i % 4), "y": 44.0 + 4.0 * f64::from(i / 4),
            "bottomZ": 0.0, "topZ": z - 0.2, "surfaceZ": z, "style": "tree"})).unwrap()).collect();
        let routed = route(&[[20.0, 20.0, 2.0, 50.0, 50.0, z + 1.0]], &contacts, true);
        assert!(routed.routes.iter().all(|r| r.ok));
        let trunks = routed.groups.len();
        (routed, trunks)
    };
    let (tall, trunks) = field(120.0);
    assert_eq!(trunks, 1, "ein gemeinsamer Stamm");
    let trunk = tall.branches.iter().filter(|b| b.first().unwrap()[2] - b.last().unwrap()[2] > 60.0).max_by(|a, b| a[0][2].total_cmp(&b[0][2])).expect("Stamm bis zum Bett");
    let (top, foot) = (trunk.first().unwrap()[3], trunk.last().unwrap()[3]);
    assert!(foot > top + 0.3, "unten breiter: {top} → {foot}");
    assert!(foot <= 1.5 * 2.5 + 1e-9, "Obergrenze: {foot}");
    // Kein Stück läuft flacher als der Astwinkel.
    for pair in tall.branches.iter().flat_map(|b| b.windows(2)) {
        let side = (pair[0][0] - pair[1][0]).hypot(pair[0][1] - pair[1][1]);
        assert!(side <= (pair[0][2] - pair[1][2]) * 40f64.to_radians().tan() + 1e-6, "{pair:?}");
    }
    // Niedrig bleibt es bei kurzen Wegen.
    assert!(field(12.0).1 > 1);
}

/// Nach unten breiter nur, wo Platz ist: Neben einer niedrigen Wand bleibt der geprüfte Weg frei.
#[test]
fn widening_towards_the_foot_is_checked_against_the_part() {
    let (vertices, indices) = box_mesh(&[[4.0, 4.0, 6.0, 54.0, 50.0, 3.0]]);
    let field = SolidField::new(&[Solid { vertices: &vertices, indices: &indices }]);
    let ctx = Context::new(&field, env(), BED, false);
    let route = [[50.0, 50.0, 100.0, 1.5], [50.0, 50.0, 0.0, 1.5]];
    let points = super::shapes::widened_to_foot(&ctx, &route, 3.0, false);
    assert!(points.windows(2).all(|w| ctx.clear(w[0], w[1])), "{points:?}");
    assert!(points[1][3] < 3.0);
    let empty = SolidField::new(&[]);
    let free = super::shapes::widened_to_foot(&Context::new(&empty, env(), BED, false), &route, 3.0, false);
    assert_eq!((free[0][3], free[1][3]), (1.5, 3.0));
}

/// Hohle Äste: Springt der Radius an einer Vereinigung, hängt eine Wand in der Luft (gemessen 2026-12-24 am gedrehten
/// Stützenteil: Stamm r 2,7 unter Ästen r 2,2). Der dickste ankommende Ast und der Stamm darunter müssen gleich breit sein.
#[test]
fn trunks_start_exactly_as_wide_as_the_widest_arm_above() {
    for (z, solids) in [(120.0, vec![]), (60.0, vec![[60.0, 60.0, 10.0, 50.0, 50.0, 5.0]]), (45.0, vec![[14.0, 40.0, 20.0, 42.0, 50.0, 10.0]])] {
        let contacts: Vec<Support> = (0..36).map(|i| serde_json::from_value(json!({
            "id": format!("t{i}"), "x": 40.0 + 4.0 * f64::from(i % 6), "y": 40.0 + 4.0 * f64::from(i / 6),
            "bottomZ": 0.0, "topZ": z - 0.2, "surfaceZ": z, "style": "tree"})).unwrap()).collect();
        let mut model: Vec<[f64; 6]> = solids;
        model.push([30.0, 30.0, 2.0, 50.0, 50.0, z + 1.0]);
        let routed = route(&model, &contacts, false);
        let mut joints = 0;
        for group in &routed.groups {
            let branches = &routed.branches[group.branches.clone()];
            for lower in branches.iter().filter(|b| b.len() > 1) {
                let top = lower[0];
                let widest = branches.iter().map(|b| b[b.len() - 1]).filter(|p| (0..3).all(|k| (p[k] - top[k]).abs() < 1e-6)).map(|p| p[3]).fold(0.0, f64::max);
                if widest > 0.0 {
                    joints += 1;
                    assert!((widest - top[3]).abs() < 0.011, "Höhe {z}: Äste {widest:.2}, darunter {:.2}", top[3]);
                }
            }
        }
        assert!(joints > 3, "Höhe {z}: {joints}");
    }
}

#[test]
fn gussets_close_together_share_one_wall_shoe() {
    let ledge = [[4.0, 30.0, 40.0, 40.0, 50.0, 20.0], [8.0, 30.0, 2.0, 46.0, 50.0, 31.0]];
    let mut first = contact("gusset", 30.0);
    first.x = 48.0;
    let mut second = first.clone();
    second.id = "zweite".into();
    second.y += 0.4;
    let routed = route(&ledge, &[first, second], false);
    assert!(routed.routes.iter().all(|r| r.ok && !r.as_tree));
    let shoes: Vec<_> = routed.branches.iter().map(|b| super::anchor::Shoe::of(b, env()).unwrap().wall).collect();
    assert_eq!(shoes.len(), 2);
    assert_eq!(shoes[0], shoes[1], "kein zweiter Schuh dicht daneben");
}
