//! Endkontrolle: die berechneten Werte vor dem Slicen und der fertige G-Code danach.
//! Sie fängt Werte, die nach allen Auto-Konfigurationen nicht druckbar sind (z. B. 80 mm statt 80 %), und G-Code, der nicht zu den
//! berechneten Werten passt. Gemeldet wird nur eindeutig Unmögliches; Geschmacksfragen bleiben dem Nutzer.
use serde_json::Value;
use std::collections::HashMap;

/// Wert aus der Engine-Konfiguration: Zahl und ob Prozent.
fn read(v: &Value) -> Option<(f64, bool)> {
    match v {
        Value::Number(n) => n.as_f64().map(|n| (n, false)),
        Value::Object(o) => Some((o.get("value")?.as_f64()?, o.get("is_percent").and_then(Value::as_bool).unwrap_or(false))),
        Value::String(s) => parse(s),
        Value::Array(a) => a.first().and_then(read),
        _ => None,
    }
}

fn parse(s: &str) -> Option<(f64, bool)> {
    let s = s.trim();
    let (number, percent) = s.strip_suffix('%').map_or((s, false), |n| (n, true));
    number.trim().parse::<f64>().ok().filter(|n| n.is_finite()).map(|n| (n, percent))
}

fn each(v: &Value) -> Vec<(f64, bool)> {
    match v {
        Value::Array(a) => a.iter().filter_map(read).collect(),
        other => read(other).into_iter().collect(),
    }
}

struct Config<'a>(&'a Value);

impl<'a> Config<'a> {
    fn get(&self, key: &str) -> Option<&'a Value> {
        ["print_settings", "printer_settings", "filament_settings"].iter().find_map(|part| self.0["configuration"][part].get(key))
    }
    fn number(&self, key: &str) -> Option<(f64, bool)> {
        self.get(key).and_then(read)
    }
    /// Alle gesendeten Werte eines Schlüssels, auch die je Werkzeug und je Filament.
    fn all(&self, key: &str) -> Vec<(f64, bool)> {
        ["print_settings", "printer_settings", "filament_settings", "toolprint_settings"].iter().filter_map(|part| self.0["configuration"][part].get(key)).flat_map(each).collect()
    }
    /// Wirksame Werte: Bei mehreren Werkzeugen ersetzen die Werte je Werkzeug den Prozesswert, Filamentwerte kommen hinzu.
    fn effective(&self, key: &str) -> Vec<(f64, bool)> {
        let part = |name: &str| self.0["configuration"][name].get(key).map(each).unwrap_or_default();
        let mut values = part("toolprint_settings");
        if values.is_empty() {
            values = self.number(key).into_iter().collect();
        }
        values.extend(part("filament_settings"));
        values
    }
    /// Werte je Werkzeug in Werkzeugreihenfolge (leer ohne Mehrwerkzeug-Werte).
    fn tool_values(&self, key: &str) -> Vec<(f64, bool)> {
        self.0["configuration"]["toolprint_settings"].get(key).map(each).unwrap_or_default()
    }
    fn nozzles(&self) -> Vec<f64> {
        self.get("nozzle_diameter").map(|v| each(v).into_iter().map(|(n, _)| n).filter(|n| *n > 0.0).collect()).unwrap_or_default()
    }
}

const WIDTHS: [&str; 8] = ["extrusion_width", "first_layer_extrusion_width", "perimeter_extrusion_width", "external_perimeter_extrusion_width",
    "infill_extrusion_width", "solid_infill_extrusion_width", "top_infill_extrusion_width", "support_material_extrusion_width"];
const SPEEDS: [&str; 14] = ["perimeter_speed", "external_perimeter_speed", "small_perimeter_speed", "infill_speed", "solid_infill_speed", "top_solid_infill_speed",
    "support_material_speed", "support_material_interface_speed", "gap_fill_speed", "bridge_speed", "first_layer_speed", "travel_speed", "max_print_speed", "first_layer_infill_speed"];
const ACCELERATIONS: [&str; 8] = ["perimeter_acceleration", "external_perimeter_acceleration", "infill_acceleration", "solid_infill_acceleration",
    "top_solid_infill_acceleration", "bridge_acceleration", "first_layer_acceleration", "travel_acceleration"];
/// (Schlüssel, größter sinnvoller Wert in mm)
const LENGTHS: [(&str, f64); 6] = [("support_material_xy_spacing", 15.0), ("support_material_spacing", 50.0), ("support_material_interface_spacing", 20.0),
    ("support_material_contact_distance", 5.0), ("retract_length", 20.0), ("retract_lift", 20.0)];

/// Berechnete Werte vor dem Slicen. Fehlertext nennt alle Verstöße.
pub fn config(config: &Value) -> Result<(), String> {
    let c = Config(config);
    let mut wrong: Vec<String> = Vec::new();
    let nozzles = c.nozzles();
    let (smallest, largest) = (nozzles.iter().copied().fold(f64::INFINITY, f64::min), nozzles.iter().copied().fold(0.0, f64::max));
    if largest > 0.0 {
        for (h, _) in c.all("layer_height") {
            if h < 0.01 || h > smallest + 1e-6 {
                wrong.push(format!("Schichthöhe {h} mm passt nicht zur {smallest}-mm-Düse"));
            }
        }
        for (h, percent) in c.all("first_layer_height") {
            if !percent && (h <= 0.0 || h > largest + 1e-6) {
                wrong.push(format!("Erste Schicht {h} mm passt nicht zur {largest}-mm-Düse"));
            }
        }
        for key in WIDTHS {
            for (w, percent) in c.all(key) {
                let bad = if percent { w != 0.0 && !(40.0..=400.0).contains(&w) } else { w != 0.0 && (w < smallest * 0.4 || w > largest * 4.0) };
                if bad {
                    wrong.push(format!("{key}: {w}{} passt nicht zur Düse", if percent { " %" } else { " mm" }));
                }
            }
        }
    }
    for key in SPEEDS {
        for (n, percent) in c.all(key) {
            if n < 0.0 || (percent && n > 1000.0) || (!percent && n > 2000.0) {
                wrong.push(format!("{key}: {n}{} ist keine mögliche Geschwindigkeit", if percent { " %" } else { " mm/s" }));
            }
        }
    }
    for key in ACCELERATIONS {
        for (n, _) in c.all(key) {
            if !(0.0..=200_000.0).contains(&n) {
                wrong.push(format!("{key}: {n} mm/s² ist keine mögliche Beschleunigung"));
            }
        }
    }
    for (key, most) in LENGTHS {
        for (n, percent) in c.all(key) {
            if !percent && n > most {
                wrong.push(format!("{key}: {n} mm ist zu groß (vermutlich war Prozent gemeint)"));
            }
        }
    }
    for (n, _) in c.all("fill_density") {
        if !(0.0..=100.0).contains(&n) {
            wrong.push(format!("Fülldichte {n} % liegt außerhalb von 0 bis 100 %"));
        }
    }
    for (key, most) in [("temperature", 500.0), ("first_layer_temperature", 500.0), ("bed_temperature", 200.0), ("first_layer_bed_temperature", 200.0)] {
        // alle Konfigurationsbereiche (Prozess, Drucker, Filament, je Werkzeug)
        for (t, _) in c.all(key) {
            if !(0.0..=most).contains(&t) {
                wrong.push(format!("{key}: {t} °C liegt außerhalb von 0 bis {most} °C"));
            }
        }
    }
    if wrong.is_empty() {
        Ok(())
    } else {
        wrong.truncate(8);
        Err(format!("Endkontrolle: Diese berechneten Werte sind nicht druckbar. Bitte Düsenreiter, Offsets und Auto-Konfigurationen prüfen.\n{}", wrong.join("\n")))
    }
}

/// Werte, die die Engine am Ende des G-Codes wiederholt und die mit den berechneten übereinstimmen müssen.
const ECHO: [&str; 12] = ["layer_height", "perimeters", "perimeter_speed", "external_perimeter_speed", "infill_speed", "solid_infill_speed",
    "top_solid_infill_speed", "support_material_speed", "support_material_interface_speed", "support_material_xy_spacing", "bridge_speed", "fill_density"];

/// Der fertige G-Code: Temperaturen, Geschwindigkeiten, Extrusion nur auf der tatsächlichen Druckbettfläche und Übereinstimmung mit den
/// wirksamen Werten. Bewegungen über die gemeinsame Auswertung (G90/G91, M82/M83, G92, Bögen G2/G3).
pub fn gcode(text: &str, config: &Value) -> Result<(), String> {
    use crate::gcode_motion::{code, on_area, word, Motion};
    let c = Config(config);
    let mut wrong: Vec<String> = Vec::new();
    let bed: Vec<[f64; 2]> = c.get("bed_shape").and_then(Value::as_array).map(|a| a.iter().filter_map(|p| Some([p.get(0)?.as_f64()?, p.get(1)?.as_f64()?])).collect()).unwrap_or_default();
    // Mehrwerkzeug-Drucker schreiben um den Düsenversatz verschobene Koordinaten.
    let shift = c.get("extruder_offset").and_then(Value::as_array).map_or(0.0, |a| a.iter().flat_map(|p| p.as_array().into_iter().flatten()).filter_map(Value::as_f64).fold(0.0, |m: f64, v| m.max(v.abs())));
    let margin = shift + 1.0;
    let height = c.number("max_print_height").map(|(h, _)| h).filter(|h| *h > 0.0);
    let mut motion = Motion::default();
    let (mut printing, mut custom) = (false, false);
    let mut echo: HashMap<&str, &str> = HashMap::new();
    let (mut outside, mut hot, mut fast) = (None, None, None);
    for line in text.lines() {
        if let Some(comment) = line.strip_prefix(';') {
            if comment == "LAYER_CHANGE" {
                printing = true;
                custom = false;
            } else if let Some(kind) = comment.strip_prefix("TYPE:") {
                custom = kind.trim() == "Custom";
            } else if let Some((key, value)) = comment.split_once(" = ") {
                let key = key.trim();
                if ECHO.contains(&key) {
                    echo.insert(key, value.trim());
                }
            }
            continue;
        }
        let code = code(line);
        let command = code.split_ascii_whitespace().next().unwrap_or("");
        if matches!(command, "M104" | "M109" | "M568" | "G10") {
            if let Some(t) = word(code, b'S').filter(|t| *t > 500.0) {
                hot.get_or_insert(t);
            }
            continue;
        }
        let Some(m) = motion.step(code) else { continue };
        if let Some(f) = m.feed.filter(|f| *f > 150_000.0) {
            fast.get_or_insert(f);
        }
        if printing && !custom && m.extruded > 0.0 && m.from != m.to {
            let off_bed = if bed.len() < 3 { None } else { m.points().find(|p| p[0].is_finite() && p[1].is_finite() && !on_area(*p, &bed, margin)) };
            let off = off_bed.or_else(|| height.filter(|h| m.z > h + 0.5).map(|_| m.to));
            if let Some(p) = off {
                outside.get_or_insert((p[0], p[1], m.z));
            }
        }
    }
    if let Some((x, y, z)) = outside {
        wrong.push(format!("Material würde außerhalb des Bauraums gefördert (X {x:.1}, Y {y:.1}, Z {z:.1})"));
    }
    if let Some(t) = hot {
        wrong.push(format!("Temperaturbefehl mit {t} °C"));
    }
    if let Some(f) = fast {
        wrong.push(format!("Fahrbefehl mit F{f} (über 2500 mm/s)"));
    }
    let show = |v: (f64, bool)| format!("{}{}", v.0, if v.1 { " %" } else { "" });
    for key in ECHO {
        let wanted = c.effective(key);
        let Some(value) = echo.get(key) else { continue };
        let percent_type = key == "fill_density"; // hier ist Prozent die einzige Einheit
        let same = |w: &(f64, bool), found: &(f64, bool)| (w.0 - found.0).abs() <= 0.011 && (percent_type || w.1 == found.1);
        let found: Vec<(f64, bool)> = value.split(',').filter_map(parse).collect();
        let tools = c.tool_values(key);
        if tools.len() > 1 && found.len() == tools.len() {
            // je Werkzeug eine Zahl: jede muss zum Wert genau dieses Werkzeugs passen (vertauschte Werte sind ein Fehler)
            if let Some(i) = (0..tools.len()).find(|&i| !same(&tools[i], &found[i])) {
                wrong.push(format!("{key}: Werkzeug {} berechnet {}, im G-Code {}", i + 1, show(tools[i]), show(found[i])));
            }
            continue;
        }
        // Jede genannte Zahl muss zu einem wirksamen Wert passen.
        for f in found {
            if !wanted.is_empty() && !wanted.iter().any(|w| same(w, &f)) {
                wrong.push(format!("{key}: berechnet {}, im G-Code {}", wanted.iter().map(|v| show(*v)).collect::<Vec<_>>().join(" / "), show(f)));
                break;
            }
        }
    }
    if wrong.is_empty() {
        Ok(())
    } else {
        wrong.truncate(8);
        Err(format!("Endkontrolle: Der G-Code wurde nicht übernommen.\n{}", wrong.join("\n")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn base(print: Value) -> Value {
        json!({"configuration": {"print_settings": print, "printer_settings": {"nozzle_diameter": [0.4], "bed_shape": [[0, 0], [200, 0], [200, 200], [0, 200]], "max_print_height": 200},
            "filament_settings": {"temperature": [215]}}})
    }

    #[test]
    fn values_that_cannot_be_printed_are_named() {
        assert!(config(&base(json!({"layer_height": 0.2, "perimeter_extrusion_width": {"value": 0.45, "is_percent": false}, "support_material_xy_spacing": {"value": 80, "is_percent": true}}))).is_ok());
        let error = config(&base(json!({"layer_height": 0.6, "support_material_xy_spacing": {"value": 80, "is_percent": false}, "perimeter_extrusion_width": {"value": 45, "is_percent": false}, "perimeter_speed": -3}))).unwrap_err();
        for part in ["Schichthöhe", "support_material_xy_spacing", "perimeter_extrusion_width", "perimeter_speed"] {
            assert!(error.contains(part), "{part}: {error}");
        }
    }

    #[test]
    fn gcode_must_match_the_computed_values_and_stay_on_the_bed() {
        let settings = base(json!({"perimeter_speed": 40, "support_material_interface_speed": {"value": 80, "is_percent": true}}));
        let good = "M83\nG1 X-5 Y-3 E1\n;LAYER_CHANGE\n;TYPE:Perimeter\nG1 X10 Y10 Z0.2 F1200\nG1 X50 Y10 E1.2\nM104 S215\n; perimeter_speed = 40\n; support_material_interface_speed = 80%\n";
        assert_eq!(gcode(good, &settings), Ok(()));
        let error = gcode(&good.replace("= 40", "= 55"), &settings).unwrap_err();
        assert!(error.contains("perimeter_speed: berechnet 40, im G-Code 55"), "{error}");
        let swapped = good.replace("= 80%", "= 80");
        assert!(gcode(&swapped, &settings).unwrap_err().contains("support_material_interface_speed"));
        let off = good.replace("X50 Y10 E1.2", "X250 Y10 E1.2");
        assert!(gcode(&off, &settings).unwrap_err().contains("außerhalb"));
        assert!(gcode(&good.replace("S215", "S2150"), &settings).is_err());
        // absolute E-Werte: Rückzug ist keine Extrusion
        assert_eq!(gcode("M82\n;LAYER_CHANGE\nG1 X10 Y10 E5\nG1 X900 Y10 E4\n", &settings), Ok(()));
    }

    #[test]
    fn relative_positioning_arcs_and_the_real_bed_shape_are_checked() {
        let settings = base(json!({}));
        // G91: X+150 von X100 ergibt X250 – außerhalb, obwohl die Zahl 150 im Bett läge
        let rel = "M83\n;LAYER_CHANGE\nG1 X100 Y100 Z0.2\nG91\nG1 X150 E5\nG90\n";
        assert!(gcode(rel, &settings).unwrap_err().contains("außerhalb"), "relative Bewegung");
        // kleine relative Schritte am Rand bleiben gültig
        assert_eq!(gcode("M83\n;LAYER_CHANGE\nG1 X195 Y100 Z0.2\nG91\nG1 X5 E1\nG1 Y-50 E1\n", &settings), Ok(()));
        // Bogen ragt über das Bett hinaus, obwohl Start und Ende darauf liegen
        let arc = "M83\n;LAYER_CHANGE\nG1 X190 Y100 Z0.2\nG2 X190 Y60 I0 J-20 E2\n";
        assert!(gcode(arc, &settings).unwrap_err().contains("außerhalb"), "Bogen");
        assert_eq!(gcode("M83\n;LAYER_CHANGE\nG1 X100 Y100 Z0.2\nG2 X100 Y120 I0 J10 E2\n", &settings), Ok(()));
        // rundes Bett Radius 100 um (0,0): Ecke des umschließenden Rechtecks wird abgewiesen
        let mut round = base(json!({}));
        round["configuration"]["printer_settings"]["bed_shape"] = json!((0..64).map(|k| { let a = k as f64 * std::f64::consts::TAU / 64.0; [100.0 * a.cos(), 100.0 * a.sin()] }).collect::<Vec<_>>());
        assert_eq!(gcode("M83\n;LAYER_CHANGE\nG1 X0 Y0 Z0.2\nG1 X60 Y60 E1\n", &round), Ok(()));
        assert!(gcode("M83\n;LAYER_CHANGE\nG1 X0 Y0 Z0.2\nG1 X90 Y90 E1\n", &round).unwrap_err().contains("außerhalb"));
    }

    #[test]
    fn temperatures_of_every_configuration_part_are_checked() {
        let mut settings = base(json!({"temperature": 210}));
        settings["configuration"]["filament_settings"]["temperature"] = json!([215, 900]);
        assert!(config(&settings).unwrap_err().contains("900"), "Filamentwert des zweiten Werkzeugs, obwohl der Prozess einen Wert hat");
        let mut settings = base(json!({}));
        settings["configuration"]["toolprint_settings"] = json!({"first_layer_temperature": [215, 600]});
        assert!(config(&settings).unwrap_err().contains("600"));
    }

    #[test]
    fn swapped_values_per_tool_are_found() {
        let mut settings = base(json!({}));
        settings["configuration"]["toolprint_settings"] = json!({"perimeter_speed": [41, 43]});
        assert_eq!(gcode("; perimeter_speed = 41,43\n", &settings), Ok(()));
        assert!(gcode("; perimeter_speed = 43,41\n", &settings).unwrap_err().contains("Werkzeug 1"));
    }

    #[test]
    fn with_several_tools_the_values_per_tool_count_and_are_checked() {
        let mut settings = base(json!({"perimeters": 2, "perimeter_speed": 40}));
        settings["configuration"]["toolprint_settings"] = json!({"perimeters": [3, 3], "perimeter_speed": [41, 43]});
        assert_eq!(gcode("; perimeters = 3\n; perimeter_speed = 43\n", &settings), Ok(()));
        assert_eq!(gcode("; perimeter_speed = 41,43\n", &settings), Ok(()));
        // der Prozesswert gilt dann nicht mehr, ein Wert ohne Werkzeug ist ein Fehler
        assert!(gcode("; perimeters = 2\n", &settings).unwrap_err().contains("perimeters"));
        assert!(gcode("; perimeter_speed = 41,55\n", &settings).is_err());
        settings["configuration"]["toolprint_settings"]["perimeter_speed"] = json!([41, -3]);
        assert!(config(&settings).unwrap_err().contains("perimeter_speed"), "auch der Wert des zweiten Werkzeugs wird geprüft");
    }
}
