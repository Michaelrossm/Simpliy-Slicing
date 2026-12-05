use super::*;
use std::io::Write as _;

const APP: &str = "0.0.1-alpha.3";
const STATISTICS: &str = include_str!("../../../plugins-examples/gcode-statistik/plugin.json");
const CALIBRATION_PACK: &str = include_str!("../../../plugins-examples/kalibriervorlagen/plugin.json");

struct Sandbox {
    dir: PathBuf,
    store: Store,
}

impl Sandbox {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(crate::uid("plugintest"));
        fs::create_dir_all(&dir).unwrap();
        let store = Store { root: dir.join("plugins"), app_version: APP, safe: false };
        Self { dir, store }
    }
    fn zip(&self, files: &[(&str, &[u8])]) -> PathBuf {
        let path = self.dir.join(format!("{}.simpliy-plugin", crate::uid("p")));
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        for (name, data) in files {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
        path
    }
    fn package(&self, manifest: &Value) -> PathBuf {
        self.zip(&[("plugin.json", manifest.to_string().as_bytes())])
    }
    fn install(&self, manifest: &Value) -> Result<(), String> {
        let path = self.package(manifest);
        let seen = self.store.inspect(&path)?;
        self.store.install(&path, seen["digest"].as_u64().unwrap() as u32)
    }
    fn one(&self) -> Value {
        self.store.list()["plugins"][0].clone()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn statistics() -> Value {
    serde_json::from_str(STATISTICS).unwrap()
}
fn grants(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}
const ID: &str = "simpliy.beispiel.gcode-statistik";

#[test]
fn install_enable_disable_remove() {
    let s = Sandbox::new();
    assert_eq!(s.store.list()["plugins"], json!([]));
    s.install(&statistics()).unwrap();
    assert_eq!(s.one()["status"], "installiert");
    assert!(s.one()["contributes"].is_null(), "ohne Aktivierung keine Beiträge");
    s.store.enable(ID, true, &grants(&["gcode.read"])).unwrap();
    assert_eq!(s.one()["status"], "aktiviert");
    assert!(s.one()["contributes"]["menu"].is_array());
    s.store.enable(ID, false, &[]).unwrap();
    assert_eq!(s.one()["status"], "deaktiviert");
    assert!(s.one()["contributes"].is_null());
    s.store.remove(ID).unwrap();
    assert_eq!(s.store.list()["plugins"], json!([]));
    assert!(!s.store.root.join(format!("p-{ID}")).exists());
}

#[test]
fn missing_permissions_are_denied() {
    let s = Sandbox::new();
    s.install(&statistics()).unwrap();
    assert!(s.store.enable(ID, true, &[]).unwrap_err().contains("nicht erteilt"));
    assert_eq!(s.one()["enabled"], false);
    let mut sneaky = statistics();
    sneaky["permissions"] = json!([]);
    assert!(parse_manifest(sneaky.to_string().as_bytes(), APP).unwrap_err().contains("gcode.read"));
}

#[test]
fn incompatible_versions_cannot_be_enabled() {
    for (key, value) in [("apiVersion", json!(2)), ("simpliy", json!({"min": "9.0.0"})), ("simpliy", json!({"min": "0.0.1-alpha.1", "max": "0.0.1-alpha.2"})), ("permissions", json!(["gcode.read", "network"]))] {
        let s = Sandbox::new();
        let mut manifest = statistics();
        manifest[key] = value;
        s.install(&manifest).unwrap();
        assert_eq!(s.one()["status"], "inkompatibel", "{key}");
        assert!(s.store.enable(ID, true, &grants(&["gcode.read", "network"])).is_err());
        assert!(s.one()["contributes"].is_null());
    }
}

#[test]
fn broken_manifests_are_rejected() {
    let bad = |change: fn(&mut Value)| {
        let mut m = statistics();
        change(&mut m);
        assert!(parse_manifest(m.to_string().as_bytes(), APP).is_err(), "{m}");
    };
    assert!(parse_manifest(b"{", APP).is_err());
    bad(|m| m["format"] = json!("x"));
    bad(|m| m["id"] = json!("../weg"));
    bad(|m| m["id"] = json!("Gross"));
    bad(|m| m["version"] = json!("eins"));
    bad(|m| m["name"] = Value::Null);
    bad(|m| m["simpliy"] = json!({}));
    bad(|m| m["contributes"]["menu"][0]["view"] = json!("fehlt"));
    bad(|m| m["contributes"]["views"][0]["blocks"] = json!([{"type": "html", "text": "<script>"}]));
    let mut codes: Value = serde_json::from_str(CALIBRATION_PACK).unwrap();
    codes["contributes"]["calibrationTemplates"][0]["startCode"] = json!("M112");
    assert!(parse_manifest(codes.to_string().as_bytes(), APP).unwrap_err().contains("startCode"));
    let material = json!({"name": "x", "settings": {"start_filament_gcode": "M112"}});
    codes["contributes"] = json!({"materials": [material]});
    codes["permissions"] = json!(["profiles.materials"]);
    assert!(parse_manifest(codes.to_string().as_bytes(), APP).unwrap_err().contains("nicht erlaubt"));
}

#[test]
fn damaged_and_manipulated_packages_are_rejected() {
    let s = Sandbox::new();
    let good = statistics().to_string();
    for files in [
        vec![("plugin.json", good.as_bytes()), ("../boese.txt", b"x".as_slice())],
        vec![("plugin.json", good.as_bytes()), ("tool.exe", b"MZ".as_slice())],
        vec![("C:/plugin.json", good.as_bytes())],
        vec![("README.md", b"x".as_slice())],
    ] {
        assert!(s.store.inspect(&s.zip(&files)).is_err());
    }
    let huge = vec![b' '; MAX_ENTRY as usize + 1];
    assert!(s.store.inspect(&s.zip(&[("plugin.json", &huge)])).unwrap_err().contains("zu groß"));
    let path = s.package(&statistics());
    let bytes = fs::read(&path).unwrap();
    fs::write(&path, &bytes[..bytes.len() / 2]).unwrap();
    assert!(s.store.inspect(&path).is_err());
    fs::write(&path, vec![0u8; MAX_PACKAGE as usize + 1]).unwrap();
    assert!(s.store.inspect(&path).is_err());
    // Zwischen Prüfung und Installation ausgetauscht
    let path = s.package(&statistics());
    assert!(s.store.install(&path, 1).unwrap_err().contains("verändert"));
    assert_eq!(s.store.list()["plugins"], json!([]));
    assert!(!s.dir.join("boese.txt").exists());
}

#[test]
fn broken_installations_only_affect_themselves() {
    let s = Sandbox::new();
    s.install(&statistics()).unwrap();
    s.install(&serde_json::from_str(CALIBRATION_PACK).unwrap()).unwrap();
    fs::write(s.store.folder(ID, "1.0.0").join("plugin.json"), b"kaputt").unwrap();
    let list = s.store.list();
    let states: Vec<_> = list["plugins"].as_array().unwrap().iter().map(|p| p["status"].as_str().unwrap()).collect();
    assert_eq!(states, ["fehlerhaft", "installiert"]);
    // Kaputte Liste: wird beiseitegelegt, alles deaktiviert aufgelistet.
    fs::write(s.store.root.join("state.json"), b"{{").unwrap();
    assert_eq!(s.store.list()["plugins"].as_array().unwrap().len(), 2);
    assert!(s.store.root.join("state.json.beschaedigt").exists());
}

#[test]
fn update_keeps_previous_version_and_rolls_back() {
    let s = Sandbox::new();
    s.install(&statistics()).unwrap();
    s.store.enable(ID, true, &grants(&["gcode.read"])).unwrap();
    assert!(s.install(&statistics()).unwrap_err().contains("bereits"));
    let mut next = statistics();
    next["version"] = json!("1.1.0");
    s.install(&next).unwrap();
    assert_eq!((s.one()["version"].clone(), s.one()["previous"].clone(), s.one()["enabled"].clone()), (json!("1.1.0"), json!("1.0.0"), json!(true)));
    // Fehlgeschlagenes Update lässt die laufende Version unberührt.
    let mut broken = statistics();
    broken["version"] = json!("2.0.0");
    broken["apiVersion"] = json!(7);
    assert!(s.install(&broken).unwrap_err().contains("bleibt"));
    assert_eq!(s.one()["version"], "1.1.0");
    s.store.rollback(ID).unwrap();
    assert_eq!(s.one()["version"], "1.0.0");
    // Mehr Berechtigungen: neue Zustimmung nötig.
    let mut greedy = statistics();
    greedy["version"] = json!("1.2.0");
    greedy["permissions"] = json!(["gcode.read", "calibration.templates"]);
    s.install(&greedy).unwrap();
    assert_eq!(s.one()["enabled"], false);
}

#[test]
fn settings_are_validated_stored_exported_and_restored() {
    let s = Sandbox::new();
    s.install(&statistics()).unwrap();
    assert_eq!(s.one()["settings"]["pricePerKg"], 25.0);
    let values = |v: Value| v.as_object().unwrap().clone();
    s.store.save_settings(ID, &values(json!({"pricePerKg": 31.5}))).unwrap();
    assert!(s.store.save_settings(ID, &values(json!({"pricePerKg": -1}))).is_err());
    assert!(s.store.save_settings(ID, &values(json!({"fremd": 1}))).is_err());
    let file = s.dir.join("e.json");
    s.store.export_settings(ID, &file).unwrap();
    s.store.save_settings(ID, &values(json!({"pricePerKg": 5}))).unwrap();
    s.store.import_settings(ID, &file).unwrap();
    let fresh = Store { root: s.store.root.clone(), app_version: APP, safe: false };
    assert_eq!(fresh.list()["plugins"][0]["settings"]["pricePerKg"], 31.5);
}

#[test]
fn safe_start_and_disable_all() {
    let s = Sandbox::new();
    s.install(&statistics()).unwrap();
    s.store.enable(ID, true, &grants(&["gcode.read"])).unwrap();
    let safe = Store { root: s.store.root.clone(), app_version: APP, safe: true };
    assert!(safe.list()["plugins"][0]["contributes"].is_null());
    assert!(safe.enable(ID, true, &grants(&["gcode.read"])).is_err());
    safe.disable_all().unwrap();
    assert_eq!(s.one()["status"], "deaktiviert");
}

#[test]
fn both_examples_are_compatible() {
    for source in [STATISTICS, CALIBRATION_PACK] {
        let manifest = parse_manifest(source.as_bytes(), env!("CARGO_PKG_VERSION")).unwrap();
        assert!(manifest.incompatible.is_empty(), "{:?}", manifest.incompatible);
        let s = Sandbox::new();
        s.install(&manifest.raw).unwrap();
        s.store.enable(&manifest.id, true, &manifest.permissions).unwrap();
        assert_eq!(s.one()["status"], "aktiviert");
    }
}

#[test]
fn projects_with_plugin_references_stay_readable_without_the_plugin() {
    let dir = Sandbox::new();
    let bundle = json!({"manifest": {"format": "SimpliyProfile", "schema_version": 1, "profile_id": "p1"}, "profile": {"name": "x", "base_parameters": {}, "categories": [], "category_order": [], "processes": []}});
    let document = json!({"format": "SimpliyProject", "version": 1, "plates": [{"id": "plate-1"}], "models": [], "processes": [{"id": "a"}], "profiles": [bundle], "plugins": {"nicht.installiert": {"daten": 1}}});
    let file = dir.dir.join(format!("a.{}", crate::projects::EXTENSION));
    crate::projects::save(document, &file).unwrap();
    let opened = crate::projects::open(&file, &dir.dir.join("ablage")).unwrap();
    assert!(opened.to_string().contains("nicht.installiert"));
}
