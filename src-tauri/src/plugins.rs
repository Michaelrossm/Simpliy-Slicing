//! Erweiterungen (Plugin-API v1): rein beschreibende Pakete. Aus einem Paket wird nie Programmcode ausgeführt.
//! Rust prüft, speichert und gibt nur das heraus, wofür eine Erweiterung aktiviert ist und die Berechtigung bekommen hat.
//! Vertrag: `docs/PLUGIN-API.md`.
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    sync::Mutex,
};

pub const API_VERSION: u64 = 1;
const EXTENSION: &str = "simpliy-plugin";
const MAX_PACKAGE: u64 = 1024 * 1024;
const MAX_ENTRY: u64 = 256 * 1024;
const FILES: [&str; 3] = ["plugin.json", "README.md", "LICENSE.txt"];
/// Berechtigungen von API v1.
const PERMISSIONS: [&str; 3] = ["gcode.read", "calibration.templates", "profiles.materials"];
/// Für später vorgesehen; ein Paket, das sie verlangt, bleibt in dieser Version inkompatibel.
const RESERVED: [&str; 4] = ["network", "externalTools", "firmware.flash", "gcode.write"];
const CONTRIBUTIONS: [&str; 5] = ["menu", "views", "settings", "calibrationTemplates", "materials"];
const METRICS: [&str; 10] = ["time", "layers", "filamentLength", "filamentVolume", "filamentWeight", "segments", "roles", "speed", "layerSegments", "cost"];
const CALIBRATION: [(&str, &[&str]); 3] = [
    ("shared", &["hotendTemp", "bedTemp", "nozzleDia", "layerH", "meshMargin", "printSpeed", "fanPct", "firstLayerSpeed", "travelSpeed"]),
    ("pads", &["H", "B", "C", "D", "R", "P", "G", "Z"]),
    ("box", &["H", "B", "W", "S", "Z"]),
];

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
struct Entry {
    version: String,
    previous: Option<String>,
    enabled: bool,
    /// Wurde die Erweiterung je aktiviert? Unterscheidet „installiert“ von „deaktiviert“.
    used: bool,
    granted: Vec<String>,
    settings: Map<String, Value>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Registry {
    plugins: BTreeMap<String, Entry>,
}

#[derive(Clone, Debug)]
pub struct Manifest {
    id: String,
    version: String,
    permissions: Vec<String>,
    raw: Value,
    /// Gründe, warum dieses Simpliy das Paket nicht aktivieren kann.
    incompatible: Vec<String>,
}

fn text<'a>(value: &'a Value, what: &str, max: usize) -> Result<&'a str, String> {
    value.as_str().filter(|s| !s.trim().is_empty() && s.len() <= max).ok_or_else(|| format!("Manifest: {what} fehlt oder ist zu lang"))
}

fn valid_id(id: &str) -> bool {
    (3..=64).contains(&id.len())
        && id.split(['.', '-']).all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()))
}

fn list<'a>(value: &'a Value, what: &str) -> Result<&'a [Value], String> {
    match value {
        Value::Null => Ok(&[]),
        Value::Array(items) if items.len() <= 100 => Ok(items),
        _ => Err(format!("Manifest: {what} muss eine Liste mit höchstens 100 Einträgen sein")),
    }
}

fn number_in(value: &Value) -> bool {
    value.as_f64().is_some_and(|n| n.is_finite() && n.abs() <= 100_000.0)
}

/// Prüft die Beiträge und nennt die Berechtigungen, die sie brauchen.
fn check_contributions(all: &Map<String, Value>) -> Result<Vec<&'static str>, String> {
    let mut needed = Vec::new();
    let get = |key: &str| all.get(key).unwrap_or(&Value::Null);
    let mut views = Vec::new();
    for view in list(get("views"), "views")? {
        views.push(text(&view["id"], "views.id", 64)?);
        text(&view["title"], "views.title", 100)?;
        for block in list(&view["blocks"], "views.blocks")? {
            match block["type"].as_str() {
                Some("text") => {
                    text(&block["text"], "Textblock", 2000)?;
                }
                Some("gcodeReport") => {
                    let metrics = list(&block["metrics"], "metrics")?;
                    if metrics.is_empty() || metrics.iter().any(|m| !m.as_str().is_some_and(|m| METRICS.contains(&m))) {
                        return Err("Manifest: unbekannte Kennzahl im G-Code-Bericht".into());
                    }
                    needed.push("gcode.read");
                }
                Some("templates") | Some("materials") | Some("settings") => {}
                _ => return Err("Manifest: unbekannter Oberflächenbaustein".into()),
            }
        }
    }
    for item in list(get("menu"), "menu")? {
        text(&item["title"], "menu.title", 100)?;
        if !item["view"].as_str().is_some_and(|v| views.contains(&v)) {
            return Err("Manifest: Menüeintrag verweist auf eine fehlende Ansicht".into());
        }
    }
    for setting in list(get("settings"), "settings")? {
        text(&setting["key"], "settings.key", 64)?;
        text(&setting["label"], "settings.label", 100)?;
        let kind = setting["type"].as_str().filter(|k| ["number", "text", "bool"].contains(k)).ok_or("Manifest: unbekannter Einstellungstyp")?;
        check_value(setting, kind, &setting["default"])?;
    }
    for template in list(get("calibrationTemplates"), "calibrationTemplates")? {
        text(&template["name"], "calibrationTemplates.name", 100)?;
        if !["pads", "box"].contains(&template["tab"].as_str().unwrap_or("")) {
            return Err("Manifest: Kalibrierungsvorlage braucht tab „pads“ oder „box“".into());
        }
        for (key, value) in template.as_object().ok_or("Manifest: Vorlage ist kein Objekt")? {
            if ["id", "name", "description", "tab"].contains(&key.as_str()) {
                continue;
            }
            // Nur Zahlen in bekannten Feldern. Start- und Endcode gehören bewusst nicht dazu.
            let (_, allowed) = CALIBRATION.iter().find(|(group, _)| group == key).ok_or_else(|| format!("Manifest: Vorlage darf „{key}“ nicht setzen"))?;
            if !value.as_object().is_some_and(|o| o.iter().all(|(k, v)| allowed.contains(&k.as_str()) && number_in(v))) {
                return Err(format!("Manifest: ungültige Werte in „{key}“ der Vorlage"));
            }
        }
        needed.push("calibration.templates");
    }
    for material in list(get("materials"), "materials")? {
        text(&material["name"], "materials.name", 100)?;
        let settings = material["settings"].as_object().ok_or("Manifest: Material ohne settings")?;
        for (key, value) in settings {
            let known = key.starts_with("filament_") || ["temperature", "first_layer_temperature", "bed_temperature", "first_layer_bed_temperature"].contains(&key.as_str());
            if !known || key.contains("gcode") || !(number_in(value) || value.as_str().is_some_and(|s| s.len() <= 100 && !s.contains(['\n', '\r']))) {
                return Err(format!("Manifest: Materialwert „{key}“ ist nicht erlaubt"));
            }
        }
        needed.push("profiles.materials");
    }
    needed.sort_unstable();
    needed.dedup();
    Ok(needed)
}

fn check_value(setting: &Value, kind: &str, value: &Value) -> Result<(), String> {
    let fits = match kind {
        "number" => number_in(value) && value.as_f64().is_some_and(|n| setting["min"].as_f64().map_or(true, |m| n >= m) && setting["max"].as_f64().map_or(true, |m| n <= m)),
        "bool" => value.is_boolean(),
        _ => value.as_str().is_some_and(|s| s.len() <= 500),
    };
    if fits { Ok(()) } else { Err(format!("Ungültiger Wert für „{}“", setting["label"].as_str().unwrap_or("Einstellung"))) }
}

pub fn parse_manifest(bytes: &[u8], app_version: &str) -> Result<Manifest, String> {
    let raw: Value = serde_json::from_slice(bytes).map_err(|e| format!("plugin.json ist kein gültiges JSON: {e}"))?;
    if raw["format"] != "SimpliyPlugin" {
        return Err("Manifest: format muss „SimpliyPlugin“ sein".into());
    }
    let id = text(&raw["id"], "id", 64)?.to_owned();
    if !valid_id(&id) {
        return Err("Manifest: id darf nur Kleinbuchstaben, Ziffern, Punkt und Bindestrich enthalten".into());
    }
    let version = text(&raw["version"], "version", 32)?.to_owned();
    semver::Version::parse(&version).map_err(|_| "Manifest: version ist keine gültige Versionsnummer")?;
    text(&raw["name"], "name", 100)?;
    text(&raw["author"], "author", 100)?;
    text(&raw["description"], "description", 1000)?;
    let api = raw["apiVersion"].as_u64().ok_or("Manifest: apiVersion fehlt")?;
    let app = semver::Version::parse(app_version).map_err(|e| e.to_string())?;
    let bound = |key: &str| -> Result<Option<semver::Version>, String> {
        match &raw["simpliy"][key] {
            Value::Null => Ok(None),
            v => semver::Version::parse(v.as_str().unwrap_or("")).map(Some).map_err(|_| format!("Manifest: simpliy.{key} ist keine Versionsnummer")),
        }
    };
    let minimum = bound("min")?.ok_or("Manifest: simpliy.min fehlt")?;
    let mut incompatible = Vec::new();
    if api != API_VERSION {
        incompatible.push(format!("Braucht Plugin-API {api}; diese Version bietet {API_VERSION}."));
    }
    if app < minimum {
        incompatible.push(format!("Braucht Simpliy ab {minimum}."));
    }
    if let Some(maximum) = bound("max")? {
        if app > maximum {
            incompatible.push(format!("Nur bis Simpliy {maximum} freigegeben."));
        }
    }
    let mut permissions = Vec::new();
    for permission in list(&raw["permissions"], "permissions")? {
        let name = text(permission, "permissions", 64)?;
        if !PERMISSIONS.contains(&name) {
            let why = if RESERVED.contains(&name) { "ist noch nicht verfügbar" } else { "ist unbekannt" };
            incompatible.push(format!("Berechtigung „{name}“ {why}."));
        }
        permissions.push(name.to_owned());
    }
    let contributes = raw["contributes"].as_object().ok_or("Manifest: contributes fehlt")?;
    for key in contributes.keys() {
        if !CONTRIBUTIONS.contains(&key.as_str()) {
            incompatible.push(format!("Erweiterungspunkt „{key}“ gibt es in dieser Version nicht."));
        }
    }
    // Pakete für eine andere API werden nicht nach den Regeln dieser API beurteilt.
    if api == API_VERSION {
        for needed in check_contributions(contributes)? {
            if !permissions.iter().any(|p| p == needed) {
                return Err(format!("Manifest: Die Berechtigung „{needed}“ fehlt, die Beiträge brauchen sie."));
            }
        }
    }
    Ok(Manifest { id, version, permissions, raw, incompatible })
}

/// Liest ein Paket vollständig im Speicher. Pfade aus dem Archiv werden nie zum Schreiben benutzt.
fn read_package(bytes: &[u8], app_version: &str) -> Result<(Manifest, Vec<(&'static str, Vec<u8>)>), String> {
    if bytes.len() as u64 > MAX_PACKAGE {
        return Err("Das Paket ist zu groß (höchstens 1 MB).".into());
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("Paket ist beschädigt: {e}"))?;
    if archive.len() > FILES.len() {
        return Err("Das Paket enthält zu viele Dateien.".into());
    }
    let mut files = Vec::new();
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|e| format!("Paket ist beschädigt: {e}"))?;
        let name = *FILES.iter().find(|f| **f == entry.name()).ok_or_else(|| format!("Nicht erlaubte Datei im Paket: {}", entry.name().escape_default()))?;
        if files.iter().any(|(n, _)| *n == name) {
            return Err("Das Paket enthält eine Datei doppelt.".into());
        }
        let mut data = Vec::new();
        entry.take(MAX_ENTRY + 1).read_to_end(&mut data).map_err(|e| format!("Paket ist beschädigt: {e}"))?;
        if data.len() as u64 > MAX_ENTRY {
            return Err(format!("{name} ist zu groß."));
        }
        files.push((name, data));
    }
    let manifest = parse_manifest(&files.iter().find(|(n, _)| *n == "plugin.json").ok_or("plugin.json fehlt im Paket")?.1, app_version)?;
    Ok((manifest, files))
}

fn read_file(path: &Path) -> Result<Vec<u8>, String> {
    if !path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case(EXTENSION)) {
        return Err(format!("Erweiterungen enden auf .{EXTENSION}"));
    }
    let meta = fs::metadata(path).map_err(|e| format!("Datei nicht lesbar: {e}"))?;
    if !meta.is_file() || meta.len() > MAX_PACKAGE {
        return Err("Das Paket ist zu groß (höchstens 1 MB).".into());
    }
    fs::read(path).map_err(|e| format!("Datei nicht lesbar: {e}"))
}

pub struct Store {
    pub root: PathBuf,
    pub app_version: &'static str,
    pub safe: bool,
}

impl Store {
    fn registry(&self) -> Registry {
        let path = self.root.join("state.json");
        match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| {
                // Beschädigte Liste: beiseitelegen, alles bleibt deaktiviert, bis der Benutzer neu entscheidet.
                let _ = fs::rename(&path, self.root.join("state.json.beschaedigt"));
                self.rebuild()
            }),
            Err(_) => self.rebuild(),
        }
    }

    /// Ohne Liste: vorhandene Ordner wieder auflisten, jeweils deaktiviert.
    fn rebuild(&self) -> Registry {
        let mut registry = Registry::default();
        for entry in fs::read_dir(&self.root).into_iter().flatten().flatten() {
            let Some(id) = entry.file_name().to_str().and_then(|n| n.strip_prefix("p-")).map(str::to_owned) else { continue };
            let newest = fs::read_dir(entry.path()).into_iter().flatten().flatten()
                .filter_map(|v| v.file_name().to_str().and_then(|n| n.strip_prefix("v-")).and_then(|n| semver::Version::parse(n).ok()))
                .max();
            if let Some(version) = newest.filter(|_| valid_id(&id)) {
                registry.plugins.insert(id, Entry { version: version.to_string(), ..Entry::default() });
            }
        }
        registry
    }

    fn write(&self, registry: &Registry) -> Result<(), String> {
        fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        let temporary = self.root.join("state.json.neu");
        fs::write(&temporary, serde_json::to_vec_pretty(registry).map_err(|e| e.to_string())?)
            .and_then(|_| fs::rename(&temporary, self.root.join("state.json")))
            .map_err(|e| format!("Erweiterungsliste nicht speicherbar: {e}"))
    }

    fn folder(&self, id: &str, version: &str) -> PathBuf {
        self.root.join(format!("p-{id}")).join(format!("v-{version}"))
    }

    fn installed(&self, id: &str, version: &str) -> Result<Manifest, String> {
        let bytes = fs::read(self.folder(id, version).join("plugin.json")).map_err(|e| format!("plugin.json nicht lesbar: {e}"))?;
        let manifest = parse_manifest(&bytes, self.app_version)?;
        if manifest.id != id || manifest.version != version {
            return Err("Installierte Dateien passen nicht zur Erweiterungsliste.".into());
        }
        Ok(manifest)
    }

    fn describe(&self, id: &str, entry: &Entry) -> Value {
        let mut out = json!({"id": id, "version": entry.version, "previous": entry.previous, "enabled": false});
        match self.installed(id, &entry.version) {
            Err(error) => {
                out["status"] = json!("fehlerhaft");
                out["errors"] = json!([error]);
            }
            Ok(manifest) => {
                let missing = manifest.permissions.iter().any(|p| !entry.granted.contains(p));
                let active = entry.enabled && !missing && manifest.incompatible.is_empty() && !self.safe;
                out["status"] = json!(if !manifest.incompatible.is_empty() { "inkompatibel" } else if entry.enabled && !missing { "aktiviert" } else if entry.used { "deaktiviert" } else { "installiert" });
                for key in ["name", "author", "description"] {
                    out[key] = manifest.raw[key].clone();
                }
                out["permissions"] = json!(manifest.permissions);
                out["provides"] = json!(manifest.raw["contributes"].as_object().map(|o| o.keys().collect::<Vec<_>>()));
                out["errors"] = json!(manifest.incompatible);
                out["enabled"] = json!(active);
                out["settingsSchema"] = manifest.raw["contributes"]["settings"].clone();
                let mut settings = Map::new();
                for item in manifest.raw["contributes"]["settings"].as_array().into_iter().flatten() {
                    let key = item["key"].as_str().unwrap_or("");
                    let stored = entry.settings.get(key).filter(|v| check_value(item, item["type"].as_str().unwrap_or(""), v).is_ok());
                    settings.insert(key.to_owned(), stored.cloned().unwrap_or_else(|| item["default"].clone()));
                }
                out["settings"] = Value::Object(settings);
                // Beiträge nur für aktive Erweiterungen: Ohne Freigabe sieht die Oberfläche nichts davon.
                if active {
                    out["contributes"] = manifest.raw["contributes"].clone();
                }
            }
        }
        out
    }

    pub fn list(&self) -> Value {
        let registry = self.registry();
        let plugins: Vec<Value> = registry.plugins.iter().map(|(id, entry)| self.describe(id, entry)).collect();
        json!({"apiVersion": API_VERSION, "appVersion": self.app_version, "safeMode": self.safe, "folder": self.root.to_string_lossy(), "plugins": plugins})
    }

    pub fn inspect(&self, package: &Path) -> Result<Value, String> {
        let bytes = read_file(package)?;
        let (manifest, _) = read_package(&bytes, self.app_version)?;
        let registry = self.registry();
        let current = registry.plugins.get(&manifest.id);
        Ok(json!({
            "id": manifest.id, "version": manifest.version, "name": manifest.raw["name"], "author": manifest.raw["author"],
            "description": manifest.raw["description"], "permissions": manifest.permissions, "errors": manifest.incompatible,
            "installed": current.map(|e| e.version.clone()), "digest": crc32fast::hash(&bytes),
        }))
    }

    pub fn install(&self, package: &Path, digest: u32) -> Result<(), String> {
        let bytes = read_file(package)?;
        if crc32fast::hash(&bytes) != digest {
            return Err("Die Datei wurde seit der Prüfung verändert.".into());
        }
        let (manifest, files) = read_package(&bytes, self.app_version)?;
        let mut registry = self.registry();
        let old = registry.plugins.get(&manifest.id).cloned();
        if old.as_ref().is_some_and(|e| e.version == manifest.version && self.installed(&manifest.id, &e.version).is_ok()) {
            return Err("Diese Version ist bereits installiert.".into());
        }
        if !manifest.incompatible.is_empty() && old.is_some() {
            return Err(format!("Update nicht übernommen, die vorhandene Version bleibt: {}", manifest.incompatible.join(" ")));
        }
        // Erst vollständig in einen Zwischenordner, dann umbenennen.
        let staging = self.root.join(crate::uid(".neu"));
        let target = self.folder(&manifest.id, &manifest.version);
        let moved = fs::create_dir_all(&staging)
            .and_then(|_| files.iter().try_for_each(|(name, data)| fs::write(staging.join(name), data)))
            .and_then(|_| fs::create_dir_all(target.parent().expect("Versionsordner hat einen Elternordner")))
            .and_then(|_| if target.exists() { fs::remove_dir_all(&target) } else { Ok(()) })
            .and_then(|_| fs::rename(&staging, &target));
        if let Err(e) = moved {
            let _ = fs::remove_dir_all(&staging);
            return Err(format!("Installation fehlgeschlagen: {e}"));
        }
        let mut entry = old.clone().unwrap_or_default();
        if let Some(old) = &old {
            if old.version != manifest.version {
                if let Some(stale) = old.previous.as_ref().filter(|p| **p != manifest.version) {
                    let _ = fs::remove_dir_all(self.folder(&manifest.id, stale));
                }
                entry.previous = Some(old.version.clone());
            }
        }
        entry.version = manifest.version.clone();
        // Neue Berechtigungen verlangen eine neue Zustimmung.
        if manifest.permissions.iter().any(|p| !entry.granted.contains(p)) {
            entry.enabled = false;
        }
        registry.plugins.insert(manifest.id.clone(), entry);
        self.write(&registry)
    }

    fn change(&self, id: &str, apply: impl FnOnce(&mut Entry) -> Result<(), String>) -> Result<(), String> {
        let mut registry = self.registry();
        apply(registry.plugins.get_mut(id).ok_or("Erweiterung ist nicht installiert")?)?;
        self.write(&registry)
    }

    pub fn enable(&self, id: &str, enabled: bool, granted: &[String]) -> Result<(), String> {
        let manifest = if enabled {
            if self.safe {
                return Err("Simpliy läuft ohne Erweiterungen (sicherer Start).".into());
            }
            let version = self.registry().plugins.get(id).map(|e| e.version.clone()).ok_or("Erweiterung ist nicht installiert")?;
            let manifest = self.installed(id, &version)?;
            if !manifest.incompatible.is_empty() {
                return Err(manifest.incompatible.join(" "));
            }
            if let Some(missing) = manifest.permissions.iter().find(|p| !granted.contains(p)) {
                return Err(format!("Berechtigung „{missing}“ wurde nicht erteilt."));
            }
            Some(manifest)
        } else {
            None
        };
        self.change(id, |entry| {
            entry.enabled = enabled;
            if let Some(manifest) = manifest {
                entry.used = true;
                entry.granted = manifest.permissions;
            }
            Ok(())
        })
    }

    pub fn disable_all(&self) -> Result<(), String> {
        let mut registry = self.registry();
        registry.plugins.values_mut().for_each(|e| e.enabled = false);
        self.write(&registry)
    }

    pub fn rollback(&self, id: &str) -> Result<(), String> {
        let previous = self.registry().plugins.get(id).and_then(|e| e.previous.clone()).ok_or("Keine vorherige Version vorhanden")?;
        let manifest = self.installed(id, &previous)?;
        self.change(id, |entry| {
            entry.previous = Some(std::mem::replace(&mut entry.version, previous));
            if manifest.permissions.iter().any(|p| !entry.granted.contains(p)) {
                entry.enabled = false;
            }
            Ok(())
        })
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        if !valid_id(id) {
            return Err("Ungültige Kennung".into());
        }
        let mut registry = self.registry();
        registry.plugins.remove(id).ok_or("Erweiterung ist nicht installiert")?;
        let folder = self.root.join(format!("p-{id}"));
        if folder.exists() {
            fs::remove_dir_all(&folder).map_err(|e| format!("Entfernen fehlgeschlagen: {e}"))?;
        }
        self.write(&registry)
    }

    pub fn save_settings(&self, id: &str, values: &Map<String, Value>) -> Result<(), String> {
        let version = self.registry().plugins.get(id).map(|e| e.version.clone()).ok_or("Erweiterung ist nicht installiert")?;
        let manifest = self.installed(id, &version)?;
        let schema = manifest.raw["contributes"]["settings"].as_array().cloned().unwrap_or_default();
        for (key, value) in values {
            let item = schema.iter().find(|s| s["key"] == json!(key)).ok_or_else(|| format!("Unbekannte Einstellung „{key}“"))?;
            check_value(item, item["type"].as_str().unwrap_or(""), value)?;
        }
        self.change(id, |entry| {
            entry.settings.extend(values.clone());
            Ok(())
        })
    }

    pub fn export_settings(&self, id: &str, target: &Path) -> Result<(), String> {
        let settings = self.registry().plugins.get(id).map(|e| e.settings.clone()).ok_or("Erweiterung ist nicht installiert")?;
        if target.exists() {
            return Err("Die Ausgabedatei existiert bereits. Bitte einen neuen Namen wählen.".into());
        }
        let document = json!({"format": "SimpliyPluginSettings", "id": id, "settings": settings});
        fs::write(target, serde_json::to_vec_pretty(&document).map_err(|e| e.to_string())?).map_err(|e| format!("Speichern fehlgeschlagen: {e}"))
    }

    pub fn import_settings(&self, id: &str, source: &Path) -> Result<(), String> {
        if fs::metadata(source).map_err(|e| e.to_string())?.len() > MAX_ENTRY {
            return Err("Die Datei ist zu groß.".into());
        }
        let document: Value = serde_json::from_slice(&fs::read(source).map_err(|e| e.to_string())?).map_err(|_| "Keine Einstellungsdatei")?;
        if document["format"] != "SimpliyPluginSettings" || document["id"] != json!(id) {
            return Err("Die Datei enthält keine Einstellungen dieser Erweiterung.".into());
        }
        self.save_settings(id, document["settings"].as_object().ok_or("Keine Einstellungen enthalten")?)
    }
}

/// Sicherer Start ohne Erweiterungen: `--ohne-plugins` oder SIMPLIY_NO_PLUGINS=1.
fn safe_mode() -> bool {
    std::env::args().any(|a| a == "--ohne-plugins" || a == "--no-plugins") || std::env::var("SIMPLIY_NO_PLUGINS").is_ok_and(|v| v == "1")
}

static LOCK: Mutex<()> = Mutex::new(());

async fn with_store<T: Send + 'static>(work: impl FnOnce(&Store) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    crate::blocking(move || {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = crate::data_path()?.with_file_name("plugins");
        work(&Store { root, app_version: env!("CARGO_PKG_VERSION"), safe: safe_mode() })
    })
    .await
}

#[tauri::command]
pub async fn plugins_list() -> Result<Value, String> {
    with_store(|s| Ok(s.list())).await
}
#[tauri::command]
pub async fn plugin_inspect(path: String) -> Result<Value, String> {
    with_store(move |s| s.inspect(Path::new(&path))).await
}
#[tauri::command]
pub async fn plugin_install(path: String, digest: u32) -> Result<(), String> {
    with_store(move |s| s.install(Path::new(&path), digest)).await
}
#[tauri::command]
pub async fn plugin_enable(id: String, enabled: bool, granted: Vec<String>) -> Result<(), String> {
    with_store(move |s| s.enable(&id, enabled, &granted)).await
}
#[tauri::command]
pub async fn plugins_disable_all() -> Result<(), String> {
    with_store(|s| s.disable_all()).await
}
#[tauri::command]
pub async fn plugin_rollback(id: String) -> Result<(), String> {
    with_store(move |s| s.rollback(&id)).await
}
#[tauri::command]
pub async fn plugin_remove(id: String) -> Result<(), String> {
    with_store(move |s| s.remove(&id)).await
}
#[tauri::command]
pub async fn plugin_settings(id: String, values: Map<String, Value>) -> Result<(), String> {
    with_store(move |s| s.save_settings(&id, &values)).await
}
#[tauri::command]
pub async fn plugin_export_settings(id: String, path: String) -> Result<(), String> {
    with_store(move |s| s.export_settings(&id, Path::new(&path))).await
}
#[tauri::command]
pub async fn plugin_import_settings(id: String, path: String) -> Result<(), String> {
    with_store(move |s| s.import_settings(&id, Path::new(&path))).await
}
#[tauri::command]
pub async fn choose_plugin_file(settings: bool) -> Result<Option<String>, String> {
    crate::blocking(move || {
        let dialog = rfd::FileDialog::new();
        let dialog = if settings { dialog.set_title("Einstellungen einlesen").add_filter("Einstellungen", &["json"]) } else { dialog.set_title("Erweiterung installieren").add_filter("Simpliy-Erweiterung", &[EXTENSION]) };
        Ok(dialog.pick_file().map(|p| p.to_string_lossy().into_owned()))
    })
    .await
}

#[cfg(test)]
#[path = "tests/plugin_tests.rs"]
mod tests;
