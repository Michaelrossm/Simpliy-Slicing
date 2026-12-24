//! Vergleich bisheriger Generator („aus“) gegen die Zielrichtungen der adaptiven Optimierung, mit der echten Prusa-Engine.
//! Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> SIMPLIY_TEST_SUPPORT_JOB=<support-job.json>
//!         SIMPLIY_COMPARE_STLS=<a.stl;b.stl> [SIMPLIY_COMPARE_SCALES=1;0.5] [SIMPLIY_COMPARE_FORMS=1] [SIMPLIY_COMPARE_OUT=<datei.tsv>]
//!         cargo test --release --lib adaptive_compare_real_engine -- --ignored --nocapture --test-threads=1
//! Gemessen: Planbarkeit (Rückfälle), tatsächliche Prusa-Bahnen (Stützenprüfung am G-Code), Filament, Druckzeit, Rechenzeit,
//! Planspeicher. Keine mechanische Aussage: Festigkeit und Entfernbarkeit nur im Probedruck.
use super::{adaptive, generate, input::{Item, ModelInput}, plan, types::{Data, Settings}, Bed};
use crate::mesh::Mesh;
use serde_json::{json, Value};
use std::{f64::consts::PI, sync::Arc, time::Instant};

struct Variant {
    name: &'static str,
    nozzle: f64,
    layer: f64,
    filament: &'static str,
}

const VARIANTS: [Variant; 4] = [
    Variant { name: "0.4/0.2 PLA", nozzle: 0.4, layer: 0.2, filament: "PLA" },
    Variant { name: "0.4/0.1 PLA", nozzle: 0.4, layer: 0.1, filament: "PLA" },
    Variant { name: "0.6/0.3 PETG", nozzle: 0.6, layer: 0.3, filament: "PETG" },
    Variant { name: "0.4/0.2 FLEX", nozzle: 0.4, layer: 0.2, filament: "FLEX" },
];

fn set(config: &mut Value, section: &str, key: &str, value: Value) {
    if let Some(map) = config["configuration"][section].as_object_mut() {
        let list = map.get(key).is_some_and(Value::is_array);
        map.insert(key.into(), if list { json!([value]) } else { value });
    }
}

fn volume(plans: &[plan::ModelPlan], spacing: f64) -> (f64, f64) {
    let (mut volume, mut slender) = (0.0f64, 0.0f64);
    for plan in plans {
        for branch in &plan.branches {
            let (mut length, mut thickest) = (0.0f64, 0.05f64);
            for pair in branch.windows(2) {
                let (a, b) = (pair[0], pair[1]);
                let long = crate::util::hypot3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
                length += long;
                thickest = thickest.max(a[3]).max(b[3]);
                volume += PI * long / 3.0 * (a[3] * a[3] + a[3] * b[3] + b[3] * b[3]);
            }
            slender = slender.max(length / (2.0 * thickest));
        }
        for b in plan.solids.iter().chain(&plan.pads).chain(&plan.strips).chain(&plan.lines) {
            volume += (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]);
        }
        for p in &plan.native {
            let w = p.width(spacing);
            volume += w * w * (p.surface_z - p.bottom_z).max(0.0);
        }
    }
    (volume, slender)
}

fn binary_stl(mesh: &Mesh) -> Vec<u8> {
    let mut out = vec![0u8; 80];
    out.extend_from_slice(&(mesh.triangles.len() as u32).to_le_bytes());
    for t in &mesh.triangles {
        out.extend_from_slice(&[0u8; 12]);
        for &i in t { for c in mesh.vertices[i as usize] { out.extend_from_slice(&c.to_le_bytes()); } }
        out.extend_from_slice(&[0u8; 2]);
    }
    out
}

fn gcode_value(text: &str, key: &str) -> String {
    text.lines().rev().take(4000).find_map(|line| line.strip_prefix("; ").and_then(|rest| rest.strip_prefix(key)).map(|v| v.trim_start_matches([' ', '=']).trim().to_owned())).unwrap_or_default()
}

#[test]
#[ignore = "Benötigt SIMPLIY_TEST_ENGINE, SIMPLIY_TEST_SUPPORT_JOB und SIMPLIY_COMPARE_STLS"]
fn adaptive_compare_real_engine() {
    let engine = std::env::var("SIMPLIY_TEST_ENGINE").expect("SIMPLIY_TEST_ENGINE");
    let template: crate::project::Job = serde_json::from_slice(&std::fs::read(std::env::var("SIMPLIY_TEST_SUPPORT_JOB").expect("SIMPLIY_TEST_SUPPORT_JOB")).unwrap()).unwrap();
    let stls = std::env::var("SIMPLIY_COMPARE_STLS").expect("SIMPLIY_COMPARE_STLS");
    let scales: Vec<f64> = std::env::var("SIMPLIY_COMPARE_SCALES").unwrap_or_else(|_| "1".into()).split(';').filter_map(|s| s.trim().parse().ok()).collect();
    let forms = std::env::var_os("SIMPLIY_COMPARE_FORMS").is_some();
    let only_variant = std::env::var("SIMPLIY_COMPARE_VARIANT").ok();
    // Bett aus der Druckervorlage (bed_shape), nicht fest eingetragen.
    let shape: Vec<[f64; 2]> = template.config["configuration"]["printer_settings"]["bed_shape"].as_array().map(|list| list.iter().filter_map(|p| Some([p.get(0)?.as_f64()?, p.get(1)?.as_f64()?])).collect()).unwrap_or_default();
    assert!(shape.len() >= 3, "bed_shape fehlt in der Vorlage");
    let bed = Bed {
        min_x: shape.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min), max_x: shape.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max),
        min_y: shape.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min), max_y: shape.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max),
    };
    let (cx, cy) = (((bed.min_x + bed.max_x) / 2.0) as f32, ((bed.min_y + bed.max_y) / 2.0) as f32);
    let mut rows = vec!["modell\tskala\tvariante\tziel\tstuetzen\tangepasst\trueckfall\tohne_bett\tvolumen_mm3\tmax_schlankheit\tplan_ms\tplan_kb\tslice_ms\tfilament_mm\tdruckzeit\tbefund\tpruef_slices\tg1_extrusion\tgcode_kb".to_owned()];
    let mut failures = Vec::new();
    for stl in stls.split(';').filter(|s| !s.trim().is_empty()) {
        let raw = Mesh::from_stl(&std::fs::read(stl).unwrap()).unwrap();
        for &scale in &scales {
            let mut mesh = raw.clone();
            let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
            for v in &mut mesh.vertices {
                for k in 0..3 { v[k] *= scale as f32; lo[k] = lo[k].min(v[k]); hi[k] = hi[k].max(v[k]); }
            }
            // Netz um den Ursprung, Unterseite auf Z = 0; die Lage auf dem Bett steht wie in der Anwendung in Matrix und Versatz.
            for v in &mut mesh.vertices {
                v[0] -= (lo[0] + hi[0]) / 2.0;
                v[1] -= (lo[1] + hi[1]) / 2.0;
                v[2] -= lo[2];
            }
            let scaled = std::env::temp_dir().join(format!("simpliy-vergleich-{}-{scale}.stl", std::process::id()));
            std::fs::write(&scaled, binary_stl(&mesh)).unwrap();
            let path = scaled.to_string_lossy().into_owned();
            let mesh = Arc::new(mesh);
            let world = generate::World::new(mesh.vertices.iter().flat_map(|v| [f64::from(v[0] + cx), f64::from(v[1] + cy), f64::from(v[2])]).collect(), mesh.triangles.iter().flatten().copied().collect());
            for variant in VARIANTS.iter().filter(|v| only_variant.as_deref().is_none_or(|o| v.name.starts_with(o))) {
                let mut job = template.clone();
                set(&mut job.config, "printer_settings", "nozzle_diameter", json!(variant.nozzle));
                set(&mut job.config, "print_settings", "layer_height", json!(variant.layer));
                set(&mut job.config, "print_settings", "first_layer_height", json!(variant.layer.max(0.2)));
                set(&mut job.config, "filament_settings", "filament_type", json!(variant.filament));
                // Messläufe: weitere Engine-Werte „bereich.schlüssel=wert;…“ (z. B. print_settings.arc_fitting=emit_center).
                for pair in std::env::var("SIMPLIY_COMPARE_SET").unwrap_or_default().split(';').filter(|s| !s.trim().is_empty()) {
                    let (key, value) = pair.split_once('=').expect("bereich.schlüssel=wert");
                    let (section, key) = key.trim().split_once('.').expect("bereich.schlüssel");
                    let value = serde_json::from_str(value.trim()).unwrap_or_else(|_| json!(value.trim()));
                    set(&mut job.config, section, key, value);
                }
                let mut resolved = template.support_plate.as_ref().and_then(|p| p.models.first()).expect("Prozesswerte").resolved.clone();
                resolved.insert("nozzle_diameter".into(), json!(variant.nozzle));
                resolved.insert("layer_height".into(), json!(variant.layer));
                resolved.insert("first_layer_height".into(), json!(variant.layer.max(0.2)));
                resolved.insert("filament_type".into(), json!(variant.filament));
                let goals = std::env::var("SIMPLIY_COMPARE_GOALS").ok();
                // Prusas eigene Stützen auf demselben Modell und mit denselben Einstellungen (keine Simpliy-Prüfung möglich).
                if std::env::var_os("SIMPLIY_COMPARE_PRUSA").is_some() {
                    for style in ["organic", "snug"] {
                        let mut job = job.clone();
                        set(&mut job.config, "print_settings", "support_material", json!("everywhere"));
                        set(&mut job.config, "print_settings", "support_material_style", json!(style));
                        set(&mut job.config, "print_settings", "support_material_buildplate_only", json!(false));
                        // Gleiche Schwelle wie die Simpliy-Erzeugung (45°), statt „0 = automatisch“ der Vorlage.
                        set(&mut job.config, "print_settings", "support_material_threshold", json!(45));
                        job.support_plate = None;
                        job.models.truncate(1);
                        let model = &mut job.models[0];
                        model.id = Some(format!("prusa-{style}"));
                        model.path = path.clone();
                        model.inline = None;
                        model.name = "Vergleichsmodell".into();
                        model.matrix = [1.,0.,0.,0.,1.,0.,0.,0.,1.,f64::from(cx),f64::from(cy),0.];
                        model.signature = None;
                        model.volumes.clear();
                        let clock = Instant::now();
                        let result = tauri::async_runtime::block_on(crate::slicing::slice_preview(engine.clone(), job));
                        let slice_ms = clock.elapsed().as_millis();
                    let (filament, time, finding) = match result {
                            Ok(result) => {
                                let text = result["output"].as_str().and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
                                (gcode_value(&text, "filament used [mm]"), gcode_value(&text, "estimated printing time (normal mode)"), format!("Prusa-Stützen, ohne Simpliy-Prüfung, {} Stützabschnitte", text.matches(";TYPE:Support material").count()))
                            }
                            Err(error) => (String::new(), String::new(), format!("Fehler: {error}")),
                        };
                        let name = std::path::Path::new(stl).file_name().unwrap().to_string_lossy();
                        let row = format!("{name}	{scale}	{}	prusa-{style}									{slice_ms}	{filament}	{time}	{finding}", variant.name);
                        println!("{row}");
                        rows.push(row);
                    }
                }
                for goal in adaptive::GOALS.into_iter().filter(|g| goals.as_deref().is_none_or(|list| list.split(';').any(|x| x == *g))) {
                    let mut settings = Settings { style: "auto".into(), optimize_goal: goal.into(), ..Settings::default() };
                    if let Some(spacing) = std::env::var("SIMPLIY_COMPARE_SPACING").ok().and_then(|v| v.parse().ok()) {
                        settings.spacing = spacing;
                    }
                    // Messläufe: weitere Stützeneinstellungen „schlüssel=wert;…“ (z. B. gussetReach=0;tipMode=gentle).
                    for pair in std::env::var("SIMPLIY_COMPARE_SETTINGS").unwrap_or_default().split(';').filter(|s| !s.trim().is_empty()) {
                        let (key, value) = pair.split_once('=').expect("schlüssel=wert");
                        settings = settings.changed(key.trim(), serde_json::from_str(value.trim()).unwrap_or_else(|_| json!(value.trim()))).expect("Stützeneinstellung");
                    }
                    if let Ok(style) = std::env::var("SIMPLIY_COMPARE_STYLE") {
                        settings.style = style;
                    }
                    if forms {
                        settings.gusset_reach = 12.0;
                        settings.fan_area = 120.0;
                    }
                    let clock = Instant::now();
                    let mut generated = generate::automatic(&world, &settings, None);
                    let process = adaptive::Process::of(&resolved, &[]);
                    let adapted = adaptive::dimension_all(&mut generated.supports, settings.shape(), settings.spacing, adaptive::Goal::of(goal), process);
                    let count = generated.supports.len();
                    let data = Data { schema: 1, settings: settings.clone(), signature: String::new(), automatic: generated.supports, manual: Vec::new(), incomplete: false, erased: Vec::new() };
                    let id = format!("vergleich-{scale}-{}-{goal}", variant.name.replace([' ', '/', '.'], "_"));
                    let input = ModelInput { id: id.clone(), path: path.clone(), signature: String::new(), rows: [[1.,0.,0.],[0.,1.,0.],[0.,0.,1.]], offset: [f64::from(cx), f64::from(cy), 0.], cut: false, parts: Vec::new(), stored: serde_json::to_value(data).unwrap(), resolved: resolved.clone(), range_heights: Vec::new(), range_spans: Vec::new() };
                    let item = Item::new(input.clone(), Arc::clone(&mesh), bed).unwrap();
                    let item_supports = item.data.all();
                    let plans = plan::plate(&[item]).expect("Planung");
                    let plan_ms = clock.elapsed().as_millis();
                    let (vol, slender) = volume(&plans, settings.spacing);
                    let plan_kb = plan::plan_bytes(&plans) / 1024;
                    let (fallback, skipped) = (plans[0].fallback, plans[0].skipped);
                    if let Some(z) = std::env::var("SIMPLIY_COMPARE_SECTION").ok().and_then(|v| v.parse::<f64>().ok()) {
                        let plan = &plans[0];
                        let spans = |a: &[f64; 4], b: &[f64; 4]| a[2].min(b[2]) <= z && a[2].max(b[2]) >= z;
                        let (mut count, mut area) = (0usize, 0.0f64);
                        for branch in &plan.branches {
                            for w in branch.windows(2) {
                                if spans(&w[0], &w[1]) {
                                    let t = if (w[0][2] - w[1][2]).abs() < 1e-9 { 0.0 } else { (z - w[0][2]) / (w[1][2] - w[0][2]) };
                                    let r = w[0][3] + (w[1][3] - w[0][3]) * t;
                                    count += 1;
                                    area += std::f64::consts::PI * r * r;
                                }
                            }
                        }
                        let boxes = |list: &[[f64; 6]]| list.iter().filter(|b| b[2] <= z && b[5] >= z).map(|b| (b[3] - b[0]) * (b[4] - b[1])).fold((0usize, 0.0f64), |(n, a), v| (n + 1, a + v));
                        let (sn, sa) = boxes(&plan.solids);
                        let (pn, pa) = boxes(&plan.pads);
                        let (ln, la) = boxes(&plan.lines);
                        println!("SECTION z={z}: Äste {count} (Fläche {area:.0} mm²), solids {sn} ({sa:.0} mm²), pads {pn} ({pa:.0} mm²), lines {ln} ({la:.0} mm²)");
                    }
                    // Diagnose: geplante Quader und Stützen um eine Stelle „x,y,z“.
                    if let Some(probe) = std::env::var("SIMPLIY_COMPARE_PROBE").ok().map(|t| t.split(',').filter_map(|v| v.trim().parse::<f64>().ok()).collect::<Vec<_>>()).filter(|p| p.len() == 3) {
                        let plan = &plans[0];
                        for (kind, boxes) in [("solids", &plan.solids), ("pads", &plan.pads), ("strips", &plan.strips), ("lines", &plan.lines)] {
                            for b in boxes.iter().filter(|b| probe[0] >= b[0] - 1.0 && probe[0] <= b[3] + 1.0 && probe[1] >= b[1] - 1.0 && probe[1] <= b[4] + 1.0 && probe[2] >= b[2] - 0.6 && probe[2] <= b[5] + 0.6).take(6) {
                                println!("PROBE {goal} {kind} {:?}", b.map(|v| (v * 100.0).round() / 100.0));
                            }
                        }
                        // Hindernisfeld direkt: ist ein Kreis um den nächsten Astmittelpunkt frei?
                        let field = super::field::SolidField::new(&[super::field::Solid { vertices: &world.vertices, indices: &world.indices }]);
                        for (index, branch) in plan.branches.iter().enumerate() {
                            if let Some(a) = branch.iter().find(|a| (a[0] - probe[0]).hypot(a[1] - probe[1]) - a[3] < 2.0) {
                                for z in [1.0, 5.0, 10.0, 15.0, 18.0, 19.2, 21.0, 25.0, 30.0, 35.0, 37.5, 38.0] {
                                    println!("PROBE {goal} Feld Ast {index} z={z}: innen {} frei r0.05 {} r0.3 {} r0.7 {} r1.32 {} Kreuzungen {:?}", field.inside(a[0], a[1], z),
                                        field.free(a[0], a[1], 0.05, z - 0.1, z + 0.1), field.free(a[0], a[1], 0.3, z - 0.1, z + 0.1), field.free(a[0], a[1], 0.7, z - 0.1, z + 0.1), field.free(a[0], a[1], 1.32, z - 0.1, z + 0.1),
                                        if z == 1.0 { field.crossings(a[0] + super::field::NUDGE[0], a[1] + super::field::NUDGE[1]).iter().map(|c| ((c.0 * 100.0).round() / 100.0, c.1)).collect::<Vec<_>>() } else { Vec::new() });
                                }
                                for r in [0.5, 0.7, 1.0, 1.32, 1.62, 2.0] {
                                    println!("PROBE {goal} Feld Ast {index} r={r} Band Z {:.1}-{:.1}: frei {} | Band 18-21: frei {} | Band 0-38: frei {}", probe[2] - 0.5, probe[2] + 0.5,
                                        field.free(a[0], a[1], r, probe[2] - 0.5, probe[2] + 0.5), field.free(a[0], a[1], r, 18.0, 21.0), field.free(a[0], a[1], r, 0.001, a[2]));
                                }
                                break;
                            }
                        }
                        // Astringe [x, y, z, r] um die Stelle (Abstand des Astrands zur Stelle).
                        for (index, branch) in plan.branches.iter().enumerate() {
                            for w in branch.windows(2) {
                                let (a, b) = (w[0], w[1]);
                                if probe[2] < a[2].min(b[2]) - 0.6 || probe[2] > a[2].max(b[2]) + 0.6 { continue; }
                                let edge = (a[0] - probe[0]).hypot(a[1] - probe[1]) - a[3];
                                if edge < 2.0 {
                                    println!("PROBE {goal} Ast {index} {:?} -> {:?} Rand {edge:.2} Punkte {} Kontakte {:?}", a.map(|v| (v * 100.0).round() / 100.0), b.map(|v| (v * 100.0).round() / 100.0), branch.len(), plan.segment_contacts.get(index));
                                    for id in plan.segment_contacts.get(index).map_or(&[][..], |list| &list[..]) {
                                        for p in item_supports.iter().filter(|p| &p.id == id) {
                                            println!("PROBE {goal}   Kontakt {} {:?} x={:.2} y={:.2} surface={:.2} top={:.2} bottom={:.2} landing={:?}", p.id, p.style, p.x, p.y, p.surface_z, p.top_z, p.bottom_z, p.landing);
                                        }
                                    }
                                    let ctx = super::context::Context::new(&field, plan.env, bed, false);
                                    println!("PROBE {goal}   alle Punkte {:?}", branch.iter().map(|p| p.map(|v| (v * 100.0).round() / 100.0)).collect::<Vec<_>>());
                                    if let [.., t, g] = branch[..] {
                                        for r in [0.3, 0.5, 0.7] {
                                            println!("PROBE {goal}   clear senkrecht r={r}: {} | gap0 {}", ctx.clear([t[0], t[1], t[2], r], [g[0], g[1], g[2], r]), ctx.clear_by([t[0], t[1], t[2], r], [g[0], g[1], g[2], r], 0.0));
                                        }
                                    }
                                    for w2 in branch.windows(2) {
                                        println!("PROBE {goal}   clear {:?} -> {:?}: {} (xy_gap {}, above {:.2}, below {:.2})", w2[0].map(|v| (v * 100.0).round() / 100.0), w2[1].map(|v| (v * 100.0).round() / 100.0), ctx.clear(w2[0], w2[1]), plan.env.xy_gap, ctx.above, ctx.below);
                                    }
                                    for route in plan.routes.iter().filter(|route| plan.segment_contacts.get(index).is_some_and(|list| list.contains(&route.support.id))) {
                                        println!("PROBE {goal}   Weg {} als Baum {} Spitze {:.2}", route.support.id, route.as_tree, route.tip);
                                    }
                                }
                            }
                        }
                        for p in item_supports.iter().filter(|p| (p.x - probe[0]).hypot(p.y - probe[1]) < 3.0) {
                            println!("PROBE {goal} Stütze {} {:?} x={:.2} y={:.2} surface={:.2} top={:.2} face={:?}", p.id, p.style, p.x, p.y, p.surface_z, p.top_z, p.face_id);
                        }
                    }
                    drop(plans);

                    if std::env::var_os("SIMPLIY_COMPARE_PLAN_ONLY").is_some() {
                        let name = std::path::Path::new(stl).file_name().unwrap().to_string_lossy();
                        let row = format!("{name}	{scale}	{}	{goal}	{count}	{adapted}	{fallback}	{skipped}	{vol:.0}	{slender:.1}	{plan_ms}	{plan_kb}				nur Planung", variant.name);
                        println!("{row}");
                        rows.push(row);
                        continue;
                    }
                    let mut job = job.clone();
                    job.models.truncate(1);
                    let model = &mut job.models[0];
                    model.id = Some(id.clone());
                    model.path = path.clone();
                    model.inline = None;
                    model.name = "Vergleichsmodell".into();
                    model.matrix = [1.,0.,0.,0.,1.,0.,0.,0.,1.,f64::from(cx),f64::from(cy),0.];
                    model.signature = None;
                    model.volumes.clear();
                    job.support_plate = Some(super::Plate { bed, models: vec![input], tools: 1, marks: None });
                    // Projektdatei mit den Simpliy-Stützen als Geometrie, z. B. zum Öffnen in OrcaSlicer (Vergleich vorbereiten).
                    if let Ok(folder) = std::env::var("SIMPLIY_COMPARE_3MF") {
                        let mut export = job.clone();
                        let mesh_for = Arc::clone(&mesh);
                        if let Ok(prepared) = super::job::expand(&mut export, &|_| Ok(Arc::clone(&mesh_for))) {
                            if prepared.problems.is_empty() {
                                let meshes: Vec<_> = export.models.iter().map(|m| m.inline.as_ref().map_or_else(|| (*mesh).clone(), |inline| inline.mesh().unwrap())).collect();
                                // Dateiname mit Modellname: bei mehreren Modellen in einem Lauf überschreibt sonst das letzte die vorigen.
                                let name = std::path::Path::new(stl).file_stem().unwrap().to_string_lossy().into_owned();
                                let file = std::path::Path::new(&folder).join(format!("{name}-x{scale}-{}-{goal}.3mf", variant.name.replace(['/', ' '], "_")));
                                let _ = std::fs::create_dir_all(&folder);
                                if let Ok(out) = std::fs::File::create(&file) {
                                    let _ = crate::project::write(out, &export, &meshes);
                                }
                            }
                        }
                    }
                    // Nur zur Untersuchung: alle Prusa-Pfeiler eines Modells als eigene Stützen („x,y,z“ eines schwachen Kontakts).
                    if let Some(at) = std::env::var("SIMPLIY_COMPARE_ALL_OWN").ok().map(|t| t.split(',').filter_map(|v| v.trim().parse::<f64>().ok()).collect::<Vec<_>>()).filter(|p| p.len() == 3) {
                        println!("ALLE EIGEN: {}", super::job::weak_native_as_own(&mut job, &[[at[0], at[1], at[2]]], 2));
                    }
                    let clock = Instant::now();
                    let result = tauri::async_runtime::block_on(crate::slicing::slice_preview(engine.clone(), job));
                    let slice_ms = clock.elapsed().as_millis();
                    let trial_slices = result.as_ref().ok().map(|r| r["supportInfo"]["trialSlices"].as_u64().unwrap_or(0) + r["supportInfo"]["fallback"].as_array().map_or(0, |a| a.len() as u64)).unwrap_or(0);
                    let mut complexity = (0usize, 0usize);
                    let (filament, time, finding) = match result {
                        Ok(result) => {
                            let text = result["output"].as_str().and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
                            // G-Code-Aufwand: Extrusionsbefehle (G1 mit E) und Dateigröße.
                            complexity = (text.lines().filter(|l| l.starts_with("G1 ") && l.contains(" E")).count(), text.len() / 1024);
                            if let (Some(probe), Some(output)) = (std::env::var("SIMPLIY_COMPARE_PROBE").ok().map(|t| t.split(',').filter_map(|v| v.trim().parse::<f64>().ok()).collect::<Vec<_>>()).filter(|p| p.len() == 3), result["output"].as_str()) {
                                let preview = crate::gcode::load(output, |_| {}).expect("G-Code lesen");
                                let mut found = Vec::new();
                                let down = std::env::var("SIMPLIY_COMPARE_PROBE_DOWN").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.25);
                                for i in 0..preview.count() {
                                    let (a, b) = ([0, 1, 2].map(|k| f64::from(preview.from[i * 3 + k])), [0, 1, 2].map(|k| f64::from(preview.to[i * 3 + k])));
                                    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
                                    let t = if dx * dx + dy * dy > 0.0 { (((probe[0] - a[0]) * dx + (probe[1] - a[1]) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0) } else { 0.0 };
                                    let distance = (probe[0] - a[0] - dx * t).hypot(probe[1] - a[1] - dy * t);
                                    if distance <= 1.2 && b[2] >= probe[2] - down && b[2] <= probe[2] + 0.05 && preview.width[i] > 0.0 && preview.roles[preview.role[i] as usize].starts_with("Support") {
                                        found.push(format!("z={:.2} {} eigen={} breite={:.2} abstand={distance:.2} von=({:.2},{:.2}) nach=({:.2},{:.2})", b[2], preview.roles[preview.role[i] as usize], preview.support_origin[i], preview.width[i], a[0], a[1], b[0], b[1]));
                                    }
                                }
                                found.sort();
                                for line in found.iter().rev().take(80) { println!("GCODE {goal} {line}"); }
                            }
                            // Geprüften G-Code für reale Testdrucke aufheben.
                            if let (Ok(folder), Some(output)) = (std::env::var("SIMPLIY_COMPARE_KEEP"), result["output"].as_str()) {
                                let name = std::path::Path::new(stl).file_stem().unwrap().to_string_lossy().into_owned();
                                let file = std::path::Path::new(&folder).join(format!("{name}-x{scale}-{}-{goal}.gcode", variant.name.replace(['/', ' '], "_")));
                                let _ = std::fs::create_dir_all(&folder);
                                let _ = std::fs::copy(output, file);
                            }
                            let warning = result["supportInfo"]["warning"].as_str().unwrap_or("").to_owned();
                            (gcode_value(&text, "filament used [mm]"), gcode_value(&text, "estimated printing time (normal mode)"), if warning.is_empty() { "ohne Befund".to_owned() } else { warning })
                        }
                        Err(error) => (String::new(), String::new(), format!("Fehler: {error}")),
                    };
                    if finding != "ohne Befund" {
                        failures.push(format!("{stl} ×{scale} {} {goal}: {finding}", variant.name));
                    }
                    let name = std::path::Path::new(stl).file_name().unwrap().to_string_lossy();
                    let row = format!("{name}\t{scale}\t{}\t{goal}\t{count}\t{adapted}\t{fallback}\t{skipped}\t{vol:.0}\t{slender:.1}\t{plan_ms}\t{plan_kb}\t{slice_ms}\t{filament}\t{time}\t{}\t{trial_slices}\t{}\t{}", variant.name, finding.replace(['\t', '\n'], " "), complexity.0, complexity.1);
                    println!("{row}");
                    rows.push(row);
                }
            }
            let _ = std::fs::remove_file(&scaled);
        }
    }
    if let Ok(out) = std::env::var("SIMPLIY_COMPARE_OUT") {
        std::fs::write(out, rows.join("\n") + "\n").unwrap();
    }
    println!("Befunde: {}", failures.len());
    for failure in &failures { println!("BEFUND {failure}"); }
}
