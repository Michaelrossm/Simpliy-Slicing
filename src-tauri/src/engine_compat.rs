//! PrusaSlicer 3.0.0-beta1 kennt `max_print_speed` und `max_volumetric_speed` nicht mehr.
//! Die Oberfläche und die Profile führen beide weiter; für solche Engines wird ihre Wirkung
//! vor dem Slicen in Werte übersetzt, die es noch gibt.
use serde_json::{json, Value};

const LIMITS: [(&str, f64); 2] = [("max_print_speed", 300.0), ("max_volumetric_speed", 0.0)];
/// Geschwindigkeiten, bei denen 0 „automatisch“ bedeutet (begrenzt durch `max_print_speed`).
const AUTO_SPEEDS: [&str; 5] = ["perimeter_speed", "infill_speed", "solid_infill_speed", "top_solid_infill_speed", "support_material_speed"];
const SECTIONS: [&str; 2] = ["print_settings", "toolprint_settings"];

/// Basisprofil einer neueren Engine: die beiden Werte mit ihren bisherigen Vorgaben ergänzen.
pub fn complete(config: &mut Value) {
    if let Some(print) = config["configuration"]["print_settings"].as_object_mut() {
        for (key, default) in LIMITS {
            print.entry(key).or_insert(json!(default));
        }
    }
}

/// Die Konfiguration enthält Werte, die die Engine in ihrem Rückecho nicht kennt.
pub fn needed(sent: &Value, echoed: &Value) -> bool {
    LIMITS.iter().any(|(key, _)| {
        SECTIONS.iter().any(|s| sent["configuration"][*s].get(*key).is_some())
            && echoed["configuration"]["print_settings"].get(*key).is_none()
    })
}

fn numbers(value: &Value) -> Vec<f64> {
    match value {
        Value::Array(list) => list.iter().flat_map(numbers).collect(),
        Value::String(text) => text.trim().parse().into_iter().collect(),
        other => other.as_f64().into_iter().collect(),
    }
}

fn each(value: &mut Value, change: &impl Fn(f64) -> Option<f64>) {
    match value {
        Value::Array(list) => list.iter_mut().for_each(|v| each(v, change)),
        other => {
            let number = match &*other {
                Value::String(text) => text.trim().parse::<f64>().ok(),
                v => v.as_f64(),
            };
            if let Some(new) = number.and_then(change) {
                *other = json!(new);
            }
        }
    }
}

/// Entfernt die beiden Werte und setzt ihre Wirkung bei Filamentfluss und Automatik-Geschwindigkeiten ein.
pub fn adapt(config: &mut Value) {
    let smallest = |key: &str, config: &Value| {
        SECTIONS
            .iter()
            .filter_map(|s| config["configuration"][*s].get(key))
            .flat_map(numbers)
            .filter(|n| *n > 0.0)
            .reduce(f64::min)
    };
    let speed = smallest("max_print_speed", config);
    let flow = smallest("max_volumetric_speed", config);
    for section in SECTIONS {
        let Some(values) = config["configuration"][section].as_object_mut() else { continue };
        for (key, _) in LIMITS {
            values.remove(key);
        }
        if let Some(speed) = speed {
            for key in AUTO_SPEEDS {
                if let Some(value) = values.get_mut(key) {
                    each(value, &|n| (n == 0.0).then_some(speed));
                }
            }
        }
    }
    if let Some(flow) = flow {
        if let Some(value) = config["configuration"]["filament_settings"].get_mut("filament_max_volumetric_speed") {
            each(value, &|n| (n <= 0.0 || n > flow).then_some(flow));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(print: Value, filament: Value) -> Value {
        json!({"configuration": {"print_settings": print, "filament_settings": filament}})
    }

    #[test]
    fn flow_limit_moves_to_every_filament() {
        let mut c = config(json!({"max_volumetric_speed": 10}), json!({"filament_max_volumetric_speed": [0, 8, 15]}));
        adapt(&mut c);
        assert_eq!(numbers(&c["configuration"]["filament_settings"]["filament_max_volumetric_speed"]), [10.0, 8.0, 10.0]);
        assert!(c["configuration"]["print_settings"].get("max_volumetric_speed").is_none());
    }

    #[test]
    fn no_flow_limit_leaves_filament_alone() {
        let mut c = config(json!({"max_volumetric_speed": 0}), json!({"filament_max_volumetric_speed": [0, 15]}));
        adapt(&mut c);
        assert_eq!(c["configuration"]["filament_settings"]["filament_max_volumetric_speed"], json!([0, 15]));
    }

    #[test]
    fn automatic_speeds_get_the_maximum_and_others_stay() {
        let mut c = config(json!({"max_print_speed": 120, "perimeter_speed": 0, "infill_speed": 80, "gap_fill_speed": 0}), json!({}));
        adapt(&mut c);
        let print = &c["configuration"]["print_settings"];
        assert_eq!(print["perimeter_speed"], json!(120.0));
        assert_eq!(print["infill_speed"], json!(80));
        assert_eq!(print["gap_fill_speed"], json!(0));
        assert!(print.get("max_print_speed").is_none());
    }

    #[test]
    fn only_needed_when_the_engine_dropped_the_keys() {
        let sent = config(json!({"max_print_speed": 300}), json!({}));
        assert!(!needed(&sent, &sent));
        assert!(needed(&sent, &config(json!({}), json!({}))));
        assert!(!needed(&config(json!({}), json!({})), &config(json!({}), json!({}))));
    }

    #[test]
    fn base_profile_is_completed_without_overwriting() {
        let mut c = config(json!({"max_print_speed": 150}), json!({}));
        complete(&mut c);
        assert_eq!(c["configuration"]["print_settings"]["max_print_speed"], json!(150));
        assert_eq!(c["configuration"]["print_settings"]["max_volumetric_speed"], json!(0.0));
    }
}
