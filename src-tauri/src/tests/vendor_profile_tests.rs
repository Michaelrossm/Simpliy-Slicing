//! Hersteller-Druckerprofile des Katalogs gegen die echte Engine: Jedes Profil wird mit seinen Skripten und Werten gesliced und der
//! erzeugte G-Code geprüft (ungelöste Platzhalter, Temperaturbefehle, Extrusionsmodus, Bewegungsgrenzen, Werkzeugwechsel).
//!
//! Vorbereitung:  node tools/resolve-catalog.mjs <aufgeloest.json>
//! Aufruf:        SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> SIMPLIY_CATALOG=<aufgeloest.json> [SIMPLIY_ONLY=id] [SIMPLIY_SHOW=1]
//!                cargo test vendor_profiles_real_engine -- --ignored --nocapture
use crate::engine::{neutral_printer, Engine};
use crate::{project, uid};
use serde_json::{json, Value};
use std::fs;

const FIRST_LAYER_TEMPERATURE: i64 = 215;
const TEMPERATURE: i64 = 210;
const BED_TEMPERATURE: i64 = 60;

fn cube() -> Value {
    json!({"vertices": [[0,0,0],[20,0,0],[20,20,0],[0,20,0],[0,0,20],[20,0,20],[20,20,20],[0,20,20]],
        "triangles": [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]})
}

/// Befehlszeile ohne Kommentar.
fn code(line: &str) -> &str {
    line.split(';').next().unwrap_or("").trim()
}

fn param_f64(entry: &Value, key: &str) -> Option<f64> {
    entry["params"][key].as_array().and_then(|a| a.first()).and_then(Value::as_f64)
}

/// Zahl hinter einem Buchstaben, z. B. letter('X', "M201 X500 Y500") = 500.
fn letter(letter: char, line: &str) -> Option<f64> {
    line.split_whitespace().find_map(|w| w.strip_prefix(letter).and_then(|v| v.parse().ok()))
}

/// Prüft den erzeugten G-Code eines Profils. Liefert die Befunde (leer = in Ordnung).
/// `first_temperature`: Starttemperatur je Werkzeug (None: für alle Werkzeuge gleich FIRST_LAYER_TEMPERATURE). Erwartet wird die des Werkzeugs,
/// das die erste Schicht druckt (zuletzt vor dem Druckbeginn angewähltes, sonst 0).
fn check(entry: &Value, text: &str, tools: usize, first_temperature: Option<&dyn Fn(usize) -> i64>) -> Vec<String> {
    let mut found = Vec::new();
    let lines: Vec<&str> = text.lines().collect();
    let first_layer = lines.iter().position(|l| l.starts_with(";LAYER_CHANGE")).unwrap_or(lines.len());
    let head = &lines[..first_layer];

    // 1. ungelöste Platzhalter und Markierungen
    for (n, line) in lines.iter().enumerate() {
        let c = code(line);
        let bracket = c.find('[').is_some_and(|at| c[at + 1..].find(']').is_some_and(|end| c[at + 1..at + 1 + end].chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_')));
        if c.contains('{') || c.contains("@orca:") || (bracket && !c.contains("PARAMS")) {
            found.push(format!("ungelöster Platzhalter in Zeile {}: {}", n + 1, c.chars().take(90).collect::<String>()));
            break;
        }
    }

    // 2. Temperaturbefehle vor dem ersten Layer: Düse und Bett müssen mit den Werten des Materials gesetzt werden
    let sets = |value: i64| head.iter().any(|l| {
        let c = code(l);
        c.split(|ch: char| ch == ' ' || ch == '=' || ch == ',').any(|w| w.strip_prefix('S').unwrap_or(w).parse::<f64>().is_ok_and(|v| (v - value as f64).abs() < 0.01))
    });
    // Mehrere Werkzeuge: Die Engine wählt das Anfangswerkzeug selbst (nicht immer T0, der INDX parkt zuerst T0). Es muss die Starttemperatur
    // mindestens eines der Werkzeuge gesetzt werden, die vor dem ersten Druck angewählt werden.
    let first_print = lines.iter().position(|l| l.strip_prefix(";TYPE:").is_some_and(|k| !matches!(k.trim(), "Custom" | "Wipe tower"))).unwrap_or(lines.len());
    let mut selected: Vec<usize> = lines[..first_print].iter().filter_map(|l| tool_number(code(l))).collect();
    selected.sort_unstable();
    selected.dedup();
    if selected.is_empty() { selected.push(0); }
    let wanted: Vec<i64> = selected.iter().map(|&tool| first_temperature.map_or(FIRST_LAYER_TEMPERATURE, |f| f(tool))).collect();
    if !wanted.iter().any(|&v| sets(v)) { found.push(format!("keine Düsentemperatur {wanted:?} der angewählten Werkzeuge {selected:?} wird vor dem Druck gesetzt")); }
    if !sets(BED_TEMPERATURE) { found.push(format!("Betttemperatur {BED_TEMPERATURE} wird vor dem Druck nicht gesetzt")); }

    // 3. Extrusionsmodus beim Druckbeginn muss der Einstellung entsprechen
    let relative = entry["params"]["use_relative_e_distances"].as_bool().unwrap_or(false);
    match head.iter().rev().map(|l| code(l)).find(|c| matches!(c.split_whitespace().next(), Some("M82" | "M83"))) {
        Some(c) if c.starts_with("M83") == relative => {}
        Some(c) => found.push(format!("Extrusionsmodus beim Druckbeginn {c}, Einstellung {}", if relative { "relativ" } else { "absolut" })),
        None => found.push("kein M82/M83 vor dem Druckbeginn".to_owned()),
    }
    // Bei relativer Extrusion dürfen die E-Werte der Druckbewegungen nicht anwachsen (Zeichen für absolute Werte). Einzelne große Werte
    // sind Spül- oder Einzugsbewegungen der Herstellerskripte; erst mehrere stehen für einen falschen Modus.
    if relative {
        // Reinigungsturm und eigener Code (Spülen) bleiben außen vor: Dort sind große E-Werte gewollt.
        let mut kind = "";
        let mut big: Vec<&str> = Vec::new();
        for line in &lines[first_layer..] {
            if let Some(t) = line.strip_prefix(";TYPE:") { kind = t.trim(); }
            let c = code(line);
            if kind != "Wipe tower" && kind != "Custom" && c.starts_with("G1") && (c.contains(" X") || c.contains(" Y")) && letter('E', c).is_some_and(|e| e > 10.0) { big.push(c); }
        }
        if big.len() >= 3 { found.push(format!("relative Extrusion, aber {} Druckbewegungen mit großem E-Wert (absoluter Druck?): {}", big.len(), big[0])); }
    }

    // 4. Bewegungsgrenzen: Werden die Grenzen des Profils in den G-Code geschrieben, müssen sie mit dem Hersteller übereinstimmen
    let emit = entry["params"]["machine_limits_usage"].as_str() == Some("emit_to_gcode");
    let m201 = lines.iter().map(|l| code(l)).find(|c| c.starts_with("M201"));
    let m203 = lines.iter().map(|l| code(l)).find(|c| c.starts_with("M203"));
    if emit {
        match (m201, param_f64(entry, "machine_max_acceleration_x"), param_f64(entry, "machine_max_acceleration_y")) {
            (Some(c), Some(ax), Some(ay)) => {
                if letter('X', c) != Some(ax) || letter('Y', c) != Some(ay) { found.push(format!("Beschleunigungsgrenzen im G-Code ({c}) weichen vom Hersteller ({ax}/{ay}) ab")); }
            }
            (None, ..) => found.push("Maschinengrenzen sollen in den G-Code, M201 fehlt".to_owned()),
            _ => {}
        }
        match (m203, param_f64(entry, "machine_max_feedrate_x")) {
            (Some(c), Some(fx)) => { if letter('X', c) != Some(fx) { found.push(format!("Geschwindigkeitsgrenze im G-Code ({c}) weicht vom Hersteller ({fx}) ab")); } }
            (None, _) => found.push("Maschinengrenzen sollen in den G-Code, M203 fehlt".to_owned()),
            _ => {}
        }
    } else if m201.is_some() || m203.is_some() {
        found.push("Maschinengrenzen stehen im G-Code, obwohl das Hersteller-Profil sie nicht schreibt".to_owned());
    }

    // 5. Werkzeugwechsel bei Mehrwerkzeug-Druckern
    if tools > 1 {
        // „T1“ oder „T1 S1 L0 D0“ (Prusa XL): Werkzeugnummer mit oder ohne Parameter
        let tool_of = |c: &str| -> Option<u32> { let rest = c.strip_prefix('T')?; let digits: String = rest.chars().take_while(char::is_ascii_digit).collect(); (!digits.is_empty() && rest[digits.len()..].chars().next().map_or(true, |ch| ch == ' ')).then(|| digits.parse().ok()).flatten() };
        let changes = lines.iter().map(|l| code(l)).filter_map(tool_of).count();
        let to_second = lines.iter().map(|l| code(l)).filter_map(tool_of).any(|t| t == 1);
        if changes == 0 || !to_second { found.push("kein Werkzeugwechsel auf T1 im G-Code".to_owned()); }
        // Der Werkzeugwechsel-Code des Herstellers muss im G-Code stehen: eine feste Zeile aus dem Skript wird gesucht. Skripte mit
        // Bedingungen ({if …}) laufen je nach Einstellung nicht immer und werden hier nicht geprüft.
        let script = entry["scripts"]["toolchange_gcode"].as_str().unwrap_or("");
        let fixed = |c: &&str| c.len() > 3 && c.chars().next().is_some_and(|ch| ch.is_ascii_uppercase()) && !c.contains(['{', '[', '"', '=', '+']) && !c.starts_with('T') && !c.starts_with("G9");
        if !script.contains("{if") {
            if let Some(sample) = script.lines().map(code).find(fixed) {
                if !lines.iter().skip(first_layer).any(|l| code(l) == sample) { found.push(format!("Werkzeugwechsel-Code des Herstellers fehlt im G-Code (gesucht: {sample})")); }
            }
        }
    }
    found
}

/// Konfiguration der Engine aus einem Katalogeintrag: Skripte, Maschinenwerte, Bettform, Düsen und Versätze wie im Katalog.
fn profile_config(engine: &Engine, entry: &Value, tools: usize) -> Value {
        let preset = json!({"printer": neutral_printer(tools), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
        let mut config = engine.base_config(&preset).unwrap();
        config["configuration"]["print_settings"]["layer_height"] = json!(0.2);
        config["configuration"]["print_settings"]["support_material"] = json!("none");
        for (key, value) in [("first_layer_temperature", FIRST_LAYER_TEMPERATURE), ("temperature", TEMPERATURE), ("first_layer_bed_temperature", BED_TEMPERATURE), ("bed_temperature", BED_TEMPERATURE)] {
            config["configuration"]["filament_settings"][key] = json!(vec![value; tools]);
        }
        let printer = &mut config["configuration"]["printer_settings"];
        printer["binary_gcode"] = json!(false);
        let (x, y) = (entry["x"].as_f64().unwrap(), entry["y"].as_f64().unwrap());
        printer["bed_shape"] = entry.get("shape").cloned().unwrap_or(json!(format!("0x0,{x}x0,{x}x{y},0x{y}")));
        printer["max_print_height"] = entry["z"].clone();
        printer["nozzle_diameter"] = match entry["toolNozzles"].as_array() { Some(list) if list.len() == tools => json!(list), _ => json!(vec![entry["nozzle"].as_f64().unwrap(); tools]) };
        printer["gcode_flavor"] = match entry["flavor"].as_str() {
            Some(flavor) => json!(flavor),
            None => json!(match entry["fw"].as_str() { Some("klipper") => "klipper", Some("reprapfirmware") => "reprapfirmware", _ => "marlin2" }),
        };
        for (key, value) in entry["params"].as_object().into_iter().flatten() { printer[key] = value.clone(); }
        for (key, value) in entry["scripts"].as_object().unwrap() { printer[key] = value.clone(); }
        if tools > 1 && printer["extruder_offset"].as_array().map_or(true, |l| l.len() != tools) {
            printer["extruder_offset"] = json!(vec![json!([0, 0]); tools]);
        }
    config
}

#[test]
#[ignore]
fn vendor_profiles_real_engine() {
    let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
    let path = std::env::var("SIMPLIY_CATALOG").expect("SIMPLIY_CATALOG: aufgelöster Katalog (node tools/resolve-catalog.mjs <datei>)");
    let catalog: Vec<Value> = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    let only = std::env::var("SIMPLIY_ONLY").ok();
    let dir = std::env::temp_dir().join(uid("vendor-profiles"));
    fs::create_dir_all(&dir).unwrap();
    let (mut ok, mut failed) = (0usize, Vec::new());
    for entry in catalog.iter().filter(|e| e["scripts"].is_object() && only.as_ref().map_or(true, |o| e["id"] == json!(o))) {
        let id = entry["id"].as_str().unwrap_or("x").to_owned();
        let tools = entry["tools"].as_u64().unwrap_or(1) as usize;
        let mut config = profile_config(&engine, entry, tools);
        let printer = &mut config["configuration"]["printer_settings"];
        let multi_material = printer["single_extruder_multi_material"].as_bool().unwrap_or(false);
        let mut model = json!({"id": "w", "path": "", "inline": cube(), "name": "w", "signature": null, "matrix": [1,0,0,0,1,0,0,0,1,50.0, 50.0, 0]});
        if tools > 1 {
            model["ranges"] = json!([{"from": 5.0, "to": 10.0, "height": 0.2, "settings": {"perimeter_extruder": 2}}]);
            config["configuration"]["print_settings"]["wipe_tower"] = json!(multi_material);
        }
        let job: project::Job = serde_json::from_value(json!({"config": config, "models": [model]})).unwrap();
        let output = dir.join(format!("{id}.gcode"));
        match engine.slice(&job, &output) {
            Err(e) => failed.push(format!("{id}: Engine: {}", e.lines().collect::<Vec<_>>().join(" | ").chars().take(1500).collect::<String>())),
            Ok(_) => {
                let text = fs::read_to_string(&output).unwrap_or_default();
                let problems = check(entry, &text, tools, None);
                if only.is_some() && std::env::var_os("SIMPLIY_BIG").is_some() {
                    for (n, _l) in text.lines().enumerate().filter(|(_, l)| { let c = code(l); c.starts_with("G1") && letter('E', c).is_some_and(|e| e > 10.0) }).take(4) {
                        let around: Vec<&str> = text.lines().skip(n.saturating_sub(6)).take(9).collect();
                        println!("GROSSER E-WERT Zeile {}:
{}", n + 1, around.join("
"));
                    }
                }
                if only.is_some() && std::env::var_os("SIMPLIY_SHOW").is_some() {
                    let body: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).take(80).collect();
                    println!("--- {id}\n{}", body.join("\n"));
                }
                if problems.is_empty() { ok += 1; } else { failed.push(format!("{id}: {}", problems.join("; "))); }
            }
        }
    }
    let _ = fs::remove_dir_all(&dir);
    println!("Profile: {ok} geprüft ohne Befund, {} mit Befund", failed.len());
    for line in &failed { println!("BEFUND {line}"); }
    assert!(failed.is_empty() || std::env::var_os("SIMPLIY_ALLOW_FAIL").is_some(), "{} Profile mit Befund", failed.len());
}

// ---------- Mehrwerkzeug-Test: alle Werkzeuge, verschiedene Materialien, Wechsel gegen eine eigene Rechnung nach Orca ----------

const TOOL_TEMPERATURE: [i64; 8] = [210, 225, 240, 255, 215, 230, 245, 260];
const TOOL_VOLUMETRIC: [f64; 8] = [8.0, 12.0, 15.0, 20.0, 10.0, 14.0, 16.0, 18.0];
const TOOL_TYPE: [&str; 4] = ["PLA", "PETG", "ABS", "TPU"];
/// Annahme der aufgelösten Markierungen (tools/resolve-catalog.mjs setzt PLA): höchste Düsentemperatur von PLA bei Orca.
const SAMPLE_RANGE_HIGH: f64 = 240.0;

/// Spülvolumen des Druckers (mm³) und Spülfaktor je Werkzeug (%): Die Engine spült im Standard je Paar Volumen × Faktor des neuen Filaments.
/// Werkzeug 0 liegt mit 70 mm³ bewusst unter 100 (Orca hebt jede Spülung auf mindestens 100 mm³).
const PURGING: f64 = 70.0;
const PURGE_MULTIPLIER: [f64; 8] = [100.0, 150.0, 250.0, 400.0, 120.0, 180.0, 220.0, 300.0];

fn pair_volume(previous: usize, next: usize) -> f64 {
    if previous == next { 0.0 } else { PURGING * PURGE_MULTIPLIER[next] / 100.0 }
}

/// Mitschrift eines Werkzeugwechsels im G-Code.
struct Change {
    prev: usize,
    next: usize,
    flush: Vec<f64>,
    rounds: Vec<(usize, usize)>,
    waits: Vec<(f64, f64)>,
}

/// Erwartung nach Orca (GCode.cpp): Spülmenge, Vorschübe, Temperaturen eines Wechsels `previous → next`.
struct Expected {
    flush_length: f64,
    old_feed: i64,
    new_feed: i64,
    old_temp: i64,
    new_temp: i64,
    flush_count: usize,
}

fn expected_change(_n: usize, previous: usize, next: usize) -> Expected {
    let area = std::f64::consts::PI / 4.0 * 1.75 * 1.75;
    let volume = pair_volume(previous, next);
    let purge = if volume < 0.001 { 0.0 } else { volume.max(100.0) };
    let feed = |tool: usize| {
        let f = (60.0 * TOOL_VOLUMETRIC[tool] / area) as i64;
        if f == 0 { 100 } else { f }
    };
    Expected {
        flush_length: purge / area,
        old_feed: feed(previous),
        new_feed: feed(next),
        old_temp: TOOL_TEMPERATURE[previous],
        new_temp: TOOL_TEMPERATURE[next],
        flush_count: ((purge / 135.0).round() as usize).min(4),
    }
}

fn tool_number(c: &str) -> Option<usize> {
    let rest = c.strip_prefix('T')?;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    (!digits.is_empty() && rest[digits.len()..].chars().next().map_or(true, |ch| ch == ' ')).then(|| digits.parse().ok()).flatten()
}

/// Wert einer Zeile der Konfigurationsablage am Ende des G-Codes („; name = wert“).
fn echoed<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let prefix = format!("; {key} = ");
    text.lines().find_map(|l| l.strip_prefix(prefix.as_str()))
}

fn check_multi(entry: &Value, text: &str, n: usize) -> Vec<String> {
    // Die Engine primt am Turm vor der ersten Schicht mit der Betriebstemperatur; Start- und Betriebstemperatur sind hier je Werkzeug gleich
    let first = |tool: usize| TOOL_TEMPERATURE[tool];
    let mut found = check(entry, text, n, Some(&first));
    // Tatsächliche Werkzeuganzahl, Düsen und Versätze müssen in der Konfiguration der Engine stehen
    for key in ["nozzle_diameter", "extruder_offset"] {
        let count = echoed(text, key).map_or(0, |v| v.split(',').count());
        if count != n {
            found.push(format!("{key}: {count} Einträge im G-Code, {n} Werkzeuge erwartet"));
        }
    }
    let used: std::collections::BTreeSet<usize> = text.lines().filter_map(|l| tool_number(code(l))).collect();
    if used != (0..n).collect() {
        found.push(format!("nicht alle Werkzeuge werden angewählt: {used:?} statt 0..{n}"));
    }
    let close = |a: Option<f64>, b: f64| a.is_some_and(|a| (a - b).abs() < 0.02);
    let mut current: Option<usize> = None;
    let mut layer = 0usize;
    // Wartezeit-Kommentare stehen im Skript vor dem Werkzeugwechsel „T…“ und gehören zum folgenden Wechsel
    let mut pre_waits: Vec<(f64, f64)> = Vec::new();
    let mut checked = 0usize;
    // je Wechsel: vorher, nachher, Werte der „;flush_length_k=“-Zeilen, Zähler-Kommentare „; k + rest“ (Durchläufe), Wartezeiten „M400 P<t> ; =<Länge>*300“
    let mut parts: Vec<Change> = Vec::new();
    for line in text.lines() {
        if line.starts_with(";LAYER_CHANGE") {
            layer += 1;
        }
        let c = code(line);
        if c.starts_with("M6211") {
            // Centauri-Art: Menge, Vorschübe und Temperaturen stehen in einer Zeile; Prüfung gegen die Rechnung nach Orca
            let (Some(next), Some(prev)) = (letter('T', c).map(|t| t as usize), current) else { continue };
            if layer <= 1 || next >= n || prev >= n {
                continue;
            }
            let e = expected_change(n, prev, next);
            if !close(letter('L', c), e.flush_length) { found.push(format!("Spülmenge {prev}→{next}: {:?} statt {:.2}", letter('L', c), e.flush_length)); }
            let args = c.split_once(' ').map_or("", |(_, rest)| rest);
            if !close(letter('M', args), e.old_feed as f64) { found.push(format!("Vorschub altes Material {prev}→{next}: {:?} statt {}", letter('M', args), e.old_feed)); }
            if !close(letter('N', c), e.new_feed as f64) { found.push(format!("Vorschub neues Material {prev}→{next}: {:?} statt {}", letter('N', c), e.new_feed)); }
            if !close(letter('Q', c), e.old_temp as f64) { found.push(format!("Temperatur altes Material {prev}→{next}: {:?} statt {}", letter('Q', c), e.old_temp)); }
            if !close(letter('S', c), e.new_temp as f64) { found.push(format!("Temperatur neues Material {prev}→{next}: {:?} statt {}", letter('S', c), e.new_temp)); }
            if !close(letter('R', c), SAMPLE_RANGE_HIGH) { found.push(format!("Höchsttemperatur {prev}→{next}: {:?} statt {SAMPLE_RANGE_HIGH}", letter('R', c))); }
            checked += 1;
        }
        if let Some(t) = tool_number(c) {
            let waits = std::mem::take(&mut pre_waits);
            if let Some(prev) = current {
                if prev != t && layer > 1 {
                    parts.push(Change { prev, next: t, flush: Vec::new(), rounds: Vec::new(), waits });
                }
            }
            current = Some(t);
        }
        if let Some(v) = line.strip_prefix(";flush_length_").and_then(|r| r.split_once('=')).and_then(|(_, v)| v.trim().parse::<f64>().ok()) {
            if let Some(last) = parts.last_mut() {
                last.flush.push(v);
            }
        }
        // Zählerzeile der Durchläufe („; 1 + 2“)
        if let Some((k, rest)) = line.strip_prefix("; ").and_then(|r| r.split_once(" + ")) {
            if let (Ok(k), Ok(rest)) = (k.trim().parse::<usize>(), rest.trim().parse::<usize>()) {
                if let Some(last) = parts.last_mut() { last.rounds.push((k, rest)); }
            }
        }
        // Wartezeit der Spülung („;;; M400 P<t> ; =<Länge>*300“)
        if let Some(rest) = line.strip_prefix(";;; M400 P") {
            if let Some((time, tail)) = rest.split_once(" ; =") {
                if let (Ok(time), Some(length)) = (time.trim().parse::<f64>(), tail.strip_suffix("*300").and_then(|v| v.trim().parse::<f64>().ok())) {
                    pre_waits.push((time, length));
                }
            }
        }
    }
    // Spülmenge in Teilen (Skripte mit „;flush_length_k=“-Zeile, Teile über 1 mm): Anzahl und Summe nach Orca
    for c in parts.iter().filter(|c| c.prev < n && c.next < n) {
        let e = expected_change(n, c.prev, c.next);
        if !c.flush.is_empty() {
            let sum: f64 = c.flush.iter().sum();
            if e.flush_count != c.flush.len() || (sum - e.flush_length).abs() > 0.05 {
                found.push(format!("Spülteile {}→{}: {} Teile mit Summe {sum:.2}, erwartet {} Teile mit Summe {:.2}", c.prev, c.next, c.flush.len(), e.flush_count, e.flush_length));
            }
            checked += 1;
        }
        // Skript mit Durchläufen („loops_ = max(1, int((Länge - 70 + 150) / 150))“, höchstens drei Blöcke)
        if !c.rounds.is_empty() {
            let loops = ((((e.flush_length - 70.0 + 150.0) / 150.0) as i64).max(1)) as usize;
            if c.rounds.len() != loops.min(3) || c.rounds[0] != (1, loops - 1) { found.push(format!("Durchläufe {}→{}: {:?}, erwartet {} (erster Rest {})", c.prev, c.next, c.rounds, loops.min(3), loops - 1)); }
            checked += 1;
        }
        // Skript mit Wartezeit aus der Spülmenge („time_flush_ = int(Länge * 300)“)
        for (time, length) in &c.waits {
            if (length - e.flush_length).abs() > 0.02 || (*time - (e.flush_length * 300.0).floor()).abs() > 1.0 { found.push(format!("Spülzeit {}→{}: P{time} bei Länge {length}, erwartet Länge {:.3} und P{}", c.prev, c.next, e.flush_length, (e.flush_length * 300.0).floor())); }
            checked += 1;
        }
    }
    // Erkannte Spülmarken im Skript, aber nichts verglichen: Der Test hätte nichts geprüft
    let script = entry["scripts"]["toolchange_gcode"].as_str().unwrap_or("");
    let marked = ["M6211", ";flush_length_", "* 300", "{loops_}"].iter().any(|m| script.contains(m));
    if marked && checked == 0 { found.push("Skript mit Spülgrößen, aber kein Wechsel wurde gegen die Rechnung geprüft".to_owned()); }
    if std::env::var_os("SIMPLIY_SHOW").is_some() {
        println!("  geprüfte Wechsel mit Rechenvergleich: {checked}");
    }
    found
}

fn entry_tools(entry: &Value) -> usize {
    entry["tools"].as_u64().unwrap_or(1) as usize
}

/// Auftrag, der alle Werkzeuge mit verschiedenen Materialien nacheinander benutzt.
/// `narrowed`: Eingrenzung über SIMPLIY_MT_NO_TOWER / SIMPLIY_MT_NO_RANGES zulassen.
fn multi_tool_job(engine: &Engine, entry: &Value, n: usize, narrowed: bool) -> project::Job {
    let mut config = profile_config(engine, entry, n);
    let filament = &mut config["configuration"]["filament_settings"];
    filament["first_layer_temperature"] = json!((0..n).map(|i| TOOL_TEMPERATURE[i]).collect::<Vec<_>>());
    filament["temperature"] = json!((0..n).map(|i| TOOL_TEMPERATURE[i]).collect::<Vec<_>>());
    filament["filament_max_volumetric_speed"] = json!((0..n).map(|i| TOOL_VOLUMETRIC[i]).collect::<Vec<_>>());
    filament["filament_type"] = json!((0..n).map(|i| TOOL_TYPE[i % 4]).collect::<Vec<_>>());
    filament["filament_diameter"] = json!(vec![1.75; n]);
    config["configuration"]["printer_settings"]["multimaterial_purging"] = json!(PURGING);
    config["configuration"]["filament_settings"]["filament_purge_multiplier"] = json!((0..n).map(|i| json!({"value": PURGE_MULTIPLIER[i], "is_percent": true})).collect::<Vec<_>>());
    config["configuration"]["print_settings"]["wipe_tower"] = json!(!(narrowed && std::env::var_os("SIMPLIY_MT_NO_TOWER").is_some()));
    // Höhenbereiche: jedes Werkzeug kommt in einem eigenen Bereich dran, auch nach oben und nach unten
    let ranges: Vec<Value> = (0..n)
        .map(|k| json!({"from": 1.0 + 2.0 * k as f64, "to": 3.0 + 2.0 * k as f64, "height": 0.2, "settings": {"perimeter_extruder": k + 1, "infill_extruder": k + 1, "solid_infill_extruder": k + 1}}))
        .collect();
    let ranges = if narrowed && std::env::var_os("SIMPLIY_MT_NO_RANGES").is_some() { Vec::new() } else { ranges };
    let model = json!({"id": "w", "path": "", "inline": cube(), "name": "w", "signature": null, "matrix": [1,0,0,0,1,0,0,0,1,50.0, 50.0, 0], "ranges": ranges});
    serde_json::from_value(json!({"config": config, "models": [model]})).unwrap()
}

/// Bekannter Absturz im unveränderten Prusa-Kern (Core One INDX, 8 Werkzeuge): Simpliy meldet ihn als Fehler, hinterlässt
/// keine Ausgabedatei und slict danach weiter. Der Absturz selbst bleibt in vendor_multi_tool_real_engine sichtbar.
/// SIMPLIY_CRASH_INPUT=<Datei> schreibt die Eingabe zum Nachstellen mit.
#[test]
#[ignore]
fn engine_crash_is_contained_real_engine() {
    let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
    let catalog: Vec<Value> = serde_json::from_str(&fs::read_to_string(std::env::var("SIMPLIY_CATALOG").expect("SIMPLIY_CATALOG fehlt")).unwrap()).unwrap();
    let entry = catalog.iter().find(|e| e["scripts"].is_object() && entry_tools(e) == 8 && e["id"].as_str().is_some_and(|id| id.contains("indx"))).expect("INDX-Profil mit 8 Werkzeugen");
    let dir = std::env::temp_dir().join(uid("engine-absturz"));
    fs::create_dir_all(&dir).unwrap();
    let output = dir.join("acht.gcode");
    let job = multi_tool_job(&engine, entry, 8, false);
    if let Ok(target) = std::env::var("SIMPLIY_CRASH_INPUT") { fs::write(target, serde_json::to_vec_pretty(&job.config).unwrap()).unwrap(); }
    match engine.slice(&job, &output) {
        Err(error) => {
            println!("Engine-Fehler kontrolliert gemeldet: {error}");
            assert!(error.contains("Engine-Exit-Code"), "{error}");
            assert!(!output.exists(), "nach einem Engine-Fehler bleibt keine Ausgabe liegen");
        }
        Ok(_) => println!("Die Engine ist diesmal nicht abgestürzt."),
    }
    engine.slice(&multi_tool_job(&engine, entry, 2, false), &dir.join("zwei.gcode")).expect("nach dem Absturz slict Simpliy weiter");
    let _ = fs::remove_dir_all(&dir);
}

/// Mehrwerkzeug- und Mehrmaterial-Profile: alle Werkzeuge mit verschiedenen Materialien, Wechsel zwischen allen.
/// Aufruf wie vendor_profiles_real_engine (SIMPLIY_ONLY, SIMPLIY_SHOW, SIMPLIY_ALLOW_FAIL gelten ebenso).
#[test]
#[ignore]
fn vendor_multi_tool_real_engine() {
    let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
    let path = std::env::var("SIMPLIY_CATALOG").expect("SIMPLIY_CATALOG fehlt");
    let catalog: Vec<Value> = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    let only = std::env::var("SIMPLIY_ONLY").ok();
    let dir = std::env::temp_dir().join(uid("vendor-multi"));
    fs::create_dir_all(&dir).unwrap();
    let (mut ok, mut failed) = (0usize, Vec::new());
    let wanted = |e: &&Value| e["scripts"].is_object() && (entry_tools(e) > 1 || e["multiSlot"] == json!(true)) && only.as_ref().map_or(true, |o| e["id"] == json!(o));
    for entry in catalog.iter().filter(wanted) {
        let id = entry["id"].as_str().unwrap_or("x").to_owned();
        // Mehrfarbsysteme: die Plätze sind Werkzeuge, hier vier; sonst die Werkzeuge des Profils
        let n = if entry_tools(entry) > 1 { entry_tools(entry) } else { 4 };
        // Eingrenzung von Engine-Abstürzen (nur mit SIMPLIY_ONLY): weniger Werkzeuge, ohne Reinigungsturm, ohne Höhenbereiche
        let n = std::env::var("SIMPLIY_MT_N").ok().and_then(|v| v.parse().ok()).filter(|_| only.is_some()).unwrap_or(n);
        let job = multi_tool_job(&engine, entry, n, only.is_some());
        let output = dir.join(format!("{id}.gcode"));
        match engine.slice(&job, &output) {
            Err(e) => failed.push(format!("{id}: Engine: {}", e.lines().collect::<Vec<_>>().join(" | ").chars().take(1500).collect::<String>())),
            Ok(_) => {
                let text = fs::read_to_string(&output).unwrap_or_default();
                if only.is_some() && std::env::var_os("SIMPLIY_SHOW").is_some() {
                    println!("--- Kopf {id}
{}", text.lines().filter(|l| !l.trim().is_empty() && (l.starts_with("T") || l.starts_with("M104") || l.starts_with("M109") || l.starts_with(";TYPE") || l.starts_with(";LAYER_CHANGE"))).take(30).collect::<Vec<_>>().join("
"));
                    let at = text.lines().position(|l| l.starts_with("M6211") || l.contains("FLUSH_START")).unwrap_or(0);
                    println!("--- {id}\n{}", text.lines().skip(at.saturating_sub(8)).take(60).collect::<Vec<_>>().join("\n"));
                }
                let problems = check_multi(entry, &text, n);
                if problems.is_empty() { ok += 1; } else { failed.push(format!("{id} ({n} Werkzeuge): {}", problems.join("; "))); }
            }
        }
    }
    let _ = fs::remove_dir_all(&dir);
    println!("Mehrwerkzeug-Profile: {ok} ohne Befund, {} mit Befund", failed.len());
    for line in &failed {
        println!("BEFUND {line}");
    }
    assert!(failed.is_empty() || std::env::var_os("SIMPLIY_ALLOW_FAIL").is_some(), "{} Profile mit Befund", failed.len());
}

/// Einzelne Skriptausdrücke gegen die Engine ausprobieren (Entwicklungshilfe). Stücke getrennt durch „;;“.
/// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> SIMPLIY_PROBE_RAW='{ceil(2.2)};;{floor(2.7)}' cargo test engine_probe_expressions -- --ignored --nocapture
#[test]
#[ignore]
fn engine_probe_expressions() {
    let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
    let raw = std::env::var("SIMPLIY_PROBE_RAW").expect("SIMPLIY_PROBE_RAW fehlt");
    let preset = json!({"printer": neutral_printer(1), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
    let mut config = engine.base_config(&preset).unwrap();
    config["configuration"]["printer_settings"]["binary_gcode"] = json!(false);
    config["configuration"]["printer_settings"]["use_relative_e_distances"] = json!(true);
    config["configuration"]["printer_settings"]["layer_gcode"] = json!("G92 E0");
    let model = json!({"id": "w", "path": "", "inline": cube(), "name": "w", "signature": null, "matrix": [1,0,0,0,1,0,0,0,1,50.0, 50.0, 0]});
    let dir = std::env::temp_dir().join(uid("probe"));
    fs::create_dir_all(&dir).unwrap();
    for (i, piece) in raw.split(";;").enumerate() {
        let mut probe = config.clone();
        probe["configuration"]["printer_settings"]["start_gcode"] = json!(format!(";PROBE\n{piece}"));
        let job: project::Job = serde_json::from_value(json!({"config": probe, "models": [model.clone()]})).unwrap();
        let output = dir.join(format!("p{i}.gcode"));
        let shown = match engine.slice(&job, &output) {
            Ok(_) => format!("ok -> {}", fs::read_to_string(&output).unwrap_or_default().lines().skip_while(|l| !l.starts_with(";PROBE")).nth(1).unwrap_or("?")),
            Err(_) => "FEHLER".to_owned(),
        };
        println!("PROBE {:70} {shown}", piece.lines().collect::<Vec<_>>().join(" / "));
    }
    let _ = fs::remove_dir_all(&dir);
}

/// Skriptausdrücke im Werkzeugwechsel-Code ausprobieren (Zwei-Werkzeug-Auftrag, echter Wechsel). Stücke getrennt durch „;;“.
/// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> SIMPLIY_PROBE_TOOLCHANGE='{toolchange_count};;{old_filament_temp}' cargo test engine_probe_toolchange -- --ignored --nocapture
#[test]
#[ignore]
fn engine_probe_toolchange() {
    let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
    let raw = std::env::var("SIMPLIY_PROBE_TOOLCHANGE").expect("SIMPLIY_PROBE_TOOLCHANGE fehlt");
    let tools: usize = std::env::var("SIMPLIY_TOOLS").ok().and_then(|v| v.parse().ok()).unwrap_or(2);
    let preset = json!({"printer": neutral_printer(tools), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
    let mut config = engine.base_config(&preset).unwrap();
    config["configuration"]["printer_settings"]["binary_gcode"] = json!(false);
    config["configuration"]["printer_settings"]["use_relative_e_distances"] = json!(true);
    config["configuration"]["printer_settings"]["layer_gcode"] = json!("G92 E0");
    config["configuration"]["print_settings"]["wipe_tower"] = json!(std::env::var_os("SIMPLIY_NO_TOWER").is_none());
    config["configuration"]["printer_settings"]["extruder_offset"] = json!(vec![json!([0, 0]); tools]);
    config["configuration"]["print_settings"]["support_material"] = json!("none");
    config["configuration"]["print_settings"]["layer_height"] = json!(0.2);
    let mut model = json!({"id": "w", "path": "", "inline": cube(), "name": "w", "signature": null, "matrix": [1,0,0,0,1,0,0,0,1,50.0, 50.0, 0]});
    model["ranges"] = json!([{"from": 5.0, "to": 10.0, "height": 0.2, "settings": {"perimeter_extruder": 2}}]);
    let dir = std::env::temp_dir().join(uid("probe-tc"));
    fs::create_dir_all(&dir).unwrap();
    for (i, piece) in raw.split(";;").enumerate() {
        let mut probe = config.clone();
        probe["configuration"]["printer_settings"]["toolchange_gcode"] = json!(format!(";PROBETC {piece}"));
        let job: project::Job = serde_json::from_value(json!({"config": probe, "models": [model.clone()]})).unwrap();
        let output = dir.join(format!("p{i}.gcode"));
        let shown = match engine.slice(&job, &output) {
            Ok(_) => format!("ok -> {}", fs::read_to_string(&output).unwrap_or_default().lines().find(|l| l.starts_with(";PROBETC")).unwrap_or("(Wechselcode nicht ausgeführt)")),
            Err(e) => format!("FEHLER {}", e.lines().last().unwrap_or("")),
        };
        println!("TC {:60} {shown}", piece);
    }
    let _ = fs::remove_dir_all(&dir);
}
