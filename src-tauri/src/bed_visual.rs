//! Druckplattentextur und Bettmodell nur für die Ansicht. Herstellergrafiken werden zur Laufzeit aus der installierten
//! Engine gelesen (`resources/presets/*/*/vendor.yaml` + `assets/`) und weder kopiert noch mit Simpliy ausgeliefert.
//! Ohne passende Grafik bleibt alles `null`, die Ansicht zeigt dann das neutrale Bett.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}};

const MAX_FILE: u64 = 8 * 1024 * 1024;

#[derive(Debug, PartialEq)]
struct Entry {
    name: String,
    model: Option<String>,
    texture: Option<String>,
}

/// Zeilenweise gelesen: Gebraucht werden nur Name und die beiden Dateinamen unter `visual:` je Drucker-Dokument.
fn entries(yaml: &str) -> Vec<Entry> {
    let mut out = Vec::new();
    for document in yaml.replace("\r\n", "\n").split("\n---") {
        let (mut printer, mut visual) = (false, false);
        let mut entry = Entry { name: String::new(), model: None, texture: None };
        for line in document.lines() {
            if !line.starts_with(' ') {
                visual = line.trim_end() == "visual:";
                if line.trim_end() == "kind: printer" { printer = true; }
                if let Some(name) = line.strip_prefix("name: ") { entry.name = name.trim().trim_matches(['"', '\'']).to_owned(); }
            } else if visual {
                let value = |key: &str| line.strip_prefix(key).map(|v| v.trim().trim_matches(['"', '\'']).to_owned()).filter(|v| !v.is_empty());
                if let Some(v) = value("  bed_model: ") { entry.model = Some(v); }
                if let Some(v) = value("  bed_texture: ") { entry.texture = Some(v); }
            }
        }
        if printer && !entry.name.is_empty() && (entry.model.is_some() || entry.texture.is_some()) { out.push(entry); }
    }
    out
}

/// Ausstattungszusätze ändern das Bett nicht: „MMU3“, „MMU2S“, „4T“.
fn base_name(name: &str) -> String {
    let mut words: Vec<String> = name.split_whitespace().map(str::to_lowercase).collect();
    while words.len() > 1 {
        let last = words.last().unwrap();
        let tools = last.strip_suffix('t').is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        if tools || last.starts_with("mmu") { words.pop(); } else { break; }
    }
    words.join(" ")
}

/// Nur genaue Namen (nach Abzug der Zusätze); lieber neutral als das Bett eines anderen Druckers.
fn find<'a>(list: &'a [Entry], names: &[String]) -> Option<&'a Entry> {
    names.iter().filter(|n| !n.trim().is_empty()).find_map(|wanted| {
        let wanted = base_name(wanted);
        list.iter().find(|e| base_name(&e.name) == wanted)
    })
}

fn plain_file(name: &str) -> bool {
    !name.is_empty() && !name.contains(['/', '\\', ':']) && !name.starts_with('.')
}

fn read(path: &Path, kinds: &[&str]) -> Option<(String, Vec<u8>)> {
    let kind = path.extension()?.to_str()?.to_ascii_lowercase();
    if !kinds.contains(&kind.as_str()) { return None; }
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE { return None; }
    Some((kind, fs::read(path).ok()?))
}

fn texture_url(path: &Path) -> Option<String> {
    let (kind, bytes) = read(path, &["svg", "png"])?;
    let mime = if kind == "svg" { "image/svg+xml" } else { "image/png" };
    Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

fn model_data(path: &Path) -> Option<String> {
    read(path, &["stl"]).map(|(_, bytes)| STANDARD.encode(bytes))
}

fn vendor_visual(resources: &Path, names: &[String]) -> Option<(String, Option<PathBuf>, Option<PathBuf>)> {
    let dirs = |path: &Path| fs::read_dir(path).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect::<Vec<_>>();
    let mut vendors: Vec<PathBuf> = dirs(&resources.join("presets")).iter().flat_map(|group| dirs(group)).collect();
    vendors.sort();
    vendors.into_iter().find_map(|vendor| {
        let list = entries(&fs::read_to_string(vendor.join("vendor.yaml")).ok()?);
        let found = find(&list, names)?;
        let asset = |file: &Option<String>| file.as_deref().filter(|f| plain_file(f)).map(|f| vendor.join("assets").join(f));
        Some((found.name.clone(), asset(&found.texture), asset(&found.model)))
    })
}

/// `names`: Modell- bzw. Druckername. Eigene Dateien aus dem Druckerprofil (`bed_custom_texture`/`bed_custom_model`) haben Vorrang.
pub fn visual(engine_path: &str, names: &[String], custom_texture: &str, custom_model: &str) -> Value {
    let vendor = Path::new(engine_path).parent().and_then(|dir| vendor_visual(&dir.join("resources"), names));
    let own = |file: &str| (!file.trim().is_empty()).then(|| PathBuf::from(file.trim()));
    let texture = own(custom_texture).and_then(|p| texture_url(&p))
        .or_else(|| vendor.as_ref().and_then(|v| v.1.as_deref()).and_then(texture_url));
    let custom_picture = own(custom_texture).is_some_and(|p| texture_url(&p).is_some());
    let own_model = own(custom_model).and_then(|p| model_data(&p));
    let custom = own_model.is_some();
    let model = own_model.or_else(|| vendor.as_ref().and_then(|v| v.2.as_deref()).and_then(model_data));
    json!({"printer": vendor.map(|v| v.0), "texture": texture, "model": model, "customTexture": custom_picture, "customModel": custom})
}

#[cfg(test)]
mod tests {
    use super::*;

    const YAML: &str = "kind: vendor\nname: X\n---\nkind: printer\nname: Prusa MK4S\nvisual:\n  bed_model: mk4_bed.stl\n  bed_texture: mk4s.svg\n  thumbnail: a.svg\n---\nkind: printer\nname: Prusa MK4\nvisual:\n  # bed_model: off.stl\n  bed_texture: mk4.svg\n---\nkind: print\nname: Prusa MINI\nvisual:\n  bed_texture: x.svg\n";

    #[test]
    fn reads_printer_documents_and_matches_only_exact_names() {
        let list = entries(YAML);
        assert_eq!(list.len(), 2);
        assert_eq!(list[1].model, None);
        let name = |n: &str| find(&list, &[n.to_owned()]).map(|e| e.texture.clone().unwrap());
        assert_eq!(name("Prusa MK4S MMU3").as_deref(), Some("mk4s.svg"));
        assert_eq!(name("prusa mk4 5T").as_deref(), Some("mk4.svg"));
        assert_eq!(name("Prusa MK4S+"), None);
        assert_eq!(name("Prusa MINI"), None);
        assert_eq!(name(""), None);
    }

    #[test]
    fn asset_names_cannot_leave_the_folder() {
        assert!(plain_file("mk4.svg"));
        for bad in ["../x.svg", "a/b.stl", "c:x.stl", ".hidden.svg", ""] { assert!(!plain_file(bad), "{bad}"); }
    }

    #[test]
    fn unknown_printer_or_missing_engine_stays_neutral() {
        let v = visual("Z:/nicht/da/PrusaSlicer.exe", &["Creality K1".into()], "", "C:/nicht/da.exe");
        assert!(v["texture"].is_null() && v["model"].is_null() && v["printer"].is_null());
    }

    #[test]
    #[ignore = "requires the local Prusa engine"]
    fn real_engine_has_graphics_for_prusa_printers() {
        let engine = std::env::var("SIMPLIY_TEST_ENGINE").unwrap();
        for name in ["Prusa MK4S", "Prusa XL+ 5T", "Prusa MINI & MINI+", "Prusa CORE One INDX 8T", "Prusa CORE One L & L+ MMU3", "Prusa MK3S & MK3S+ MMU2S"] {
            let v = visual(&engine, &[name.into()], "", "");
            assert!(v["texture"].is_string() && v["model"].is_string(), "{name}: {}", v["printer"]);
        }
    }
}
