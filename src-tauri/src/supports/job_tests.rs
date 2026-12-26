use super::{edit, generate, input::Item, job, test_support::box_mesh, types::Settings};
use crate::{mesh::Mesh, project};
use serde_json::{json, Value};
use std::sync::Arc;

fn table() -> Arc<Mesh> {
    table_width(20.)
}

fn table_width(width: f64) -> Arc<Mesh> {
    let (v, i) = box_mesh(&[[4., 4., 10., 0., 0., 5.], [width, 20., 2., 0., 0., 11.]]);
    Arc::new(Mesh {
        vertices: v.chunks_exact(3).map(|p| [p[0] as f32, p[1] as f32, p[2] as f32]).collect(),
        triangles: i.chunks_exact(3).map(|t| [t[0], t[1], t[2]]).collect(),
    })
}

fn support(x: f64, landing: &str, style: &str) -> Value {
    json!({"id": format!("p{x}"), "x": x, "y": 100.0, "bottomZ": 0.0, "topZ": 9.8, "surfaceZ": 10.0, "landing": landing, "style": style})
}

fn model(id: &str, x: f64, supports: Vec<Value>, settings: Value) -> Value {
    json!({
        "id": id, "path": "x", "signature": id, "rows": [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]], "offset": [x, 100., 0.],
        "stored": {"schema": 1, "signature": id, "settings": settings, "automatic": supports, "manual": []},
        "resolved": {
            "layer_height": 0.15, "support_material": "enforcers_only", "support_material_style": "grid",
            "support_material_contact_distance": 0.1, "support_material_interface_layers": 0,
        },
    })
}

fn expand(plate: Vec<Value>) -> (project::Job, job::Prepared) {
    let models: Vec<Value> = plate
        .iter()
        .map(|m| json!({"id": m["id"], "path": "x", "name": m["id"], "matrix": [1., 0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0.], "signature": null}))
        .collect();
    let mut job: project::Job = serde_json::from_value(json!({
        "config": {"configuration": {"print_settings": {"gcode_label_objects": "disabled", "complete_objects": false}}},
        "models": models,
        "supportPlate": {"bed": {"minX": 0., "maxX": 200., "minY": 0., "maxY": 200.}, "models": plate},
    }))
    .unwrap();
    let mesh = table();
    let made = job::expand(&mut job, &|_: &str| Ok(mesh.clone())).unwrap();
    (job, made)
}

#[test]
fn pruning_one_fan_contact_keeps_the_shared_stem_and_remaining_arms() {
    let mesh = table();
    let bed = super::Bed { min_x: 0., max_x: 220., min_y: 0., max_y: 220. };
    let make = |supports| {
        let input = serde_json::from_value(model("local-fan-delete", 100., supports, json!({}))).unwrap();
        Item::new(input, mesh.clone(), bed).unwrap()
    };
    let [a, b, c] = [106., 108., 110.].map(|x| support(x, "bed", "fan"));
    let before = super::plan::plate(&[make(vec![a, b.clone(), c.clone()])]).unwrap();
    assert_eq!(before[0].groups.len(), 1);
    assert_eq!(before[0].groups[0].contacts.len(), 3);
    assert!(before[0].segment_contacts.iter().any(|ids| ids.len() == 3), "gemeinsamer Stamm");
    assert!(before[0].segment_contacts.iter().all(|ids| ids.len() != 2), "keine Untergabeln");
    // Wird ein Arm gelöscht, bleiben Stamm und übrige Arme unverändert stehen (kein Neubau unter der Hand).
    let rest = [b["id"].as_str().unwrap(), c["id"].as_str().unwrap()];
    let keep = before[0].branches.iter().zip(&before[0].segment_contacts)
        .filter(|(_, ids)| ids.iter().any(|id| rest.contains(&id.as_str())))
        .map(|(branch, _)| branch.clone()).collect::<Vec<_>>();
    assert!(keep.len() < before[0].branches.len());
    let edited = super::plan::plate(&[make(vec![b.clone(), c.clone()])]).unwrap();
    assert_eq!(edited[0].branches, keep);
    assert_eq!(edited[0].routes.len(), 2);
}

#[test]
#[ignore = "requires local Prusa engine and support job settings"]
fn pruned_shared_fan_real_engine() {
    let engine = std::env::var("SIMPLIY_TEST_ENGINE").unwrap();
    let template = std::env::var("SIMPLIY_TEST_SUPPORT_JOB").unwrap();
    let mut job: project::Job = serde_json::from_slice(&std::fs::read(template).unwrap()).unwrap();
    let source = table_width(80.);
    let stl = super::meshes::Triangles {
        vertices: source.vertices.iter().flatten().copied().collect(),
        indices: source.triangles.iter().flatten().copied().collect(),
    };
    let path = std::env::temp_dir().join(format!("simpliy-pruned-fan-{}.stl", std::process::id()));
    std::fs::write(&path, stl.to_stl()).unwrap();
    let path = path.to_string_lossy().into_owned();
    let mesh = crate::engine::Engine::open(&engine).unwrap().cached_mesh(&path).unwrap();
    let bed = super::Bed { min_x: 0., max_x: 250., min_y: 0., max_y: 210. };
    let mut input: super::ModelInput = serde_json::from_value(model("pruned-fan-engine", 100.,
        [104., 106., 108., 126., 128., 130.].map(|x| support(x, "bed", "fan")).to_vec(), json!({}))).unwrap();
    input.path = path.clone();
    input.resolved.insert("layer_height".into(), json!(0.2));
    input.resolved.insert("first_layer_height".into(), job.config["configuration"]["print_settings"]["first_layer_height"].clone());
    input.resolved.insert("support_material_contact_distance".into(), json!(0.2));
    job.config["configuration"]["print_settings"]["layer_height"] = json!(0.2);
    let before = super::plan::plate(&[Item::new(input.clone(), mesh.clone(), bed).unwrap()]).unwrap();
    assert_eq!(before[0].groups.len(), 2);
    assert_eq!(before[0].groups[0].contacts.len(), 3);
    let start = std::time::Instant::now();
    input.stored["automatic"].as_array_mut().unwrap().remove(0);
    let after = super::plan::plate(&[Item::new(input.clone(), mesh.clone(), bed).unwrap()]).unwrap();
    assert_eq!(after[0].routes.len(), 5);
    assert_eq!(after[0].groups.len(), 2);
    let old_far = before[0].group_index.by_contact("p130").unwrap();
    let new_far = after[0].group_index.by_contact("p130").unwrap();
    assert_eq!(before[0].branches[before[0].groups[old_far].branches.clone()],
        after[0].branches[after[0].groups[new_far].branches.clone()]);
    assert!(!after[0].branches.is_empty() && after[0].branches.len() < before[0].branches.len());
    assert!(after[0].branches.iter().all(|branch| before[0].branches.contains(branch)));
    println!("Lokaler Astschnitt: {:.3} ms", start.elapsed().as_secs_f64() * 1000.0);
    if let Some(style) = std::env::var_os("SIMPLIY_PRUNED_FAN_EDIT_STYLE") {
        let style = style.to_str().unwrap();
        let start = std::time::Instant::now();
        input.stored["manual"].as_array_mut().unwrap().push(support(70., "bed", style));
        let added = super::plan::plate(&[Item::new(input.clone(), mesh.clone(), bed).unwrap()]).unwrap();
        assert!(added[0].branches.starts_with(&after[0].branches));
        assert_eq!(added[0].routes.len() + added[0].native.len(), 6);
        println!("Lokales Hinzufügen: {:.3} ms", start.elapsed().as_secs_f64() * 1000.0);
        let start = std::time::Instant::now();
        input.stored["manual"][0] = support(76., "bed", style);
        let moved = super::plan::plate(&[Item::new(input.clone(), mesh, bed).unwrap()]).unwrap();
        assert!(moved[0].branches.starts_with(&after[0].branches));
        assert_eq!(moved[0].routes.len() + moved[0].native.len(), 6);
        println!("Lokales Verschieben: {:.3} ms", start.elapsed().as_secs_f64() * 1000.0);
    }
    job.models.truncate(1);
    let target = &mut job.models[0];
    target.id = Some(input.id.clone());
    target.path = path.clone();
    target.inline = None;
    target.signature = None;
    target.volumes.clear();
    target.matrix = [1., 0., 0., 0., 1., 0., 0., 0., 1., 100., 100., 0.];
    job.support_plate = Some(super::Plate { bed, models: vec![input], tools: 1, marks: None });
    let result = tauri::async_runtime::block_on(crate::slicing::slice_preview(engine, job)).unwrap();
    println!("Lokal geschnittener Fächer: {}", result["supportInfo"]);
    println!("G-Code: {}", result["output"]);
    assert!(std::fs::read_to_string(result["output"].as_str().unwrap()).unwrap().contains(";TYPE:Support material"));
    assert_eq!(result["supportInfo"]["warning"].as_str().unwrap_or(""), "");
}

#[test]
fn a_third_fan_contact_turns_two_straight_supports_into_one_fan() {
    let mesh = table_width(80.);
    let bed = super::Bed { min_x: 0., max_x: 220., min_y: 0., max_y: 220. };
    let make = |supports| {
        let input = serde_json::from_value(model("local-fan-neighbour", 100., supports, json!({}))).unwrap();
        Item::new(input, mesh.clone(), bed).unwrap()
    };
    let [a, b, c] = [106., 108., 110.].map(|x| support(x, "bed", "fan"));
    let two = super::plan::plate(&[make(vec![a.clone(), b.clone()])]).unwrap();
    assert!(two[0].segment_contacts.iter().all(|ids| ids.len() == 1));
    let joined = super::plan::plate(&[make(vec![a, b, c])]).unwrap();
    assert_eq!(joined[0].groups.len(), 1);
    assert_eq!(joined[0].groups[0].contacts.len(), 3);
}

#[test]
fn adding_and_moving_a_distant_native_contact_keeps_owned_geometry() {
    let mesh = table_width(80.);
    let bed = super::Bed { min_x: 0., max_x: 220., min_y: 0., max_y: 220. };
    let make = |supports| {
        let input = serde_json::from_value(model("local-native-move", 100., supports, json!({}))).unwrap();
        Item::new(input, mesh.clone(), bed).unwrap()
    };
    let tree = support(108., "bed", "tree");
    let baseline = super::plan::plate(&[make(vec![tree.clone()])]).unwrap();
    assert!(!baseline[0].branches.is_empty());
    let added = super::plan::plate(&[make(vec![tree.clone(), support(130., "bed", "pillar")])]).unwrap();
    assert!(baseline[0].shares_geometry(&added[0]));
    let moved = super::plan::plate(&[make(vec![tree.clone(), support(126., "bed", "pillar")])]).unwrap();
    assert!(added[0].shares_geometry(&moved[0]));
    assert_eq!(moved[0].native.len(), 1);
    assert_eq!(moved[0].native[0].x, 126.);
    let conflict = super::plan::plate(&[make(vec![tree, support(108., "bed", "pillar")])]).unwrap();
    assert!(!moved[0].shares_geometry(&conflict[0]));
}

#[test]
fn removing_native_enforcer_keeps_owned_branches_by_reference() {
    let mesh = table();
    let bed = super::Bed { min_x: 0., max_x: 220., min_y: 0., max_y: 220. };
    let tree = support(108., "bed", "tree");
    let pillar = support(180., "bed", "pillar");
    let make = |supports| {
        let input = serde_json::from_value(model("local-native-delete", 100., supports, json!({}))).unwrap();
        Item::new(input, mesh.clone(), bed).unwrap()
    };
    let before = super::plan::plate(&[make(vec![tree.clone(), pillar])]).unwrap();
    assert!(!before[0].branches.is_empty());
    assert_eq!(before[0].native.len(), 1);
    let edited = super::plan::plate(&[make(vec![tree])]).unwrap();
    assert!(before[0].shares_geometry(&edited[0]));
    assert_eq!(before[0].geometry_revision, edited[0].geometry_revision);
    assert!(edited[0].native.is_empty());
    let optimized = super::plan::plate_with_strategy(&[make(vec![support(108., "bed", "tree")])], true).unwrap();
    assert!(!edited[0].shares_geometry(&optimized[0]));
    let cached = super::plan::plate(&[make(vec![support(108., "bed", "tree")])]).unwrap();
    assert!(cached[0].shares_geometry(&optimized[0]));
    let empty = super::plan::plate(&[make(vec![])]).unwrap();
    assert!(!edited[0].shares_geometry(&empty[0]));
    assert!(empty[0].branches.is_empty());
}

/// Ursache des früheren sporadischen Fehlschlags von removing_native_enforcer_keeps_owned_branches_by_reference:
/// Der Plan-Cache hält nur KEPT_PLANS Pläne; füllen andere Planungen ihn, wird die Ausgangsplanung verdrängt und neu gerechnet.
#[test]
fn evicted_plan_is_recomputed_instead_of_reused() {
    let mesh = table();
    let bed = super::Bed { min_x: 0., max_x: 220., min_y: 0., max_y: 220. };
    let make = |id: &str, mesh: &Arc<Mesh>, supports| {
        let input = serde_json::from_value(model(id, 100., supports, json!({}))).unwrap();
        Item::new(input, mesh.clone(), bed).unwrap()
    };
    let first = super::plan::plate(&[make("evict-a", &mesh, vec![support(108., "bed", "tree"), support(180., "bed", "pillar")])]).unwrap();
    for n in 0..super::plan::KEPT_PLANS {
        let other = table();
        super::plan::plate(&[make(&format!("evict-other-{n}"), &other, vec![support(108., "bed", "tree")])]).unwrap();
    }
    let edited = super::plan::plate(&[make("evict-a", &mesh, vec![support(108., "bed", "tree")])]).unwrap();
    assert!(!first[0].shares_geometry(&edited[0]), "verdrängter Plan darf nicht wiederverwendet werden");
}

#[test]
fn deleting_a_pillar_sends_only_its_changed_viewport_group() {
    let mesh = table();
    let bed = json!({"minX": 0., "maxX": 200., "minY": 0., "maxY": 200.});
    let make = |supports, known| {
        let plate = serde_json::from_value(json!({"bed": bed, "models": [
            model("pillar-delta-test", 100., supports, json!({}))
        ]})).unwrap();
        let bytes = super::view_inner(plate, &known, &Default::default(), false, &|_: &str| Ok(mesh.clone())).unwrap();
        let size = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
        let head: Value = serde_json::from_slice(&bytes[4..4 + size]).unwrap();
        (head, bytes.len())
    };
    let a = support(101., "bed", "pillar");
    let b = support(102., "bed", "pillar");
    let far = support(180., "bed", "pillar");
    let (first, first_size) = make(vec![a, b.clone(), far.clone()], Default::default());
    let groups = first["meta"]["models"][0]["pillarGroups"].as_array().unwrap();
    let known = groups.iter().map(|group| (
        group["id"].as_str().unwrap().to_owned(), group["revision"].as_u64().unwrap(),
    )).collect();
    let (edited, edited_size) = make(vec![b, far], known);
    assert_eq!(first["meta"]["transferredPillars"], 3);
    assert_eq!(edited["meta"]["transferredPillars"], 1);
    let updated = edited["meta"]["models"][0]["pillarGroups"].as_array().unwrap();
    assert_eq!(groups[1], updated[1], "entfernte Gruppe behält ihre Revision");
    assert_ne!(groups[0]["revision"], updated[0]["revision"]);
    assert!(edited_size < first_size);
}

#[test]
fn pillars_reach_prusa_as_enforcers_never_as_bodies() {
    for landing in ["bed", "model"] {
        let (job, made) = expand(vec![model("a", 100., vec![support(108., landing, "pillar")], json!({}))]);
        assert!(made.problems.is_empty());
        assert_eq!((job.models.len(), made.checks.len()), (1, 1));
        assert!(matches!(job.models[0].volumes[0].kind, project::VolumeKind::SupportEnforcer));
        let settings = &job.models[0].settings;
        assert_eq!(settings["support_material"], "enforcers_only");
        assert_eq!(settings["support_material_style"], "snug");
        assert_eq!(settings["support_material_threshold"], 89);
        assert_eq!(settings["support_material_interface_layers"], 2);
    }
}

#[test]
fn automatic_process_supports_and_process_style_are_kept() {
    let mut own = model("a", 100., vec![support(108., "bed", "pillar")], json!({"build": "process"}));
    own["resolved"]["support_material"] = json!("everywhere");
    let (job, made) = expand(vec![own]);
    let settings = &job.models[0].settings;
    assert_eq!(settings["support_material"], "everywhere");
    assert_eq!(settings["support_material_style"], "grid");
    assert!(!settings.contains_key("support_material_threshold"));
    assert_eq!(made.notes.len(), 1);
}

#[test]
fn several_models_share_a_plate_and_styles_mix() {
    let first = model("a", 100., vec![support(108., "bed", "pillar"), support(92., "bed", "tree")], json!({}));
    let second = model("b", 40., vec![support(48., "bed", "pillar")], json!({}));
    let (job, made) = expand(vec![first, second]);
    assert!(made.problems.is_empty());
    assert_eq!(job.models.len(), 3);
    assert!(job.models[2].name.starts_with("Simpliy-Stuetze a"));
    assert_eq!(job.models[2].settings["perimeters"], 1);
    assert_eq!(job.config["configuration"]["print_settings"]["gcode_label_objects"], "octoprint");
}

#[test]
fn touching_pillars_get_separate_volumes() {
    let supports = vec![support(104., "bed", "pillar"), support(108., "bed", "pillar")];
    assert_eq!(expand(vec![model("a", 100., supports, json!({}))]).0.models[0].volumes.len(), 2);
}

#[test]
fn enforcers_follow_a_mirrored_model() {
    let mut own = model("a", 100., vec![support(108., "bed", "pillar")], json!({}));
    own["rows"][0][0] = json!(-1.);
    let (job, _) = expand(vec![own]);
    let volume = &job.models[0].volumes[0];
    assert!(volume.vertices.iter().all(|v| v[0] < -5.0 && v[0] > -11.0));
    let signed: f32 = volume
        .triangles
        .iter()
        .map(|t| {
            let [a, b, c] = t.map(|i| volume.vertices[i as usize]);
            a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])
        })
        .sum();
    assert!(signed > 0.0);
}

#[test]
fn stale_supports_are_refused() {
    let mut own = model("a", 100., vec![support(108., "bed", "pillar")], json!({}));
    own["signature"] = json!("anders");
    assert!(expand(vec![own]).1.problems[0].contains("veraltet"));
}

#[test]
fn an_enforcer_covers_the_whole_sloped_footprint() {
    let (mut v, i) = box_mesh(&[[24., 20., 4., 0., 0., 0.]]);
    for p in v.chunks_exact_mut(3) {
        p[2] += 0.7 * p[0] + 30.0;
    }
    let world = generate::World::new(v, i);
    let settings = Settings::default();
    let made = generate::at_xy(&world, 0., 0., &settings, "m").unwrap();
    let (low, high) = generate::ceilings(&world, &[made], &settings)[0];
    assert!((low - 26.6).abs() < 1e-4 && (high - 29.4).abs() < 1e-4, "{low} {high}");
}

#[test]
fn removing_respects_the_clicked_height() {
    let mut high = support(108., "bed", "pillar");
    for (key, value) in [("id", json!("oben")), ("bottomZ", json!(20.)), ("topZ", json!(29.8)), ("surfaceZ", json!(30.))] {
        high[key] = value;
    }
    let own = model("a", 100., vec![support(108., "bed", "pillar"), high], json!({}));
    let bed = serde_json::from_value(json!({"minX": 0., "maxX": 200., "minY": 0., "maxY": 200.})).unwrap();
    let items = [Item::new(serde_json::from_value(own).unwrap(), table(), bed).unwrap()];
    let point = edit::Pick { kind: "surface".into(), xyz: [108., 100., 29.] };
    let left = edit::apply(&items, 0, edit::Op::Remove { point, area: false }).unwrap().data.unwrap().automatic;
    assert_eq!((left.len(), left[0].id.as_str()), (1, "p108"));
}

#[test]
fn automatic_with_own_branches_uses_protection_and_restores_safe_settings() {
    let mut own = model("a", 100., vec![support(108., "bed", "tree")], json!({}));
    own["resolved"]["support_material"] = json!("everywhere");
    let (mut job, made) = expand(vec![own]);
    assert!(made.problems.is_empty(), "{:?}", made.problems);
    assert!(made.has_automatic_trial());
    assert_eq!(job.models[0].settings["support_material"], "everywhere");
    assert!(job.models[0].volumes.iter().any(|v| matches!(v.kind, project::VolumeKind::SupportBlocker)));
    made.use_safe_fallback(&mut job);
    assert_eq!(job.models[0].settings["support_material"], "enforcers_only");
    assert!(!job.models[0].volumes.iter().any(|v| matches!(v.kind, project::VolumeKind::SupportBlocker)));
}

#[test]
fn weak_native_retry_only_modifies_the_temporary_job_copy() {
    let mut pillar=support(108., "model", "pillar");pillar["bottomZ"]=json!(2.0);
    let own=model("a",100.,vec![pillar],json!({}));
    let mut job: project::Job=serde_json::from_value(json!({
        "config":{},"models":[],"supportPlate":{"bed":{"minX":0.,"maxX":200.,"minY":0.,"maxY":200.},"models":[own]}
    })).unwrap();
    let original=job.clone();
    assert_eq!(job::retry_weak_as_native(&mut job,&[[108.,100.,10.]]),1);
    assert_eq!(job.support_plate.as_ref().unwrap().models[0].stored["automatic"][0]["__internal_retry_native"],true);
    assert!(original.support_plate.as_ref().unwrap().models[0].stored["automatic"][0].get("__internal_retry_native").is_none());
}

#[test]
fn locked_supports_survive_tools_regeneration_and_slicing_fallbacks() {
    let own = model("a", 100., vec![support(108., "bed", "tree")], json!({}));
    let bed: super::context::Bed = serde_json::from_value(json!({"minX": 0., "maxX": 200., "minY": 0., "maxY": 200.})).unwrap();
    let items = [Item::new(serde_json::from_value(own).unwrap(), table(), bed).unwrap()];
    let point = || edit::Pick { kind: "surface".into(), xyz: [108., 100., 9.] };
    // Sperren: wird manuell (Neu-Erzeugen behält sie) und trägt das Kennzeichen.
    let data = edit::apply(&items, 0, edit::Op::Lock { point: point(), stamp: "s".into() }).unwrap().data.unwrap();
    assert!(data.automatic.is_empty());
    assert_eq!(data.manual.len(), 1);
    assert!(super::types::is_locked(&data.manual[0]));
    // Werkzeuge lassen gesperrte Stützen stehen.
    let mut stored = serde_json::to_value(&data).unwrap();
    let mut locked_model = model("a", 100., vec![], json!({}));
    locked_model["stored"] = stored.take();
    let items = [Item::new(serde_json::from_value(locked_model.clone()).unwrap(), table(), bed).unwrap()];
    let removed = edit::apply(&items, 0, edit::Op::Remove { point: point(), area: false }).unwrap();
    assert!(removed.error && removed.data.is_none());
    let edited = edit::apply(&items, 0, edit::Op::Edit { point: point(), area: false, stamp: "t".into() }).unwrap();
    assert!(edited.error && edited.data.is_none());
    // Neu erzeugen behält sie.
    let regenerated = edit::automatic(&items[0], "u").0;
    assert!(regenerated.manual.iter().any(super::types::is_locked));
    // Rückfälle beim Slicen ersetzen sie nicht.
    let mut job: project::Job = serde_json::from_value(json!({
        "config": {}, "models": [], "supportPlate": {"bed": {"minX": 0., "maxX": 200., "minY": 0., "maxY": 200.}, "models": [locked_model]}
    })).unwrap();
    assert_eq!(job::replace_floating(&mut job, &[[108., 100., 5.]]), 0);
    assert_eq!(job::locked_places(&job).len(), 1);
    assert_eq!(job::add_trims(&mut job, &[[107., 99., 5., 109., 101., 9.]]), 0);
    // Entsperren.
    let unlocked = edit::apply(&items, 0, edit::Op::Lock { point: point(), stamp: "v".into() }).unwrap().data.unwrap();
    assert!(!super::types::is_locked(&unlocked.manual[0]));
}

#[test]
fn deleted_automatic_supports_stay_deleted_after_recalculation() {
    let own = model("a", 100., vec![support(108., "bed", "pillar")], json!({}));
    let bed = serde_json::from_value(json!({"minX": 0., "maxX": 200., "minY": 0., "maxY": 200.})).unwrap();
    let items = [Item::new(serde_json::from_value(own).unwrap(), table(), bed).unwrap()];
    let point = edit::Pick { kind: "surface".into(), xyz: [108., 100., 9.] };
    let data = edit::apply(&items, 0, edit::Op::Remove { point, area: false }).unwrap().data.unwrap();
    assert_eq!((data.automatic.len(), data.erased.len()), (0, 1));
    // Gespeichert und wieder gelesen
    let stored = serde_json::to_value(&data).unwrap();
    assert_eq!(super::types::Data::read(&stored).erased.len(), 1);
}

/// Eigene Stützformen mit Prozesszonen (variable Schichthöhe) gegen die echte Engine.
/// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test own_supports_with_zones_real_engine -- --ignored --nocapture
#[test]
#[ignore]
fn own_supports_with_zones_real_engine() {
    use crate::engine::{neutral_printer, Engine};
    let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
    let mesh = table();
    let inline = json!({
        "vertices": mesh.vertices.iter().map(|v| json!([v[0], v[1], v[2]])).collect::<Vec<_>>(),
        "triangles": mesh.triangles.iter().map(|t| json!([t[0], t[1], t[2]])).collect::<Vec<_>>(),
    });
    let mut report = Vec::new();
    for (near, (from, to)) in [(false, (3.0f64, 7.0f64)), (true, (8.0, 12.0))] {
    for style in ["pillar", "mini", "tree", "fan", "gusset"] {
        let mut gaps = Vec::new();
        for zone in [false, true] {
            let preset = json!({"printer": neutral_printer(1), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
            let mut config = engine.base_config(&preset).unwrap();
            config["configuration"]["printer_settings"]["binary_gcode"] = json!(false);
            for (key, value) in [("layer_height", json!(0.2)), ("support_material", json!("none"))] {
                config["configuration"]["print_settings"][key] = value;
            }
            let ranges = if zone { json!([{"from": from, "to": to, "height": 0.1, "settings": {"perimeters": 3}}]) } else { json!([]) };
            let mut own = model("a", 100., vec![support(108., "bed", style)], json!({}));
            own["resolved"]["layer_height"] = json!(0.2);
            if zone {
                own["rangeHeights"] = json!([0.1]);
                own["rangeSpans"] = json!([[from, to, 0.1]]);
            }
            let mut job: project::Job = serde_json::from_value(json!({
                "config": config,
                "models": [{"id": "a", "path": "x", "inline": inline, "name": "a", "matrix": [1., 0., 0., 0., 1., 0., 0., 0., 1., 100., 100., 0.], "signature": null, "ranges": ranges}],
                "supportPlate": {"bed": {"minX": 0., "maxX": 200., "minY": 0., "maxY": 200.}, "models": [own]},
            }))
            .unwrap();
            let shared = mesh.clone();
            let made = job::expand(&mut job, &|_: &str| Ok(shared.clone())).unwrap_or_else(|e| panic!("{style}: {e}"));
            assert!(made.problems.is_empty(), "{style}: {:?}", made.problems);
            made.use_safe_fallback(&mut job);
            let dir = std::env::temp_dir().join(crate::uid("own-support-test"));
            std::fs::create_dir_all(&dir).unwrap();
            let output = dir.join("own-support.gcode");
            engine.slice(&job, &output).unwrap_or_else(|e| panic!("{style} (Zone {zone}): {e}"));
            let text = std::fs::read_to_string(&output).unwrap();
            let _ = std::fs::remove_dir_all(&dir);
            // Extrusionen im Stützfuß (x 105,5..110,5, y 97,5..102,5) je Schicht
            let (mut z, mut x, mut y, mut last_e) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
            let relative = text.lines().any(|l| l.trim() == "M83");
            let mut layers = std::collections::BTreeSet::new();
            let mut fine = false;
            for line in text.lines() {
                if let Some(v) = line.strip_prefix(";Z:") { z = v.trim().parse().unwrap_or(z); }
                if let Some(v) = line.strip_prefix(";HEIGHT:") { if (v.trim().parse::<f64>().unwrap_or(0.2) - 0.1).abs() < 0.006 { fine = true; } }
                if !line.starts_with("G1") { continue; }
                let mut e = None;
                for w in line.split_whitespace() {
                    if let Some(v) = w.strip_prefix('X') { x = v.parse().unwrap_or(x); }
                    if let Some(v) = w.strip_prefix('Y') { y = v.parse().unwrap_or(y); }
                    if let Some(v) = w.strip_prefix('E') { e = v.parse::<f64>().ok(); }
                }
                let Some(e) = e else { continue };
                let extruded = if relative { e > 0.0 } else { let d = e - last_e; last_e = e; d > 0.0 };
                if extruded && (105.5..110.5).contains(&x) && (97.5..102.5).contains(&y) && z <= 9.9 {
                    layers.insert((z * 1000.0).round() as i64);
                }
            }
            let list: Vec<f64> = layers.iter().map(|l| *l as f64 / 1000.0).collect();
            let covered_to = list.last().copied().unwrap_or(0.0);
            let max_gap = list.windows(2).map(|w| w[1] - w[0]).fold(0.0f64, f64::max);
            assert!(!list.is_empty(), "{style} (Zone {zone}): keine Stützbahnen am Fuß gefunden");
            if zone { assert!(fine, "{style}: keine feinen Zonenschichten"); }
            let _ = near;
            gaps.push((zone, list.len(), covered_to, max_gap));
        }
        report.push(format!("{style} (Zone {from}-{to} mm, {}): ohne Zone {:?}, mit Zone {:?}", if near { "nahe am Kontakt" } else { "fern vom Kontakt" }, gaps[0], gaps[1]));
        // Die Zone darf Stützen weder unterbrechen noch verkürzen
        assert!(gaps[1].3 <= gaps[0].3 + 0.31, "{style}: Lücke mit Zone {:.3} mm gegen {:.3} mm ohne Zone", gaps[1].3, gaps[0].3);
        // Weit weg vom Kontakt muss der Kontaktabstand unverändert bleiben (lokale Schichthöhe statt pauschaler Reserve)
        let tolerance = if near { 0.31 } else { 0.05 };
        assert!(gaps[1].2 >= gaps[0].2 - tolerance, "{style} ({from}-{to}): Stütze endet mit Zone bei {:.3} statt {:.3}", gaps[1].2, gaps[0].2);
    }
    }
    println!("EIGENE STÜTZEN (Schichten, höchste Schicht, größte Lücke):\n{}", report.join("\n"));
}

/// Misst den echten senkrechten Abstand zwischen der Oberkante eigener Stützen und der Modellunterseite im G-Code.
/// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test own_support_clearance_real_engine -- --ignored --nocapture
#[test]
#[ignore]
fn own_support_clearance_real_engine() {
    use crate::engine::{neutral_printer, Engine};
    let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
    let mesh = table();
    let inline = json!({
        "vertices": mesh.vertices.iter().map(|v| json!([v[0], v[1], v[2]])).collect::<Vec<_>>(),
        "triangles": mesh.triangles.iter().map(|t| json!([t[0], t[1], t[2]])).collect::<Vec<_>>(),
    });
    let mut lines = Vec::new();
    for layer in [0.2f64, 0.15] {
        for style in ["pillar", "mini", "tree"] {
            for gap in [0.1f64, 0.2, 0.3, 0.4] {
                let preset = json!({"printer": neutral_printer(1), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
                let mut config = engine.base_config(&preset).unwrap();
                config["configuration"]["printer_settings"]["binary_gcode"] = json!(false);
                for (key, value) in [("layer_height", json!(layer)), ("support_material", json!("none"))] {
                    config["configuration"]["print_settings"][key] = value;
                }
                let mut own = model("a", 100., vec![support(108., "bed", style)], json!({"contactGap": gap}));
                own["resolved"]["layer_height"] = json!(layer);
                own["resolved"]["support_material_contact_distance"] = json!(gap);
                own["resolved"]["first_layer_height"] = json!(0.2); // wie in echten Aufträgen: das Raster beginnt mit der ersten Schicht
                let mut job: project::Job = serde_json::from_value(json!({
                    "config": config,
                    "models": [{"id": "a", "path": "x", "inline": inline, "name": "a", "matrix": [1., 0., 0., 0., 1., 0., 0., 0., 1., 100., 100., 0.], "signature": null}],
                    "supportPlate": {"bed": {"minX": 0., "maxX": 200., "minY": 0., "maxY": 200.}, "models": [own]},
                }))
                .unwrap();
                let shared = mesh.clone();
                let made = job::expand(&mut job, &|_: &str| Ok(shared.clone())).unwrap();
                assert!(made.problems.is_empty(), "{:?}", made.problems);
                made.use_safe_fallback(&mut job);
                let dir = std::env::temp_dir().join(crate::uid("clearance-test"));
                std::fs::create_dir_all(&dir).unwrap();
                let output = dir.join("clearance.gcode");
                engine.slice(&job, &output).unwrap();
                let preview = crate::gcode::load(&output.to_string_lossy(), |_| {}).unwrap();
                let _ = std::fs::remove_dir_all(&dir);
                let checked = super::inspect::inspect(&preview, &made.checks);
                lines.push(format!("  Prüfung {layer:.2} {style:6} {gap:.2}: fehlend {}, gebrochen {}, schwach {}, schwebend {}, verschmolzen {}, zu nah {}, ungeprüft {}", checked.missing.len(), checked.broken.len(), checked.weak.len(), checked.floating.len(), checked.fused.len(), checked.too_close.len(), checked.unverified));
                let inside = |i: usize| {
                    let (x, y) = (f64::from(preview.to[i * 3]), f64::from(preview.to[i * 3 + 1]));
                    (105.5..110.5).contains(&x) && (97.5..102.5).contains(&y)
                };
                let (mut top_support, mut model_bottom) = (f64::NEG_INFINITY, f64::INFINITY);
                for i in 0..preview.count() {
                    if !inside(i) { continue; }
                    let z = f64::from(preview.to[i * 3 + 2]);
                    let role = &preview.roles[preview.role[i] as usize];
                    if role.starts_with("Support material") && preview.support_origin[i] == 1 { if z < 10.6 { top_support = top_support.max(z); } }
                    else if !role.starts_with("Support") && !role.contains("Skirt") { model_bottom = model_bottom.min(z - f64::from(preview.height[i])); }
                }
                lines.push(format!("Schicht {layer:.2} {style:6} Abstand {gap:.2}: oberste Stützbahn z {top_support:.3}, Unterkante der Modellbahnen (Bahnhöhe) {model_bottom:.3}, Luft {:.3} (Soll {gap:.2}; Brücken melden 0,4 mm Höhe, daher nur Richtwert)", model_bottom - top_support));
            }
        }
    }
    println!("{}", lines.join("\n"));
}

/// Erzeugt die Eingabedateien für die Engine-Tests, die sonst „übersprungen“ würden (Konfiguration, Würfel, Tisch, Stützen-Auftrag, Prusa-G-Code).
/// Alles stammt aus der echten Engine (neutrales Profil) und aus eigenen Netzen; nichts aus Benutzerprofilen.
/// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> SIMPLIY_FIXTURE_OUT=<Ordner> cargo test write_test_inputs -- --ignored
#[test]
#[ignore = "Testdaten-Generator (SIMPLIY_TEST_ENGINE, SIMPLIY_FIXTURE_OUT)"]
fn write_test_inputs() {
    let engine = crate::engine::Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").unwrap()).unwrap();
    let out = std::path::PathBuf::from(std::env::var("SIMPLIY_FIXTURE_OUT").unwrap());
    std::fs::create_dir_all(&out).unwrap();
    let preset = json!({"printer": crate::engine::neutral_printer(1), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
    let mut config = engine.base_config(&preset).unwrap();
    config["configuration"]["printer_settings"]["binary_gcode"] = json!(false);
    let stl = |mesh: &Mesh, name: &str| -> String {
        let triangles = super::meshes::Triangles {
            vertices: mesh.vertices.iter().flatten().copied().collect(),
            indices: mesh.triangles.iter().flatten().copied().collect(),
        };
        let path = out.join(name);
        std::fs::write(&path, triangles.to_stl()).unwrap();
        path.to_string_lossy().into_owned()
    };
    let cube = {
        let (v, i) = box_mesh(&[[20., 20., 20., 0., 0., 10.]]);
        Mesh { vertices: v.chunks_exact(3).map(|p| [p[0] as f32, p[1] as f32, p[2] as f32]).collect(), triangles: i.chunks_exact(3).map(|t| [t[0], t[1], t[2]]).collect() }
    };
    let cube_path = stl(&cube, "cube.stl");
    let table_path = stl(&table_width(80.), "table.stl");
    std::fs::write(out.join("config.json"), serde_json::to_vec(&config).unwrap()).unwrap();
    // Stützen-Auftrag: Tisch (Pfeiler mit Platte) mit vier Fächer-Stützen, wie im Test pruned_shared_fan_real_engine
    let mut plate_model = model("table", 100., vec![support(104., "bed", "fan"), support(108., "bed", "fan"), support(126., "bed", "fan"), support(130., "bed", "fan")], json!({}));
    plate_model["path"] = json!(table_path);
    plate_model["resolved"]["layer_height"] = json!(0.2);
    // Die Engine-Konfiguration trägt dieselben Stützenwerte wie der Plan (resolved), sonst weicht die Prüfung der Kontaktflächen ab
    let mut support_config = config.clone();
    {
        let print = &mut support_config["configuration"]["print_settings"];
        print["layer_height"] = json!(0.2);
        print["support_material"] = json!("enforcers_only");
        print["support_material_style"] = json!("grid");
        print["support_material_contact_distance"] = json!(0.2);
        print["support_material_interface_layers"] = json!(2); // Prusa-Standard; ohne Schnittstellenschichten gibt es keine dichte Kontaktfläche
        plate_model["resolved"]["support_material_interface_layers"] = json!(2);
        plate_model["resolved"]["first_layer_height"] = print["first_layer_height"].clone();
        // wie in der App: alle Stützen- und Schichtwerte des Prozesses stehen in resolved
        let copy: Vec<(String, Value)> = print.as_object().unwrap().iter().filter(|(k, _)| k.starts_with("support_material") || k.starts_with("raft") || k.ends_with("_height") || k.starts_with("perimeter") || k.ends_with("_extrusion_width")).map(|(k, v)| (k.clone(), v.clone())).collect();
        for (k, v) in copy { if k != "support_material" { plate_model["resolved"][k.as_str()] = v; } }
        plate_model["resolved"]["support_material_contact_distance"] = json!(0.2);
    }
    let job = json!({
        "config": support_config,
        "models": [{"id": "table", "path": table_path, "name": "table", "matrix": [1., 0., 0., 0., 1., 0., 0., 0., 1., 100., 100., 0.], "signature": null}],
        "supportPlate": {"bed": {"minX": 0., "maxX": 250., "minY": 0., "maxY": 210.}, "models": [plate_model]},
    });
    std::fs::write(out.join("support-job.json"), serde_json::to_vec(&job).unwrap()).unwrap();
    // Gemischt: automatische Prusa-Stützen (support_material = everywhere) und eigene Stützen zusammen
    let mut mixed = job.clone();
    mixed["supportPlate"]["models"][0]["resolved"]["support_material"] = json!("everywhere");
    mixed["supportPlate"]["models"][0]["stored"]["manual"] = json!([support(70., "bed", "fan")]);
    std::fs::write(out.join("support-job-gemischt.json"), serde_json::to_vec(&mixed).unwrap()).unwrap();
    // Prusa-G-Code mit Konfigurationsblock für den Importtest
    let sliced: project::Job = serde_json::from_value(json!({"config": config, "applied": [], "models": [{"path": cube_path, "name": "cube", "matrix": [1., 0., 0., 0., 1., 0., 0., 0., 1., 115., 95., 0.]}]})).unwrap();
    let _ = std::fs::remove_file(out.join("import.gcode")); // die Engine überschreibt keine vorhandene Datei
    engine.slice(&sliced, &out.join("import.gcode")).expect("Slicing des Import-G-Codes");
    // Konfigurations-.ini für den Importtest: der Konfigurationsblock am Ende des Prusa-G-Codes ("; key = value")
    let text = std::fs::read_to_string(out.join("import.gcode")).unwrap();
    let block = text.split("; prusaslicer_config = begin").nth(1).and_then(|t| t.split("; prusaslicer_config = end").next()).expect("Konfigurationsblock im G-Code");
    let ini: String = block.lines().filter_map(|l| l.strip_prefix("; ")).map(|l| format!("{l}\n")).collect();
    std::fs::write(out.join("import.ini"), ini).unwrap();
    println!("Testdaten in {}", out.display());
}

/// Zwei Bauteile mit eigenen Fächer-Stützen (eines zusätzlich mit nativem Pfeiler), je Bauteil eine Prozesszone mit eigenem
/// Kontakttempo: A 12 mm/s über die ganze Höhe, B 33 mm/s nur in Z 9,5..9,7. Prozess: Kontakttempo 20 mm/s.
/// Schreibt für 0..3 Kontaktlagen je einen G-Code ohne und mit Zonen nach SIMPLIY_CONTACT_OUT.
#[test]
#[ignore = "requires the local Prusa engine and support job settings"]
fn contact_speed_real_engine() {
    let engine = std::env::var("SIMPLIY_TEST_ENGINE").unwrap();
    let out = std::path::PathBuf::from(std::env::var("SIMPLIY_CONTACT_OUT").unwrap());
    std::fs::create_dir_all(&out).unwrap();
    let template: Value = serde_json::from_slice(&std::fs::read(std::env::var("SIMPLIY_TEST_SUPPORT_JOB").unwrap()).unwrap()).unwrap();
    for layers in 0..4u32 {
        let mut extruded = Vec::new();
        let mut job = template.clone();
        let plate = &mut job["supportPlate"]["models"];
        let mut a = plate[0].clone();
        a["resolved"]["support_material_interface_layers"] = json!(layers);
        a["resolved"]["support_material_interface_speed"] = json!(20.0);
        a["resolved"]["support_material_speed"] = json!(45.0);
        let mut b = a.clone();
        b["id"] = json!("table2");
        b["signature"] = json!("table2");
        b["offset"] = json!([100., 150., 0.]);
        b["stored"]["signature"] = json!("table2");
        b["stored"]["automatic"] = json!([support(104., "bed", "fan"), support(130., "bed", "fan")]);
        for (i, s) in b["stored"]["automatic"].as_array_mut().unwrap().iter_mut().enumerate() {
            s["y"] = json!(150.0);
            s["id"] = json!(format!("b{i}"));
        }
        a["stored"]["manual"] = json!([support(70., "bed", "pillar")]);
        job["supportPlate"]["models"] = json!([a, b]);
        let mut second = job["models"][0].clone();
        second["id"] = json!("table2");
        second["name"] = json!("table2");
        second["matrix"][10] = json!(150.0);
        job["models"] = json!([job["models"][0].clone(), second]);
        let print = &mut job["config"]["configuration"]["print_settings"];
        print["support_material_interface_layers"] = json!(layers);
        print["support_material_interface_speed"] = json!({"value": 20.0, "is_percent": false});
        print["support_material_speed"] = json!(45.0);
        print["gcode_label_objects"] = json!("octoprint");
        job["disableWeakRetry"] = json!(true);
        for zoned in [false, true] {
            let mut run = job.clone();
            if zoned {
                let zone = |index: u32, from: f64, to: f64, speed: f64| json!({"index": index, "name": format!("m{index}"), "zones": [{"from": from, "to": to, "name": "z", "values": {"supportInterfaceSpeed": speed}}]});
                run["zonePost"] = json!({"flavor": "marlin2", "limits": {}, "base": {"supportInterfaceSpeed": 20.0, "supportSpeed": 45.0}, "objects": [zone(0, 0.0, 20.0, 12.0), zone(1, 9.5, 9.7, 33.0)]});
            }
            let run: project::Job = serde_json::from_value(run).unwrap();
            let result = tauri::async_runtime::block_on(crate::slicing::slice_preview(engine.clone(), run)).unwrap_or_else(|e| panic!("{layers} Lagen, Zonen {zoned}: {e}"));
            let name = format!("lagen{layers}-{}.gcode", if zoned { "zonen" } else { "ohne" });
            std::fs::copy(result["output"].as_str().unwrap(), out.join(&name)).unwrap();
            println!("{name}: {} | {} | {}", result["supportInfo"]["text"], result["supportInfo"]["warning"], result["notes"]);
            assert_eq!(result["supportInfo"]["warning"].as_str().unwrap_or(""), "", "{name}");
            assert!(!result["notes"].to_string().contains("nur teilweise"), "{name}: {}", result["notes"]);
            // Vorschau (wie in der App gelesen): Kontaktlagen sind genau die obersten gewünschten Schichten, mit dem richtigen Tempo.
            let preview = crate::gcode::load(result["output"].as_str().unwrap(), |_| {}).unwrap();
            let mut contact = std::collections::BTreeSet::new();
            let mut total = 0.0f64;
            for i in 0..preview.count() {
                let role = preview.roles[preview.role[i] as usize].as_str();
                let z = (f64::from(preview.to[i * 3 + 2]) * 10.0).round() as i64;
                let segment = (0..3).map(|a| f64::from(preview.to[i * 3 + a] - preview.from[i * 3 + a]).powi(2)).sum::<f64>().sqrt();
                total += segment;
                if preview.support_origin[i] != 1 { continue; }
                assert!(role.starts_with("Support material") || role == "Custom", "{name}: eigene Stützbahn heißt {role}");
                if role == "Support material interface" {
                    let second = f64::from(preview.from[i * 3 + 1]) > 125.0;
                    contact.insert((second, z, f64::from(preview.speed[i]).round() as i64));
                }
            }
            let expected: std::collections::BTreeSet<(bool, i64, i64)> = (0..i64::from(layers)).flat_map(|k| {
                let z = 98 - 2 * k;
                [(false, z, if zoned { 12 } else { 20 }), (true, z, if zoned && z == 96 { 33 } else { 20 })]
            }).collect();
            assert_eq!(contact, expected, "{name}: (zweites Bauteil, Z in 0,1 mm, mm/s)");
            extruded.push(total);
        }
    }
}

#[test]
fn floating_paths_move_the_support_above_to_the_safer_form() {
    let mut gusset = support(106., "bed", "gusset");
    gusset["mixed"] = json!(true);
    let (mut job, _) = {
        let plate = vec![model("fallback", 100., vec![gusset, support(130., "bed", "tree")], json!({"repairFloating": true}))];
        let job: project::Job = serde_json::from_value(json!({
            "config": {"configuration": {}}, "models": [],
            "supportPlate": {"bed": {"minX": 0., "maxX": 200., "minY": 0., "maxY": 200.}, "models": plate},
        })).unwrap();
        (job, ())
    };
    let styles = |job: &project::Job| -> Vec<String> {
        job.support_plate.as_ref().unwrap().models[0].stored["automatic"].as_array().unwrap().iter().map(|p| p["style"].as_str().unwrap().to_owned()).collect()
    };
    assert_eq!(job::replace_floating(&mut job, &[[160., 100., 5.]]), 0, "weit weg bleibt alles");
    assert_eq!(job::replace_floating(&mut job, &[[107., 100., 25.]]), 0, "über dem Kontakt trägt diese Stütze nichts");
    assert_eq!(job::replace_floating(&mut job, &[[107., 100., 5.]]), 1);
    assert_eq!(styles(&job), ["tree", "tree"]);
    assert_eq!(job::replace_floating(&mut job, &[[107., 100., 5.]]), 1);
    assert_eq!(styles(&job), ["pillar", "tree"]);
    assert_eq!(job::replace_floating(&mut job, &[[107., 100., 5.]]), 0, "die Säule ist die letzte Stufe");
}

/// Rückfall mit der echten Engine: Eine vorgetäuschte schwebende Stelle unter einem Fächer ersetzt dessen Stützen durch Bäume;
/// der neue G-Code schwebt nicht und wird übernommen.
#[test]
#[ignore = "requires local Prusa engine and support job settings"]
fn floating_fallback_real_engine() {
    let engine = std::env::var("SIMPLIY_TEST_ENGINE").unwrap();
    let mut job: project::Job = serde_json::from_slice(&std::fs::read(std::env::var("SIMPLIY_TEST_SUPPORT_JOB").unwrap()).unwrap()).unwrap();
    job.support_plate.as_mut().unwrap().models[0].stored["settings"]["repairFloating"] = json!(true);
    // Auch bei binärer Ausgabe wird der Textstand geprüft und genau dieser umgewandelt.
    job.config["configuration"]["printer_settings"]["binary_gcode"] = json!(true);
    *crate::slicing::TEST_FLOATING.lock().unwrap() = Some([105., 100., 5.]);
    let result = tauri::async_runtime::block_on(crate::slicing::slice_preview(engine, job)).expect("Stützenauftrag");
    let output = result["output"].as_str().unwrap().to_owned();
    assert!(std::fs::read(&output).unwrap().starts_with(b"GCDE"), "binäre Ausgabe");
    let text = result["preview"].as_str().unwrap().to_owned();
    assert!(crate::gcode::load(&text, |_| {}).is_ok());
    for f in [&output, &text] { let _ = std::fs::remove_file(f); }
    assert_eq!(result["supportInfo"]["fallback"][0]["accepted"], json!(true), "{}", result["supportInfo"]);
    println!("Rückfallprotokoll: {}", result["supportInfo"]["fallback"]);
    println!("Stützenbericht: {}", result["supportInfo"]);
    assert!(result["supportInfo"]["text"].as_str().unwrap().contains("wegen schwebender Bahnen ersetzt"), "{}", result["supportInfo"]);
}

/// Diagnose: einen aus der Oberfläche mitgeschriebenen Auftrag nachstellen (e2e `--auftrag`).
/// SIMPLIY_REPLAY_JOB=<Datei>; SIMPLIY_REPLAY_GCODE=<Ziel> schreibt den geprüften Text-G-Code;
/// SIMPLIY_REPLAY_AT="x,y,z;x,y,z" nennt die geplante Geometrie an diesen Stellen.
/// Frisch eingerichteter MK3S, Teil auf 50 % und 37°: eine schwebende und eine in die Wand laufende eigene Bahn.
#[test]
#[ignore]
fn wall_corner_is_repaired_real_engine() {
    let call: Value = serde_json::from_slice(&std::fs::read(std::env::var("SIMPLIY_TEST_WALL_JOB").expect("SIMPLIY_TEST_WALL_JOB")).unwrap()).unwrap();
    let job: project::Job = serde_json::from_value(call["job"].clone()).unwrap();
    let result = tauri::async_runtime::block_on(crate::slicing::slice_preview(std::env::var("SIMPLIY_TEST_ENGINE").expect("SIMPLIY_TEST_ENGINE"), job)).expect("Auftrag");
    let info = &result["supportInfo"];
    assert_eq!(info["blocking"], serde_json::json!([]), "{}", info["warning"]);
    assert_eq!((info["floating"].as_u64(), info["fused"].as_u64()), (Some(0), Some(0)));
    // Seit Pfeiler auf dem Teil senkrecht bleiben (2026-12-26), entsteht die schwebende Bahn hier gar nicht erst: keine Runde nötig.
    assert!(info["fallback"].as_array().is_none_or(|rounds| rounds.len() <= 2), "{}", info["fallback"]);
    for key in ["output", "preview"] { if let Some(path) = result[key].as_str() { let _ = std::fs::remove_file(path); } }
}

#[test]
#[ignore = "Diagnosewerkzeug (SIMPLIY_REPLAY_JOB)"]
fn replay_captured_job() {
    // SIMPLIY_REPLAY_EXPECT_FREE=1: der Auftrag muss ohne schwebende und verschmolzene Bahnen freigegeben werden.
    let call: Value = serde_json::from_slice(&std::fs::read(std::env::var("SIMPLIY_REPLAY_JOB").unwrap()).unwrap()).unwrap();
    let engine = call["enginePath"].as_str().unwrap().to_owned();
    let job: project::Job = serde_json::from_value(call["job"].clone()).unwrap();
    if let Ok(spots) = std::env::var("SIMPLIY_REPLAY_AT") {
        let open = crate::engine::Engine::open(&engine).unwrap();
        let plate = job.support_plate.clone().unwrap();
        let items: Vec<Item> = plate.models.into_iter().map(|input| { let mesh = open.cached_mesh(&input.path).unwrap(); Item::new(input, mesh, plate.bed).unwrap() }).collect();
        let plans = super::plan::plate(&items).unwrap();
        for spot in spots.split(';') {
            let p: Vec<f64> = spot.split(',').map(|v| v.parse().unwrap()).collect();
            println!("== Stelle {p:?}");
            for plan in plans.iter() {
                for (name, blocks) in [("pads", &plan.pads), ("strips", &plan.strips), ("lines", &plan.lines), ("solids", &plan.solids), ("feet", &plan.group_feet)] {
                    for b in blocks.iter().filter(|b| p[0] > b[0] - 1.0 && p[0] < b[3] + 1.0 && p[1] > b[1] - 1.0 && p[1] < b[4] + 1.0 && b[5] > p[2] - 0.9 && b[2] < p[2] + 0.3) {
                        println!("{name} {:?}", b.map(|v| (v * 100.0).round() / 100.0));
                    }
                }
                for (i, route) in plan.routes.iter().enumerate().filter(|(_, r)| (r.support.x - p[0]).hypot(r.support.y - p[1]) < 4.0 && (r.support.surface_z - p[2]).abs() < 8.0) {
                    println!("route {i} {:?} Kontakt ({:.2}, {:.2}, {:.2}) Spitze {:.2} Baum {}", route.support.style(), route.support.x, route.support.y, route.support.surface_z, route.tip, route.as_tree);
                }
                for branch in plan.branches.iter() {
                    for w in branch.windows(2).filter(|w| w[0][2].min(w[1][2]) < p[2] + 0.3 && w[0][2].max(w[1][2]) > p[2] - 0.9 && (w[0][0] - p[0]).hypot(w[0][1] - p[1]) < 4.0) {
                        println!("ast {:?}", w.iter().map(|q| q.map(|v| (v * 100.0).round() / 100.0)).collect::<Vec<_>>());
                    }
                }
                println!("native Pfeiler: {:?}", plan.native.iter().filter(|s| (s.x - p[0]).hypot(s.y - p[1]) < 8.0).map(|s| (s.x, s.y, s.bottom_z, s.top_z, s.surface_z, s.landing.clone())).collect::<Vec<_>>());
            }
        }
    }
    let result = tauri::async_runtime::block_on(crate::slicing::slice_preview(engine, job)).expect("Auftrag");
    println!("Bericht: {}", result["supportInfo"]);
    if std::env::var_os("SIMPLIY_REPLAY_EXPECT_FREE").is_some() { assert_eq!(result["supportInfo"]["blocking"], serde_json::json!([]), "{}", result["supportInfo"]["warning"]); }
    let text = result["preview"].as_str().unwrap();
    if let Ok(target) = std::env::var("SIMPLIY_REPLAY_GCODE") { std::fs::copy(text, target).unwrap(); }
    for f in [text, result["output"].as_str().unwrap()] { let _ = std::fs::remove_file(f); }
}

/// Echter Rückfall ohne vorgetäuschte Meldung: Das um 37° gedrehte Stützen-Testteil (mitgeschriebener Auftrag) hat im
/// ersten G-Code schwebende Bahnen. Die Reparatur beseitigt sie nachweislich; danach Abbruch, Neustart, Wiederholung
/// und die Ausgabefreigabe an der echten Datei. SIMPLIY_TEST_ROTATED_JOB=<Datei aus e2e --auftrag>.
#[test]
#[ignore = "requires local Prusa engine and a captured rotated support job"]
fn rotated_part_floating_is_repaired_real_engine() {
    use crate::slicing::{cancel_slicing, slice_preview};
    let call: Value = serde_json::from_slice(&std::fs::read(std::env::var("SIMPLIY_TEST_ROTATED_JOB").unwrap()).unwrap()).unwrap();
    let engine = std::env::var("SIMPLIY_TEST_ENGINE").unwrap();
    let job: project::Job = serde_json::from_value(call["job"].clone()).unwrap();
    let run = |job: project::Job| tauri::async_runtime::block_on(slice_preview(engine.clone(), job));
    let finish = |result: &Value| { for key in ["output", "preview"] { let _ = std::fs::remove_file(result[key].as_str().unwrap()); } };

    // Ohne Reparatur: echte schwebende Bahnen, die Ausgabe ist gesperrt.
    let mut plain = job.clone();
    for input in &mut plain.support_plate.as_mut().unwrap().models { input.stored["settings"]["repairFloating"] = json!(false); }
    let broken = run(plain).expect("Auftrag ohne Reparatur");
    let before = broken["supportInfo"]["floating"].as_u64().unwrap();
    assert!(before >= 1, "das Testteil muss ohne Reparatur schweben: {}", broken["supportInfo"]);
    let bytes = std::fs::read(broken["output"].as_str().unwrap()).unwrap();
    assert!(crate::release::permit_bytes(&bytes).is_err(), "gesperrt");
    finish(&broken);

    // Abbruch mitten im Lauf, danach sofort wieder.
    let stopper = std::thread::spawn(|| { std::thread::sleep(std::time::Duration::from_secs(6)); cancel_slicing(); });
    let cancelled = run(job.clone());
    stopper.join().unwrap();
    assert!(cancelled.is_err(), "abgebrochener Lauf liefert kein Ergebnis: {cancelled:?}");

    for attempt in 0..2 {
        let result = run(job.clone()).expect("Auftrag mit Reparatur");
        let info = &result["supportInfo"];
        println!("Versuch {attempt}: vorher {before} schwebend; {}", info["fallback"]);
        assert_eq!((info["floating"].as_u64(), info["fused"].as_u64()), (Some(0), Some(0)), "{info}");
        assert_eq!(info["blocking"], json!([]), "{info}");
        assert_eq!(info["fallback"][0]["accepted"], json!(true), "{info}");
        let output = result["output"].as_str().unwrap();
        let text = std::fs::read_to_string(result["preview"].as_str().unwrap()).unwrap();
        assert!(crate::release::permit_bytes(&std::fs::read(output).unwrap()).is_ok(), "freigegeben");
        // Eine nachträglich geänderte Datei gilt nicht mehr als freigegeben.
        assert!(crate::release::permit_bytes(format!("{text}\nG1 X1 E1\n").as_bytes()).is_err());
        // Binär kodiert wird genau der geprüfte Text; ohne eigenen Prüfstand ist auch diese Fassung gesperrt.
        let binary = crate::bgcode::from_ascii(&text);
        assert_eq!(crate::bgcode::gcode_text(&binary).unwrap().lines().filter(|l| l.starts_with("G1")).count(), text.lines().filter(|l| l.starts_with("G1")).count());
        assert!(crate::release::permit_bytes(&binary).is_err());
        finish(&result);
    }
}
