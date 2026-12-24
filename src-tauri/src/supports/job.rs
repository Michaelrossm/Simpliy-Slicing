//! Stuetzen in den Auftrag fuer die Engine. Pfeiler und Mini baut Prusa aus Erzwingern,
//! die Formen werden eigene Objekte mit Stuetzen-Druckweise.
use super::{
    generate,
    inspect::Check,
    input::{world_of, Item, ModelInput},
    meshes::{boxes_mesh, pillar_mesh, Pillar, Triangles},
    plan::{self, absolute, is_percent, plain, ModelPlan},
};
use crate::{mesh::Mesh, project};
use serde_json::{json, Map, Value};
use std::{collections::HashMap, f64::consts::PI, sync::Arc};

#[derive(Default)]
pub struct Prepared {
    pub checks: Vec<Check>,
    pub notes: Vec<String>,
    pub problems: Vec<String>,
    automatic_trials: Vec<AutomaticTrial>,
}

struct AutomaticTrial {
    model_index: usize,
    volume_count: usize,
    safe_settings: Map<String, Value>,
}

impl Prepared {
    pub fn has_automatic_trial(&self) -> bool { !self.automatic_trials.is_empty() }
    pub fn use_safe_fallback(&self, job: &mut project::Job) {
        for trial in &self.automatic_trials {
            let model = &mut job.models[trial.model_index];
            model.volumes.truncate(trial.volume_count);
            model.settings = trial.safe_settings.clone();
        }
    }
}

pub type LoadMesh<'a> = dyn Fn(&str) -> Result<Arc<Mesh>, String> + 'a;

/// Ergaenzt den Auftrag. Bei Problemen bleibt er unbrauchbar, der Aufrufer bricht dann ab.
pub fn expand(job: &mut project::Job, load: &LoadMesh) -> Result<Prepared, String> {
    let mut out = Prepared::default();
    let Some(plate) = job.support_plate.take() else { return Ok(out) };
    let loaded: Vec<(ModelInput, Arc<Mesh>)> =
        plate.models.into_iter().map(|input| load(&input.path).map(|mesh| (input, mesh))).collect::<Result<_, _>>()?;
    let items: Vec<Item> = loaded.into_iter().map(|(input, mesh)| Item::new(input, mesh, plate.bed)).collect::<Result<_, _>>()?;
    if !items.iter().any(|item| has_stored(&item.input.stored)) {
        return Ok(out);
    }
    let plans = plan::plate(&items)?;
    let names: HashMap<String, usize> =
        job.models.iter().enumerate().filter_map(|(i, model)| model.id.clone().map(|id| (id, i))).collect();

    let mut props = std::mem::take(&mut job.props);
    let trims = std::mem::take(&mut job.trims);
    let mut bodies = Vec::new();
    for (item, plan) in items.iter().zip(plans.iter()) {
        if !has_stored(&item.input.stored) {
            continue;
        }
        let &at = names.get(&item.input.id).ok_or("Modell fehlt im Auftrag")?;
        let name = job.models[at].name.clone();
        // Jeder Block gehört zum ersten Stützkörper in seiner Nähe.
        let (mine, rest): (Vec<_>, Vec<_>) = props.into_iter().partition(|b| near_body(plan, (b[0] + b[3]) / 2.0, (b[1] + b[4]) / 2.0));
        props = rest;
        match supports_of(item, plan, &job.models[at], plate.tools, &mine, &trims) {
            Ok(made) => {
                let model = &mut job.models[at];
                let original_settings = model.settings.clone();
                model.volumes.extend(made.volumes);
                model.settings.extend(made.settings);
                let everywhere = item.input.resolved.get("support_material").and_then(Value::as_str) == Some("everywhere");
                if everywhere && made.body.is_some() {
                    if let Some(blockers) = automatic_blockers(item, plan) {
                        let trial = AutomaticTrial { model_index: at, volume_count: model.volumes.len(), safe_settings: model.settings.clone() };
                        model.volumes.extend(blockers);
                        model.settings.insert("support_material".into(), json!("everywhere"));
                        for key in ["support_material_threshold", "support_material_buildplate_only"] {
                            if let Some(value) = original_settings.get(key).or_else(|| item.input.resolved.get(key)) { model.settings.insert(key.into(), value.clone()); }
                            else { model.settings.remove(key); }
                        }
                        out.automatic_trials.push(trial);
                    }
                }
                out.checks.extend(made.checks);
                let tried = out.automatic_trials.last().is_some_and(|trial| trial.model_index == at);
                out.notes.extend(made.notes.into_iter().filter(|note| !(tried && note.starts_with("automatische Prusa-Stützen sind"))).map(|note| format!("{name}: {note}")));
                if tried { out.notes.push(format!("{name}: automatische Prusa-Stützen werden mit Schutzbereichen versucht und nach dem Slicen geprüft")); }
                // Zonen des gestützten Bauteils gelten für die Kontaktlage seines Stützkörpers.
                let contact = made.contact;
                bodies.extend(made.body.map(|mut body| {
                    body.contact = contact.map(|c| std::sync::Arc::new(crate::contact_roles::Body::new(body.name.clone(), at, c.top, c.bottom, c.heads, c.feet)));
                    body
                }));
            }
            Err(error) => out.problems.push(format!("{name}: {error}")),
        }
    }
    if bodies.is_empty() {
        return Ok(out);
    }

    let on = |key: &str| {
        let boxes = job.config["configuration"].as_object();
        boxes.and_then(|b| b.values().find_map(|values| values.get(key))) == Some(&json!(true))
    };
    if on("complete_objects") {
        out.problems.push("Baum, Fächer und Knotenblech gehen nicht mit „Objekte einzeln drucken“.".into());
    }
    if on("spiral_vase") {
        out.problems.push("Eigene Stützen gehen nicht mit Vasenmodus.".into());
    }
    // Nur Kommentare. Daran erkennt Simpliy die Stuetzkoerper im G-Code und kennzeichnet sie als Stuetze.
    let mut labelled = false;
    if let Some(boxes) = job.config.get_mut("configuration").and_then(Value::as_object_mut) {
        for values in boxes.values_mut() {
            let Some(value) = values.get_mut("gcode_label_objects") else { continue };
            if !matches!(value.as_str(), Some("octoprint" | "firmware")) {
                *value = json!("octoprint");
            }
            labelled = true;
            break;
        }
    }
    if !labelled {
        out.problems.push("Die Engine kann Stützkörper nicht kennzeichnen.".into());
    }
    job.models.extend(bodies);
    Ok(out)
}

/// Mark only weak on-model pillar contacts in a temporary clone of the job.
/// The stored workspace is never touched; the result is accepted only after reslicing.
pub fn retry_weak_as_native(job: &mut project::Job, weak: &[[f64; 3]]) -> usize {
    let Some(plate)=job.support_plate.as_mut() else {return 0};
    let mut changed=0;
    for input in &mut plate.models {
        let aligned=super::input::aligned(input);
        let ids: std::collections::HashSet<String>=aligned.all().into_iter()
            .filter(|p| super::types::is_column(p) && !super::types::is_locked(p) && weak.iter().any(|q|
                (p.x-q[0]).abs()<0.05 && (p.y-q[1]).abs()<0.05 && (p.surface_z-q[2]).abs()<0.05))
            .map(|p|p.id).collect();
        for key in ["automatic","manual"] {
            if let Some(list)=input.stored.get_mut(key).and_then(Value::as_array_mut) {
                for value in list {
                    if value.get("id").and_then(Value::as_str).is_some_and(|id|ids.contains(id)) {
                        if let Some(row)=value.as_object_mut() { row.insert("__internal_retry_native".into(),json!(true)); changed+=1; }
                    }
                }
            }
        }
    }
    changed
}

/// Prusa-Pfeiler (vom Bett, von der Engine gebaut) mit nachgewiesen zu schwachem Kontakt als eigene Stütze bauen.
/// Ursache (am G-Code belegt): Bei feinen Schichten legt Prusa seine Stützschichten gröber (0,1 mm Teil, 0,3 mm Stütze);
/// die oberste Kontaktbahn endet dann bis zu einer Stützschicht zu tief. Eigene Stützkörper halten den Abstand schichtgenau.
/// Nur automatische Stützen und nur am Auftrag; manuelle bleiben, wie sie sind.
/// `level`: 0 = nur die schwachen Pfeiler selbst (geringster Eingriff, Stand 2026-12-06), 1 = ihre Kontaktgruppe,
/// 2 = alle Pfeiler des Modells. Der Aufrufer prüft die Stufen nacheinander und übernimmt die erste, die den G-Code
/// nachweislich verbessert.
pub fn weak_native_as_own(job: &mut project::Job, weak: &[[f64; 3]], level: u8) -> usize {
    let Some(plate) = job.support_plate.as_mut() else { return 0 };
    let mut changed = 0;
    for input in &mut plate.models {
        let aligned = super::input::aligned(input);
        if !aligned.settings.repair_floating { continue; }
        let shape = aligned.settings.shape().to_map();
        // Prusa fasst benachbarte Pfeiler zu einer gemeinsamen Stützfläche mit eigenen Stützschichten zusammen. Wird nur
        // der schwache Pfeiler umgestellt, bleibt die Fläche darüber nativ gestützt und der Abstand unverändert; deshalb
        // wechselt die ganze Kontaktgruppe (nahe gelegene Pfeiler unter derselben Fläche) gemeinsam.
        // `whole`: Eigene Füße neben nativen Pfeilern überschneiden sich am Bett mit Prusas Stützfläche. Reicht die Gruppe
        // nicht, wechseln alle automatischen Pfeiler des Modells, in dem ein schwacher Kontakt liegt (keine Mischung mehr).
        let reach = (aligned.settings.spacing * 1.5).max(3.0);
        let native: Vec<_> = aligned.automatic.iter().filter(|p| matches!(p.style(), Some("pillar" | "mini")) && !super::types::is_column(p) && !super::types::is_locked(p)).collect();
        let touched = native.iter().any(|p| weak.iter().any(|q| (p.x - q[0]).hypot(p.y - q[1]) <= reach && (p.surface_z - q[2]).abs() <= 1.0));
        let ids: std::collections::HashSet<String> = native.iter()
            .filter(|p| match level {
                0 => weak.iter().any(|q| (p.x - q[0]).abs() < 0.05 && (p.y - q[1]).abs() < 0.05 && (p.surface_z - q[2]).abs() < 0.05),
                1 => weak.iter().any(|q| (p.x - q[0]).hypot(p.y - q[1]) <= reach && (p.surface_z - q[2]).abs() <= 1.0),
                _ => touched,
            })
            .map(|p| p.id.clone()).collect();
        let Some(list) = input.stored.get_mut("automatic").and_then(Value::as_array_mut) else { continue };
        for row in list.iter_mut().filter_map(Value::as_object_mut) {
            if row.get("id").and_then(Value::as_str).is_some_and(|id| ids.contains(id)) {
                row.insert("style".into(), json!("tree"));
                row.remove("size");
                row.remove("mixed");
                row.insert("shape".into(), Value::Object(shape.clone()));
                changed += 1;
            }
        }
    }
    changed
}

/// Plättchen unter schwache Kontakte, die durch dicke Brücken entstehen. Am G-Code belegt (2026-12-24): Mit dicken
/// Brücken endet Prusas Stütze unter dem ersten Streifen einer gerundeten Unterseite um „Düse − Schichthöhe“ zu tief
/// (0,4er Düse, 0,1 mm Schicht: 0,5 statt 0,2 mm Abstand). Genau dieses Stück wird als örtlicher Stützblock ergänzt;
/// die Einstellungen bleiben unverändert. Nur ein Kandidat für die Nachprüfung. Rückgabe: Zahl der Plättchen.
pub fn add_bridge_pads(job: &mut project::Job, weak: &[[f64; 3]]) -> usize {
    let print = &job.config["configuration"]["print_settings"];
    if print["thick_bridges"] != json!(true) { return 0; }
    let (Some(layer), Some(gap)) = (number(&print["layer_height"]), number(&print["support_material_contact_distance"])) else { return 0 };
    let Some(plate) = job.support_plate.as_ref() else { return 0 };
    let nozzle = plate.models.iter().filter(|input| super::input::aligned(input).settings.repair_floating).find_map(|input| number(input.resolved.get("nozzle_diameter")?));
    let Some(lift) = nozzle.map(|nozzle| nozzle - layer).filter(|lift| *lift > 0.02) else { return 0 };
    let half = PROP_SIDE / 2.0;
    let mut added = 0;
    for &[x, y, z] in weak {
        let block = [x - half, y - half, z - gap - lift, x + half, y + half, z - gap];
        if block[2] > 0.0 && !job.props.contains(&block) {
            job.props.push(block);
            added += 1;
        }
    }
    added
}

/// Zahl aus einem Prozesswert: als Zahl, Text oder Liste je Werkzeug.
fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Array(list) => list.first().and_then(number),
        Value::String(text) => text.trim().parse().ok(),
        other => other.as_f64(),
    }
}

/// Zielrichtung der adaptiven Optimierung, falls im Auftrag angepasste automatische Stützen stehen.
pub fn adaptive_goal(job: &project::Job) -> Option<super::adaptive::Goal> {
    let plate = job.support_plate.as_ref()?;
    plate.models.iter().find_map(|input| {
        let adapted = input.stored.get("automatic").and_then(Value::as_array)?.iter().any(|row| row.get("adaptive").is_some());
        adapted.then(|| super::adaptive::Goal::of(&super::input::aligned(input).settings.optimize_goal))
    })
}

/// Rückfall: Alle angepassten automatischen Stützen bekommen wieder die eingestellte Form (wie ohne Optimierung).
/// Nur am Auftrag. Gibt die Zahl zurückgesetzter Stützen zurück.
pub fn without_adaptation(job: &mut project::Job) -> usize {
    let Some(plate) = job.support_plate.as_mut() else { return 0 };
    let mut changed = 0;
    for input in &mut plate.models {
        let shape = super::input::aligned(input).settings.shape().to_map();
        let Some(list) = input.stored.get_mut("automatic").and_then(Value::as_array_mut) else { continue };
        for row in list.iter_mut().filter_map(Value::as_object_mut) {
            if super::types::row_locked(row) { continue; }
            if row.remove("adaptive").is_some() {
                if row.contains_key("shape") { row.insert("shape".into(), Value::Object(shape.clone())); }
                changed += 1;
            }
        }
    }
    changed
}

/// Nach dem Slicen nachgewiesen schwebende Stellen: die Stützen darüber eine Stufe auf die sicherere Form setzen
/// (Knotenblech und Fächer zum Baum, Baum und Mini zur geraden Säule). Nur am Auftrag, der Arbeitsbereich bleibt.
pub fn replace_floating(job: &mut project::Job, floating: &[[f64; 3]]) -> usize {
    replace(job, |p| {
        // Die schwebende Bahn liegt unter dem Kontakt und höchstens eine Astbreite daneben.
        let near = floating.iter().any(|q| (p.x - q[0]).hypot(p.y - q[1]) <= FLOATING_NEAR && q[2] <= p.surface_z + 1.0);
        let style = match p.style() {
            Some("gusset" | "fan") => "tree",
            Some("tree" | "mini") => "pillar",
            _ => return None,
        };
        near.then_some(style)
    })
}

/// Setzt am Auftrag (nie am Arbeitsbereich) die Form der Stützen, für die `choose` eine neue nennt.
fn replace(job: &mut project::Job, choose: impl Fn(&super::types::Support) -> Option<&'static str>) -> usize {
    let Some(plate) = job.support_plate.as_mut() else { return 0 };
    let mut changed = 0;
    for input in &mut plate.models {
        let aligned = super::input::aligned(input);
        if !aligned.settings.repair_floating { continue; }
        // Gesperrte Stützen werden nie automatisch ersetzt; ihre Befunde meldet die Prüfung ausdrücklich.
        let next: HashMap<String, &str> = aligned.all().into_iter().filter(|p| !super::types::is_locked(p)).filter_map(|p| choose(&p).map(|style| (p.id.clone(), style))).collect();
        for key in ["automatic", "manual"] {
            let Some(list) = input.stored.get_mut(key).and_then(Value::as_array_mut) else { continue };
            for row in list.iter_mut().filter_map(Value::as_object_mut) {
                if let Some(style) = row.get("id").and_then(Value::as_str).and_then(|id| next.get(id)) {
                    row.insert("style".into(), json!(style));
                    row.remove("mixed");
                    changed += 1;
                }
            }
        }
    }
    changed
}

const FLOATING_NEAR: f64 = 4.0;

fn has_stored(stored: &Value) -> bool {
    stored_count(stored) > 0
}

fn stored_count(stored: &Value) -> usize {
    ["automatic", "manual"].iter().map(|key| stored.get(*key).and_then(Value::as_array).map_or(0, Vec::len)).sum()
}

struct Made {
    volumes: Vec<project::Volume>,
    settings: Map<String, Value>,
    checks: Vec<Check>,
    notes: Vec<String>,
    body: Option<project::Model>,
    contact: Option<ContactGeometry>,
}

struct ContactGeometry {
    top: f64,
    bottom: f64,
    heads: Vec<super::context::Block>,
    feet: Vec<super::context::Block>,
}

fn near_body(plan: &ModelPlan, x: f64, y: f64) -> bool {
    plan.routes.iter().any(|r| (r.support.x - x).hypot(r.support.y - y) <= PROP_NEAR)
        || plan.branches.iter().flatten().any(|p| (p[0] - x).hypot(p[1] - y) <= PROP_NEAR)
}

const PROP_NEAR: f64 = 8.0;
/// Kleinste Kantenlänge eines örtlichen Stützblocks: eine geschlossene Wandschleife muss hineinpassen.
const PROP_SIDE: f64 = 1.4;

/// Stützblöcke unter nachgewiesen schwebende eigene Bahnen, die senkrecht darunter nahes Material haben.
/// Rückgabe: Zahl der neuen Blöcke.
pub fn add_props(job: &mut project::Job, islands: &[super::inspect::Island]) -> usize {
    if !job.support_plate.as_ref().is_some_and(|plate| plate.models.iter().any(|m| super::input::aligned(m).settings.repair_floating)) { return 0; }
    let mut added = 0;
    for island in islands.iter().filter(|i| i.own) {
        let Some(base) = island.base else { continue };
        let side = |low: f64, high: f64| { let half = ((high - low) / 2.0 + 0.35).max(PROP_SIDE / 2.0); let mid = (low + high) / 2.0; (mid - half, mid + half) };
        let ((mut x0, mut x1), (mut y0, mut y1)) = (side(island.bounds[0], island.bounds[2]), side(island.bounds[1], island.bounds[3]));
        // Liegt das tragende Material seitlich außerhalb, reicht der Block bis über seine Bahnmitte hinaus (halbe Linie Überdeckung).
        if let Some([bx, by]) = island.base_at {
            (x0, x1, y0, y1) = (x0.min(bx - 0.35), x1.max(bx + 0.35), y0.min(by - 0.35), y1.max(by + 0.35));
        }
        let block = [x0, y0, base, x1, y1, island.bottom];
        if block[5] - block[2] > 0.02 && !job.props.contains(&block) {
            job.props.push(block);
            added += 1;
        }
    }
    added
}

/// Ausschnitte aus den eigenen Stützkörpern dort, wo ihre Bahnen mit dem Bauteil verschmelzen. Rückgabe: Zahl der neuen Ausschnitte.
pub fn add_trims(job: &mut project::Job, trims: &[[f64; 6]]) -> usize {
    if !job.support_plate.as_ref().is_some_and(|plate| plate.models.iter().any(|m| super::input::aligned(m).settings.repair_floating)) { return 0; }
    let locked = locked_places(job);
    let mut added = 0;
    for block in trims {
        // Ein Ausschnitt würde den Körper einer gesperrten Stütze verändern.
        if locked.iter().any(|q| q[0] >= block[0] - LOCK_NEAR && q[0] <= block[3] + LOCK_NEAR && q[1] >= block[1] - LOCK_NEAR && q[1] <= block[4] + LOCK_NEAR) { continue; }
        if !job.trims.contains(block) {
            job.trims.push(*block);
            added += 1;
        }
    }
    added
}

const LOCK_NEAR: f64 = 2.0;

/// Kontaktorte (x, y, Fläche) aller gesperrten Stützen im Auftrag.
pub fn locked_places(job: &project::Job) -> Vec<[f64; 3]> {
    let Some(plate) = job.support_plate.as_ref() else { return Vec::new() };
    plate.models.iter().flat_map(|input| super::input::aligned(input).all().into_iter().filter(super::types::is_locked).map(|p| [p.x, p.y, p.surface_z])).collect()
}

/// Ausschnitte genau um kurze schwebende Stücke eigener Stützkörper (höchstens `STUB` mm lang).
pub fn island_trims(islands: &[super::inspect::Island]) -> Vec<[f64; 6]> {
    islands.iter().filter(|i| i.own && (i.bounds[2] - i.bounds[0]).hypot(i.bounds[3] - i.bounds[1]) <= STUB)
        .map(|i| [i.bounds[0] - 0.1, i.bounds[1] - 0.1, i.bottom, i.bounds[2] + 0.1, i.bounds[3] + 0.1, i.at[2]])
        .collect()
}

const STUB: f64 = 2.0;

/// Schwebt eine Bahn der Engine in einem Prusa-Pfeiler (etwa eine Ecke, die erst über einer wegkippenden Schräge
/// beginnt), wird dieser Pfeiler als eigener Baum gebaut. Rückgabe: Zahl der geänderten Stützen.
pub fn replace_native(job: &mut project::Job, islands: &[super::inspect::Island]) -> usize {
    replace(job, |p| {
        let hit = islands.iter().filter(|i| !i.own).any(|i| (p.x - i.at[0]).hypot(p.y - i.at[1]) <= NATIVE_NEAR && (p.surface_z - i.at[2]).abs() <= FLOATING_NEAR);
        (hit && !super::types::is_body(p.style())).then_some("tree")
    })
}

const NATIVE_NEAR: f64 = 3.0;

fn supports_of(item: &Item, plan: &ModelPlan, model: &project::Model, tools: usize, props: &[[f64; 6]], trims: &[[f64; 6]]) -> Result<Made, String> {
    let resolved = &item.input.resolved;
    let get = |key: &str| resolved.get(key);
    let gap = plain(get("support_material_contact_distance"))
        .filter(|gap| *gap >= 0.0)
        .ok_or("Kontaktabstand im Prozess ist ungültig.")?;
    let layer = plain(get("layer_height")).filter(|layer| *layer > 0.0).ok_or("Schichthöhe im Prozess ist ungültig.")?;
    if item.stale {
        return Err("Stützen sind veraltet. Bitte neu erzeugen.".into());
    }
    if item.data.incomplete {
        return Err("Zu viele Stützen, die Erzeugung wurde begrenzt. Bitte die Pfeiler-Auflösung vergrößern und neu erzeugen.".into());
    }
    if stored_count(&item.input.stored) != item.data.count() {
        return Err("Stützdaten sind beschädigt. Bitte neu erzeugen.".into());
    }
    let thickest = item.input.range_heights.iter().map(|h| plain(Some(h)).unwrap_or(0.0)).fold(layer, f64::max);
    let (volumes, targets) = enforcers(item, plan, thickest)?;

    let layers = plain(get("support_material_interface_layers")).unwrap_or(0.0);
    let everywhere = get("support_material").and_then(Value::as_str) == Some("everywhere");
    let has_body = !plan.body.is_empty() || !plan.solids.is_empty() || !plan.pads.is_empty() || !plan.strips.is_empty() || !plan.lines.is_empty();
    // Automatische Stuetzen wuerden quer durch die eigenen Aeste gedruckt.
    let automatic = everywhere && !has_body;
    let mut settings = Map::new();
    if !targets.is_empty() || everywhere {
        settings.insert("support_material".into(), json!(if automatic { "everywhere" } else { "enforcers_only" }));
    }
    let mut branched = false;
    if !targets.is_empty() {
        let wanted = if item.data.settings.build == "process" {
            get("support_material_style").and_then(Value::as_str).unwrap_or("snug")
        } else {
            "snug"
        };
        let style = if has_body && wanted == "organic" { "snug" } else { wanted };
        branched = style == "organic";
        settings.insert("support_material_style".into(), json!(style));
        if !automatic {
            // Ohne automatische Suche bestimmt die Schwelle nur noch den seitlichen Beschnitt des Kontakts.
            // Mit 89 Grad bleibt auch der schmale Kontakt an steilen Schraegen stehen.
            settings.insert("support_material_threshold".into(), json!(89));
            settings.insert("support_material_buildplate_only".into(), json!(false));
        }
        if layers <= 0.0 {
            settings.insert("support_material_interface_layers".into(), json!(2));
        }
        // Der breite Fuss der ersten Schicht liefe in die Aeste daneben.
        if has_body {
            settings.insert("support_material_first_layer_expansion".into(), json!(0));
        }
    }

    // Eigene Einstellungen gelten auch fuer Stuetzen, die Prusa selbst druckt.
    if !targets.is_empty() || everywhere {
        settings.extend(super::overrides::forwarded(resolved));
    }

    let mut notes: Vec<String> = Vec::new();
    if automatic {
        notes.push("zusätzlich stützt der Prozess automatisch, weil dort Stützen überall eingeschaltet sind".into());
    } else if everywhere {
        notes.push("automatische Prusa-Stützen sind für dieses Modell aus, sie würden die eigenen Formen kreuzen".into());
    }
    if let Some(reason) = plan.reason {
        notes.push(reason.into());
    } else if plan.fallback > 0 {
        notes.push(format!("{} Stellen ohne freien Weg werden als Pfeiler gestützt", plan.fallback));
    }
    let formed = |p: &super::types::Support| p.mixed == Some(true) && matches!(p.style(), Some("gusset" | "fan"));
    let chosen = item.data.all().iter().filter(|p| formed(p)).count();
    let kept = plan.routes.iter().filter(|route| formed(&route.support) && !route.as_tree).count();
    if chosen > kept {
        notes.push(format!("{} von {chosen} Knotenblechen/Fächern aus „Gemischt“ hat die Bewertung durch Baum oder Säule ersetzt", chosen - kept));
    }
    if plan.substituted > 0 {
        notes.push(format!("{} Fächer/Knotenbleche ohne passende Gruppe oder Wand werden als einzelne, möglichst gerade Stütze gedruckt", plan.substituted));
    }
    if plan.skipped > 0 {
        notes.push(format!("{} Stellen erreichen das Druckbett nicht und bleiben ohne Stütze", plan.skipped));
    }
    if gap == 0.0 && tools < 2 {
        notes.push("Kontaktabstand 0 verschmilzt Stützen und Bauteil bei nur einem Material".into());
    }

    let bottom_gap = plain(get("support_material_bottom_contact_distance")).filter(|g| *g != 0.0).unwrap_or(gap);
    let raft = plain(get("raft_layers")).unwrap_or(0.0) > 0.0;
    let world = world_of(item);
    let undersides = generate::undersides(&world, &plan.native, &item.data.settings);
    let mut checks: Vec<Check> = targets
        .into_iter()
        .zip(undersides)
        .map(|(target, underside)| Check::Pillar {
            underside,
            x: target.x,
            y: target.y,
            surface: target.surface,
            spacing: target.spacing,
            low: target.low,
            high: target.high,
            bottom: target.bottom,
            gap,
            bottom_gap,
            layer: thickest,
            raft,
            branched,
        })
        .collect();

    let mut body = None;
    let mut contact = None;
    if has_body && get("support_material_interface_pattern").and_then(Value::as_str) == Some("concentric") {
        notes.push("Kontaktmuster „konzentrisch“: die eigenen Stützen drucken ihre Kontaktschicht als Linien".into());
    }
    if has_body {
        let mut parts = Vec::new();
        // Kontaktquader haben keine Wand; in einer sehr duennen Saeule wuerden sie deren einzige Wandschleife ersetzen.
        let thin = thin_pillars(&plan.branches, plan.env.line_width);
        let pads = carve(&plan.pads, &thin);
        let strips = carve(&plan.strips, &thin);
        if !pads.is_empty() {
            // Als zweites Volumen gewinnt die Kontaktlage dort, wo sie den Ast ueberlappt.
            let (vertices, triangles) = listed(&boxes_mesh(&pads));
            parts.push(project::Volume { kind: project::VolumeKind::ModelPart, vertices, triangles, settings: with_interface_tool(contact_settings(resolved, plan), resolved) });
        }
        let merged = merged_solids(&plan.solids);
        if !merged.is_empty() {
            // Zusammengewachsene Kopfstuecke umschliessen sonst einen Hohlraum, ueber den die dichte Kontaktlage schwebt.
            // Nur ein Modifikator: die Stuetzwaende bleiben, allein die Fuellung wird dicht.
            let (vertices, triangles) = listed(&boxes_mesh(&merged));
            let mut full = Map::new();
            full.insert("fill_density".into(), percentage(100.0));
            full.insert("fill_pattern".into(), json!("rectilinear"));
            parts.push(project::Volume { kind: project::VolumeKind::ParameterModifier, vertices, triangles, settings: full });
        }
        if !strips.is_empty() {
            let (vertices, triangles) = listed(&boxes_mesh(&strips));
            let mut full = with_interface_tool(contact_settings(resolved, plan), resolved);
            full.insert("fill_density".into(), percentage(100.0));
            full.insert("fill_pattern".into(), json!("rectilinear"));
            parts.push(project::Volume { kind: project::VolumeKind::ModelPart, vertices, triangles, settings: full });
        }
        if !plan.lines.is_empty() {
            // Jede Kontaktbahn ist so breit wie eine Bahn: eine einzelne Wand, keine Fuellung, keine Decklage.
            let (vertices, triangles) = listed(&boxes_mesh(&plan.lines));
            parts.push(project::Volume { kind: project::VolumeKind::ModelPart, vertices, triangles, settings: with_interface_tool(line_settings(resolved, plan), resolved) });
        }
        if !props.is_empty() {
            let (vertices, triangles) = listed(&boxes_mesh(props));
            parts.push(project::Volume { kind: project::VolumeKind::ModelPart, vertices, triangles, settings: with_interface_tool(line_settings(resolved, plan), resolved) });
        }
        if !trims.is_empty() {
            // Wirkt nur auf diesen Stützkörper, nie auf das Bauteil.
            let (vertices, triangles) = listed(&boxes_mesh(trims));
            parts.push(project::Volume { kind: project::VolumeKind::NegativeVolume, vertices, triangles, settings: Map::new() });
        }
        let mut object_settings = model.settings.clone();
        object_settings.extend(body_settings(resolved));
        // Das volle Netz entsteht erst hier, bei der Übergabe an die Engine.
        let body_mesh = plan.body_mesh();
        let main = if !body_mesh.is_empty() { body_mesh } else if !plan.pads.is_empty() { boxes_mesh(&plan.pads) } else if !plan.strips.is_empty() { boxes_mesh(&plan.strips) } else { boxes_mesh(&plan.lines) };
        let (vertices, triangles) = listed(&main);
        body = Some(project::Model {
            id: None,
            path: String::new(),
            inline: Some(project::Inline { vertices, triangles }),
            name: format!("Simpliy-Stuetze {}", item.input.id),
            matrix: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0],
            signature: None,
            paint: project::Paint::default(),
            volumes: parts,
            ranges: model.ranges.iter().map(project::Range::height_only).collect(),
            settings: object_settings,
            contact: None,
        });
        // Genau die Quader, die oben als Kontaktvolumen an die Engine gehen.
        let wanted_bottom = layers > 0.0 || plain(get("support_material_bottom_interface_layers")).is_some_and(|v| v > 0.0);
        contact = Some(ContactGeometry {
            top: layers,
            bottom: if wanted_bottom { plan.env.bottom_layers } else { 0.0 },
            heads: plan.pads.iter().chain(&plan.strips).chain(&plan.lines).copied().collect(),
            feet: plan.group_feet.clone(),
        });
        let undersides = generate::undersides(&world, plan.routes.iter().map(|route| &route.support), &item.data.settings);
        checks.extend(body_checks(plan, undersides));
    }
    Ok(Made { volumes, settings, checks, notes, body, contact })
}

fn listed(mesh: &Triangles) -> (Vec<[f32; 3]>, Vec<[u32; 3]>) {
    (
        mesh.vertices.chunks_exact(3).map(|v| [v[0], v[1], v[2]]).collect(),
        mesh.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]]).collect(),
    )
}

struct Target {
    x: f64,
    y: f64,
    surface: f64,
    bottom: f64,
    spacing: f64,
    low: f64,
    high: f64,
}

fn enforcers(item: &Item, plan: &ModelPlan, layer: f64) -> Result<(Vec<project::Volume>, Vec<Target>), String> {
    if plan.native.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let settings = &item.data.settings;
    let margin = 2.0 * layer;
    let ceilings = generate::ceilings(&world_of(item), &plan.native, settings);
    let targets: Vec<Target> = plan
        .native
        .iter()
        .zip(ceilings)
        .map(|(p, (low, high))| Target { x: p.x, y: p.y, surface: p.surface_z, bottom: p.bottom_z, spacing: p.width(settings.spacing), low, high })
        .collect();
    let boxes = targets
        .iter()
        .map(|t| Pillar {
            x: t.x,
            y: t.y,
            // Etwas breiter als das Raster, damit zwischen Nachbarn keine Naht bleibt.
            width: 2.0 * (t.spacing / 2.0 + 0.01),
            low: (t.bottom + 0.01).max(t.low - margin),
            high: t.high + margin,
        })
        .collect();
    let place = item.input.placed();
    let back = place.inverse().ok_or("Modelltransformation ist nicht invertierbar.")?;
    let mirrored = place.determinant() < 0.0;
    let volumes = separated(boxes)
        .iter()
        .map(|group| {
            let (world, mut triangles) = listed(&pillar_mesh(group));
            let vertices = world.iter().map(|v| back.apply(v.map(f64::from)).map(|c| c as f32)).collect();
            if mirrored {
                triangles.iter_mut().for_each(|t| t.swap(1, 2));
            }
            project::Volume { kind: project::VolumeKind::SupportEnforcer, vertices, triangles, settings: Map::new() }
        })
        .collect();
    Ok((volumes, targets))
}

/// Beruehrende Schalen in einem Netz schneidet die Engine mehrdeutig, deshalb getrennte Koerper.
fn separated(boxes: Vec<Pillar>) -> Vec<Vec<Pillar>> {
    let apart = |a: &Pillar, b: &Pillar| {
        let reach = a.width / 2.0 + b.width / 2.0 + 0.01;
        (a.x - b.x).abs() > reach || (a.y - b.y).abs() > reach || a.low > b.high + 0.01 || b.low > a.high + 0.01
    };
    let mut groups: Vec<Vec<Pillar>> = Vec::new();
    for item in boxes {
        match groups.iter().position(|group| group.iter().all(|other| apart(&item, other))) {
            Some(at) => groups[at].push(item),
            None => groups.push(vec![item]),
        }
    }
    groups
}

/// So viele Schutzkörper sind höchstens erlaubt (jeder wird für die Engine ein Volumenkörper).
const MAX_BLOCKERS: usize = 2000;
/// Schutzbereiche reichen nur bis knapp über die eigene Stützoberkante (Kontaktlage und Abstand der nativen Stützen).
/// Darüber liegende Überhänge müssen weiter nativ gestützt werden können.
const BLOCKER_ABOVE: f64 = 2.0;
/// Seitlicher Sicherheitsabstand eines Schutzkörpers um einen Ast.
const BLOCKER_SIDE: f64 = 3.0;

/// Schutzkörper für Äste (Punkte x, y, z, Radius) und Kontaktflächen (x, y, Breite, Oberkante). `None`: zu viele, es wird
/// dann ohne Schutzbereiche gearbeitet und das Ergebnis nach dem Slicen geprüft.
fn blocker_boxes(branches: &[Vec<[f64; 4]>], pads: &[(f64, f64, f64, f64)]) -> Option<Vec<Pillar>> {
    let widest = |a: [f64; 4], b: [f64; 4]| 2.0 * (a[3].max(b[3]) + BLOCKER_SIDE);
    // Stückelung: 2 mm. Reicht das Limit nicht, werden die Stücke länger (höchstens 3/4 der Breite, damit keine Lücken entstehen).
    let narrowest = branches.iter().flat_map(|branch| branch.windows(2)).map(|pair| widest(pair[0], pair[1])).fold(f64::INFINITY, f64::min);
    let room = MAX_BLOCKERS.saturating_sub(pads.len());
    let count = |piece: f64| -> usize {
        branches.iter().flat_map(|branch| branch.windows(2)).map(|pair| ((pair[1][0] - pair[0][0]).hypot(pair[1][1] - pair[0][1]) / piece).ceil().max(1.0) as usize).sum()
    };
    let mut piece = 2.0f64;
    while count(piece) > room {
        piece *= 1.25;
        if piece > 0.75 * narrowest { return None; }
    }
    let mut boxes = Vec::new();
    for branch in branches {
        for pair in branch.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            let pieces = ((b[0] - a[0]).hypot(b[1] - a[1]) / piece).ceil().max(1.0) as usize;
            if boxes.len() + pieces + pads.len() > MAX_BLOCKERS { return None; }
            let high = a[2].max(b[2]) + BLOCKER_ABOVE;
            for i in 0..pieces {
                let t = (i as f64 + 0.5) / pieces as f64;
                boxes.push(Pillar { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, width: widest(a, b), low: 0.0, high });
            }
        }
    }
    // Contact pads can extend beyond the thin branch itself.
    for &(x, y, width, top) in pads {
        if boxes.len() >= MAX_BLOCKERS { return None; }
        boxes.push(Pillar { x, y, width, low: 0.0, high: top + BLOCKER_ABOVE });
    }
    (!boxes.is_empty()).then_some(boxes)
}

/// Project protected support footprints upward: native automatic contacts must stay away
/// from our separate bodies. A G-code collision/floating check still decides acceptance.
fn automatic_blockers(item: &Item, plan: &ModelPlan) -> Option<Vec<project::Volume>> {
    let pads: Vec<(f64, f64, f64, f64)> = plan.routes.iter()
        .map(|route| (route.support.x, route.support.y, route.support.width(item.data.settings.spacing).max(2.0) + 6.0, route.support.surface_z))
        .collect();
    let boxes = blocker_boxes(&plan.branches, &pads)?;
    let affine=item.input.placed();let back=affine.inverse()?;let mirrored=affine.determinant()<0.0;
    Some(separated(boxes).iter().map(|group| {
        let (world,mut triangles)=listed(&pillar_mesh(group));
        let vertices=world.iter().map(|v|back.apply(v.map(f64::from)).map(|c|c as f32)).collect();
        if mirrored { triangles.iter_mut().for_each(|t|t.swap(1,2)); }
        project::Volume { kind:project::VolumeKind::SupportBlocker,vertices,triangles,settings:Map::new() }
    }).collect())
}

fn percentage(value: f64) -> Value {
    json!({"value": value, "is_percent": true})
}

fn length(value: f64) -> Value {
    json!({"value": value, "is_percent": false})
}

fn support_speed(resolved: &Map<String, Value>) -> (f64, f64) {
    let base = plain(resolved.get("support_material_speed")).unwrap_or(0.0);
    let contact = absolute(resolved.get("support_material_interface_speed"), base);
    (base, if contact != 0.0 { contact } else { base })
}

/// Wie Prusas organische Stuetzen: eine Wand, hohl, Stuetzen-Tempo.
/// Die Kontaktlage ist ein eigenes Volumen. Deckel im hohlen Ast wuerden nur in der Luft haengen.
/// Kontakt-Extruder (support_material_interface_extruder): Kontaktbahnen und -polster, z. B. loesliches Material.
fn with_interface_tool(mut settings: Map<String, Value>, resolved: &Map<String, Value>) -> Map<String, Value> {
    let tool = plain(resolved.get("support_material_interface_extruder")).unwrap_or(0.0) as i64;
    if tool > 0 {
        for key in ["extruder", "perimeter_extruder", "infill_extruder", "solid_infill_extruder"] {
            settings.insert(key.into(), json!(tool));
        }
    }
    settings
}

fn line_settings(resolved: &Map<String, Value>, plan: &ModelPlan) -> Map<String, Value> {
    let width = plan.env.line_width;
    let (_, contact) = support_speed(resolved);
    [
        ("perimeters", json!(1)),
        ("perimeter_generator", json!("arachne")),
        ("fill_density", percentage(0.0)),
        ("top_solid_layers", json!(0)),
        ("bottom_solid_layers", json!(0)),
        ("thin_walls", json!(true)),
        ("perimeter_extrusion_width", length(width)),
        ("external_perimeter_extrusion_width", length(width)),
        ("perimeter_speed", json!(contact)),
        ("external_perimeter_speed", length(contact)),
        ("small_perimeter_speed", length(contact)),
    ]
    .into_iter()
    .map(|(key, value)| (key.to_owned(), value))
    .collect()
}

fn body_settings(resolved: &Map<String, Value>) -> Map<String, Value> {
    let (speed, contact) = support_speed(resolved);
    let wanted = [
        ("support_material", json!("none")),
        ("raft_layers", json!(0)),
        ("perimeters", json!(1)),
        ("fill_density", percentage(0.0)),
        ("top_solid_layers", json!(0)),
        ("bottom_solid_layers", json!(1)),
        ("top_solid_min_thickness", json!(0)),
        ("bottom_solid_min_thickness", json!(0)),
        ("ensure_vertical_shell_thickness", json!("disabled")),
        ("perimeter_generator", json!("classic")),
        ("thin_walls", json!(false)),
        ("gap_fill_enabled", json!(false)),
        ("extra_perimeters", json!(false)),
        ("extra_perimeters_on_overhangs", json!(false)),
        ("overhangs", json!(false)),
        ("enable_dynamic_overhang_speeds", json!(false)),
        ("perimeter_speed", json!(speed)),
        ("external_perimeter_speed", length(speed)),
        ("small_perimeter_speed", length(speed)),
        ("bridge_speed", json!(speed)),
        ("solid_infill_speed", length(contact)),
        ("top_solid_infill_speed", length(contact)),
        ("fuzzy_skin", json!("none")),
        ("ironing", json!(false)),
        ("xy_size_compensation", json!(0)),
        ("elefant_foot_compensation", json!(0)),
        ("brim_type", json!("no_brim")),
        ("seam_position", json!("nearest")),
        ("external_perimeters_first", json!(false)),
        ("top_fill_pattern", json!("rectilinear")),
    ];
    let mut out: Map<String, Value> = wanted.into_iter().map(|(key, value)| (key.to_owned(), value)).collect();
    // Eigene Einstellungen: mehr Waende und optionale Fuellung der Stuetzkoerper.
    let walls = plain(resolved.get(super::overrides::BODY_WALLS)).unwrap_or(1.0).clamp(1.0, 4.0);
    out.insert("perimeters".into(), json!(walls as i64));
    let infill = plain(resolved.get(super::overrides::BODY_INFILL)).unwrap_or(0.0).clamp(0.0, 100.0);
    if infill > 0.0 {
        out.insert("fill_density".into(), percentage(infill));
        if let Some(pattern) = resolved.get(super::overrides::BODY_PATTERN).and_then(Value::as_str) {
            out.insert("fill_pattern".into(), json!(pattern));
        }
    }
    let width = resolved.get("support_material_extrusion_width");
    let amount = plain(width).unwrap_or(0.0);
    if amount > 0.0 {
        let value = if is_percent(width) { percentage(amount) } else { length(amount) };
        out.insert("perimeter_extrusion_width".into(), value.clone());
        out.insert("external_perimeter_extrusion_width".into(), value);
    }
    let tool = plain(resolved.get("support_material_extruder")).unwrap_or(0.0) as i64;
    if tool > 0 {
        for key in ["extruder", "perimeter_extruder", "infill_extruder", "solid_infill_extruder"] {
            out.insert(key.into(), json!(tool));
        }
    }
    out
}

/// Wie Prusas "Support material interface": Linien ohne Wand, quer zur Stuetze, Abstand aus dem Prozess.
/// Stammquader, die einen anderen Quader (anderer Kopf) in allen drei Achsen durchdringen.
pub(super) fn merged_solids(solids: &[[f64; 6]]) -> Vec<[f64; 6]> {
    const EPS: f64 = 1e-6;
    const CELL: f64 = 4.0;
    let key = |v: f64| (v / CELL).floor() as i32;
    let mut grid: std::collections::HashMap<(i32, i32), Vec<usize>> = std::collections::HashMap::new();
    for (i, b) in solids.iter().enumerate() {
        for x in key(b[0])..=key(b[3]) {
            for y in key(b[1])..=key(b[4]) {
                grid.entry((x, y)).or_default().push(i);
            }
        }
    }
    let mut hit = vec![false; solids.len()];
    for list in grid.values() {
        for (n, &i) in list.iter().enumerate() {
            for &j in &list[n + 1..] {
                let (a, b) = (&solids[i], &solids[j]);
                if (0..3).all(|k| a[k] < b[k + 3] - EPS && b[k] < a[k + 3] - EPS) {
                    hit[i] = true;
                    hit[j] = true;
                }
            }
        }
    }
    solids.iter().zip(hit).filter_map(|(b, h)| h.then_some(*b)).collect()
}

/// Huellquader senkrechter Aststuecke, die so duenn sind, dass sie nur aus einer Wandschleife bestehen.
fn thin_pillars(branches: &[Vec<[f64; 4]>], line_width: f64) -> Vec<[f64; 6]> {
    let limit = 1.25 * line_width;
    branches
        .iter()
        .flat_map(|b| b.windows(2))
        .filter(|w| w[0][3].max(w[1][3]) < limit && (w[0][0] - w[1][0]).hypot(w[0][1] - w[1][1]) < 1e-6)
        .map(|w| {
            let (a, b) = (w[0], w[1]);
            let r = a[3].max(b[3]);
            [a[0] - r, a[1] - r, a[2].min(b[2]), a[0] + r, a[1] + r, a[2].max(b[2])]
        })
        .collect()
}

/// Schneidet die Quader `cutters` aus `boxes` heraus.
pub(super) fn carve(boxes: &[[f64; 6]], cutters: &[[f64; 6]]) -> Vec<[f64; 6]> {
    const EPS: f64 = 1e-6;
    const CELL: f64 = 4.0;
    let key = |v: f64| (v / CELL).floor() as i32;
    let mut grid: std::collections::HashMap<(i32, i32), Vec<usize>> = std::collections::HashMap::new();
    for (i, c) in cutters.iter().enumerate() {
        for x in key(c[0])..=key(c[3]) {
            for y in key(c[1])..=key(c[4]) {
                grid.entry((x, y)).or_default().push(i);
            }
        }
    }
    let mut out = Vec::with_capacity(boxes.len());
    for b in boxes {
        let mut near: Vec<usize> = (key(b[0])..=key(b[3])).flat_map(|x| (key(b[1])..=key(b[4])).map(move |y| (x, y))).filter_map(|k| grid.get(&k)).flatten().copied().collect();
        near.sort_unstable();
        near.dedup();
        let mut parts = vec![*b];
        for c in near.into_iter().map(|i| &cutters[i]) {
            let mut next = Vec::with_capacity(parts.len());
            for mut p in parts {
                if !(0..3).all(|k| p[k] < c[k + 3] - EPS && c[k] < p[k + 3] - EPS) {
                    next.push(p);
                    continue;
                }
                for k in 0..3 {
                    if p[k] < c[k] - EPS {
                        let mut low = p;
                        low[k + 3] = c[k];
                        next.push(low);
                        p[k] = c[k];
                    }
                    if p[k + 3] > c[k + 3] + EPS {
                        let mut high = p;
                        high[k] = c[k + 3];
                        next.push(high);
                        p[k + 3] = c[k + 3];
                    }
                }
            }
            parts = next;
        }
        out.append(&mut parts);
    }
    out
}

fn contact_settings(resolved: &Map<String, Value>, plan: &ModelPlan) -> Map<String, Value> {
    let width = plan.env.line_width;
    let spacing = width - plan.env.layer * (1.0 - PI / 4.0);
    let density = (spacing / (spacing + plain(resolved.get("support_material_interface_spacing")).unwrap_or(0.0))).min(1.0);
    let solid = density > 0.95;
    let (_, speed) = support_speed(resolved);
    let angle = plain(resolved.get("support_material_angle")).unwrap_or(0.0) + 90.0;
    let wanted = [
        ("perimeters", json!(0)),
        ("fill_density", percentage(if solid { 100.0 } else { crate::util::round_up(density * 100.0) })),
        ("fill_pattern", json!(if solid { "rectilinear" } else { "alignedrectilinear" })),
        ("fill_angle", json!(if angle >= 360.0 { angle - 360.0 } else { angle })),
        ("top_solid_layers", json!(0)),
        ("bottom_solid_layers", json!(0)),
        ("solid_infill_below_area", json!(0)),
        ("solid_infill_every_layers", json!(0)),
        ("automatic_infill_combination", json!(false)),
        ("infill_every_layers", json!(1)),
        ("infill_anchor", length(0.0)),
        ("infill_anchor_max", length(0.0)),
        ("infill_overlap", length(0.0)),
        ("infill_speed", json!(speed)),
        ("solid_infill_speed", length(speed)),
        ("bridge_speed", json!(speed)),
        ("infill_extrusion_width", length(width)),
        ("solid_infill_extrusion_width", length(width)),
    ];
    wanted.into_iter().map(|(key, value)| (key.to_owned(), value)).collect()
}

/// So viel tiefer als die Haftüberlappung darf eine Bahn durch die Rundung der Engine am Wandschuh reichen (mm).
const ANCHOR_SLACK: f64 = 0.1;

/// Jede Spitze und jeder Ast alle paar Millimeter.
fn body_checks(plan: &ModelPlan, undersides: Vec<Vec<[f64; 3]>>) -> Vec<Check> {
    let layer = plan.env.layer;
    let mut checks: Vec<Check> = plan
        .routes
        .iter()
        .zip(undersides)
        .map(|(route, underside)| Check::Tip {
            underside,
            gap: plan.env.gap,
            bottom_gap: plan.env.bottom_gap,
            x: route.support.x,
            y: route.support.y,
            surface: route.support.surface_z,
            z: route.tip,
            r: route
                .support
                .shape
                .as_ref()
                .and_then(|shape| shape.get("tipWidth"))
                .and_then(super::types::number)
                .filter(|w| *w != 0.0)
                .map_or(0.9, |w| w / 2.0),
            layer,
            width: plan.env.line_width,
            samples: route.samples.clone(),
        })
        .collect();
    // Die gewollten Wandkontakte der Knotenbleche, räumlich eng begrenzt.
    for (_, shoe) in plan::shoes(&plan.routes, &plan.branches, &plan.segment_contacts, plan.env) {
        let width = plan.env.line_width;
        checks.push(Check::Anchor { x: shoe.wall[0], y: shoe.wall[1], z: shoe.wall[2], r: shoe.half_width + width, height: shoe.height, depth: shoe.bond + ANCHOR_SLACK, layer: plan.env.layer });
    }
    // Nachbarn sind die Aeste derselben Stuetzgruppe: Nur sie wachsen in einer Vereinigung ineinander.
    let mut group_of: Vec<std::ops::Range<usize>> = (0..plan.branches.len()).map(|i| i..i + 1).collect();
    for group in plan.groups.iter() {
        for i in group.branches.clone() { group_of[i] = group.branches.clone(); }
    }
    for (index, branch) in plan.branches.iter().enumerate() {
        let mut previous = f64::INFINITY;
        for pair in branch.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            let z = a[2] + (b[2] - a[2]) * 0.5;
            if (previous - z).abs() < 3.0 || z < 2.0 * layer {
                continue;
            }
            previous = z;
            let own = [a[0] + (b[0] - a[0]) * 0.5, a[1] + (b[1] - a[1]) * 0.5, a[3] + (b[3] - a[3]) * 0.5];
            let [x, y, r] = outer_wall(&plan.branches[group_of[index].clone()], own, z);
            checks.push(Check::Branch { x, y, z, r, layer });
        }
    }
    checks
}

/// Welche Wand auf Hoehe `z` wirklich gedruckt wird: Liegt der Ast (`x, y, r`) dort vollstaendig in einem dickeren, hat er keine
/// eigene Wand mehr. Geprueft wird dann die Wand des umschliessenden Astes, die Pruefstelle entfaellt nicht.
fn outer_wall(branches: &[Vec<[f64; 4]>], own: [f64; 3], z: f64) -> [f64; 3] {
    let mut best = own;
    for pair in branches.iter().flat_map(|branch| branch.windows(2)) {
        let (a, b) = (pair[0], pair[1]);
        if a[2] - b[2] < 1e-9 || z > a[2] || z < b[2] { continue; }
        let f = (a[2] - z) / (a[2] - b[2]);
        let [x, y, r] = [0, 1, 3].map(|k| a[k] + (b[k] - a[k]) * f);
        if r > best[2] && (x - own[0]).hypot(y - own[1]) + own[2] <= r + 1e-6 { best = [x, y, r]; }
    }
    best
}

#[cfg(test)]
mod outer_wall_tests {
    use super::outer_wall;

    #[test]
    fn an_enclosed_arm_is_checked_at_the_wall_around_it() {
        let thin = vec![[10.0, 10.0, 12.0, 1.5], [10.0, 10.0, 8.0, 1.5]];
        let thick = vec![[12.0, 10.0, 14.0, 3.0], [10.0, 10.0, 8.0, 3.6]];
        let trees = [thin, thick];
        let wall = outer_wall(&trees, [10.0, 10.0, 1.5], 10.0);
        assert!(wall[2] > 3.0 && wall[0] > 10.0, "{wall:?}");
        // Ragt er heraus oder liegt der dicke Ast auf anderer Hoehe, bleibt die eigene Wand Pruefstelle.
        assert_eq!(outer_wall(&trees, [13.0, 10.0, 1.5], 10.0), [13.0, 10.0, 1.5]);
        assert_eq!(outer_wall(&trees, [10.0, 10.0, 1.5], 7.0), [10.0, 10.0, 1.5]);
    }
}

#[cfg(test)]
mod blocker_tests {
    use super::*;

    fn line(length: f64, z: f64) -> Vec<[f64; 4]> {
        (0..=(length as usize / 10)).map(|i| [i as f64 * 10.0, 0.0, z, 1.0]).collect()
    }

    #[test]
    fn blockers_stop_just_above_the_support_instead_of_one_kilometre() {
        let boxes = blocker_boxes(&[line(40.0, 12.0)], &[(0.0, 0.0, 8.0, 15.0)]).unwrap();
        assert!(boxes.iter().all(|b| b.low == 0.0 && b.high <= 15.0 + BLOCKER_ABOVE + 1e-9), "{:?}", boxes.iter().map(|b| b.high).fold(0.0, f64::max));
        assert!(boxes.iter().any(|b| (b.high - (12.0 + BLOCKER_ABOVE)).abs() < 1e-9), "Ast bestimmt seine eigene Höhe");
    }

    #[test]
    fn long_branches_get_longer_pieces_instead_of_giving_up() {
        // 3000 mm Ast: bei 2 mm Stücken wären es 1500 Stücke; mit 600 mm Ast und vielen Kontaktflächen reicht das Limit nicht mehr bei 2 mm.
        let pads: Vec<(f64, f64, f64, f64)> = (0..1000).map(|i| (i as f64 * 7.0, 50.0, 8.0, 10.0)).collect();
        let boxes = blocker_boxes(&[line(3000.0, 5.0)], &pads).expect("früher: bei mehr als 500 Körpern aufgegeben");
        assert!(boxes.len() <= MAX_BLOCKERS);
        // Keine Lücke: Abstand benachbarter Stücke bleibt kleiner als die Breite.
        let mut xs: Vec<f64> = boxes.iter().filter(|b| b.low == 0.0 && (b.y - 0.0).abs() < 1e-9).map(|b| b.x).collect();
        xs.sort_by(f64::total_cmp);
        assert!(xs.windows(2).all(|w| w[1] - w[0] <= 8.0 + 1e-9), "Lücke im Schutzbereich");
    }

    #[test]
    fn far_too_many_still_gives_up_so_the_gcode_check_decides() {
        let pads: Vec<(f64, f64, f64, f64)> = (0..3000).map(|i| (i as f64, 0.0, 8.0, 10.0)).collect();
        assert!(blocker_boxes(&[], &pads).is_none());
    }
}

#[cfg(test)]
mod merged_solid_tests {
    use super::{carve, merged_solids};

    #[test]
    fn carving_removes_exactly_the_part_inside_the_pillar() {
        let volume = |boxes: &[[f64; 6]]| boxes.iter().map(|b| (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2])).sum::<f64>();
        let pillar = [0.0, 0.0, 0.0, 1.0, 1.0, 10.0];
        let inside = [0.5, 0.5, 2.0, 0.9, 0.9, 8.0];
        assert!(carve(&[inside], &[pillar]).is_empty(), "ganz in der Saeule: entfaellt");
        let tall = [0.5, 0.5, 8.0, 0.9, 0.9, 12.0];
        assert_eq!(carve(&[tall], &[pillar]), vec![[0.5, 0.5, 10.0, 0.9, 0.9, 12.0]], "ueber der Saeule bleibt");
        let wide = [-1.0, -1.0, 1.0, 2.0, 2.0, 2.0];
        assert!((volume(&carve(&[wide], &[pillar])) - 8.0).abs() < 1e-9, "9 mm3 minus 1 mm3 Saeule");
        let far = [5.0, 5.0, 0.0, 6.0, 6.0, 1.0];
        assert_eq!(carve(&[far], &[pillar]), vec![far]);
    }

    #[test]
    fn only_penetrating_head_blocks_get_the_full_fill() {
        let a = [0.0, 0.0, 0.0, 2.0, 2.0, 1.5];
        let apart = [10.0, 0.0, 0.0, 12.0, 2.0, 1.5];
        let touching = [2.0, 0.0, 0.0, 4.0, 2.0, 1.5];
        let above = [0.0, 0.0, 1.5, 2.0, 2.0, 3.0];
        assert!(merged_solids(&[a, apart, touching, above]).is_empty(), "getrennte oder nur beruehrende Quader bleiben duenn");
        let overlapping = [1.0, 0.5, 0.5, 3.0, 2.5, 2.0];
        let found = merged_solids(&[a, apart, overlapping]);
        assert_eq!(found, vec![a, overlapping], "durchdringende Quader werden voll gefuellt, der freie nicht");
    }
}

#[cfg(test)]
mod bridge_pad_tests {
    use serde_json::json;

    #[test]
    fn pads_fill_exactly_the_height_lost_to_thick_bridges() {
        let job = |thick: bool, layer: f64| -> crate::project::Job {
            serde_json::from_value(json!({"config": {"configuration": {"print_settings": {"thick_bridges": thick, "layer_height": layer, "support_material_contact_distance": 0.2}}},
                "models": [], "supportPlate": {"bed": {"minX": 0.0, "maxX": 200.0, "minY": 0.0, "maxY": 200.0},
                    "models": [{"id": "a", "path": "a.stl", "signature": "", "rows": [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], "offset": [0.0, 0.0, 0.0],
                        "resolved": {"nozzle_diameter": [0.4]}}]}})).unwrap()
        };
        let weak = [[60.0, 90.0, 34.0]];
        assert_eq!(super::add_bridge_pads(&mut job(false, 0.1), &weak), 0, "ohne dicke Brücken fehlt nichts");
        assert_eq!(super::add_bridge_pads(&mut job(true, 0.4), &weak), 0, "Schicht so hoch wie die Düse: nichts fehlt");
        let mut local = job(true, 0.1);
        assert_eq!(super::add_bridge_pads(&mut local, &weak), 1);
        let block = local.props[0];
        assert!((block[2] - 33.5).abs() < 1e-9 && (block[5] - 33.8).abs() < 1e-9, "{block:?}");
        assert_eq!(local.config["configuration"]["print_settings"]["thick_bridges"], json!(true), "Einstellung bleibt");
        assert_eq!(super::add_bridge_pads(&mut local, &weak), 0, "kein zweites Plättchen");
    }
}
