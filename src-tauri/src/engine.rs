//! Anbindung der unveraenderten PrusaSlicer-Engine als Hintergrundprozess (argv, keine Shell).
use crate::{advance_progress, data_path, hidden_engine, mesh::Mesh, project, reset_progress, set_job_status, uid};
use serde_json::{json, Value};
use std::{
    collections::{hash_map::DefaultHasher, HashMap},
    fs,
    hash::{Hash, Hasher},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

mod diagnose;
mod files;
mod header;
mod labels;

use diagnose::*;
use files::*;
use header::*;
use labels::*;
pub use header::with_summary;
pub(crate) use files::write_new;
pub(crate) use files::copy_new;
pub(crate) use labels::label_support_bodies;

/// Zuletzt mit Simpliy geprueft. Neuere 3.x-Versionen nimmt Simpliy automatisch, wenn sie die benoetigten
/// Kommandozeilen-Funktionen haben (`probe`); aeltere Versionen und 2.x bleiben ausgeschlossen.
pub const VERSION: &str = "3.0.0-beta1";
/// Kommandozeilen-Optionen, ohne die Simpliys Slicing-Ablauf nicht funktioniert.
const REQUIRED_FLAGS: [&str; 6] = ["--load", "--save", "--output", "--export-gcode", "--dont-arrange", "--no-ensure-on-bed"];

/// Versionszeile der Engine ("3.0.0-alpha15") aus der Ausgabe von `--version`.
pub fn version_line(output: &str) -> Option<String> {
    output.lines().map(str::trim).find(|l| crate::updates::version_of(l).is_some_and(|v| v.major >= 3)).map(str::to_owned)
}

/// Fragt die Version einer Engine ab (ohne sie fuer Slicing zu oeffnen).
pub fn version_of_exe(path: &str) -> Result<String, String> {
    let exe = PathBuf::from(path);
    if !exe.is_file() {
        return Err("PrusaSlicer nicht gefunden.".into());
    }
    let output = hidden_engine(&exe).arg("--version").output().map_err(|e| format!("PrusaSlicer startet nicht: {e}"))?;
    // alpha14/15 schreiben die Version nach stderr, nicht nach stdout.
    let text = format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    version_line(&text).ok_or_else(|| format!("Keine PrusaSlicer-3.x-Engine. Gefunden: „{}“.", text.trim()))
}

/// Prueft, ob eine nicht ausdruecklich geprueft Engine die benoetigten Funktionen hat.
pub fn probe(exe: &Path) -> Result<(), String> {
    let output = hidden_engine(exe).arg("--help").output().map_err(|e| format!("PrusaSlicer startet nicht: {e}"))?;
    let text = format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    let missing: Vec<&str> = REQUIRED_FLAGS.iter().copied().filter(|f| !text.contains(f)).collect();
    if missing.is_empty() {
        Ok(())
    } else {
        Err(format!("Diese Engine-Version ist nicht kompatibel: es fehlen {}.", missing.join(", ")))
    }
}
const MODEL_TYPES: [&str; 6] = ["stl", "3mf", "obj", "step", "stp", "amf"];
const MAX_MODEL_BYTES: u64 = 1024 * 1024 * 1024;

static CANCEL: AtomicBool = AtomicBool::new(false);
/// Engine-Programm, Datenordner, Stand des Programms und die gesendeten Einstellungen.
type EchoKey = (PathBuf, PathBuf, Option<(u64, Option<std::time::SystemTime>)>, Vec<u8>);

pub fn cancel() {
    CANCEL.store(true, Ordering::Release);
}

pub fn reset_cancel() { CANCEL.store(false, Ordering::Release); }
pub fn cancelled() -> bool { CANCEL.load(Ordering::Acquire) }

/// Temporaerer Arbeitsordner, wird beim Verlassen entfernt.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Result<Self, String> {
        let dir = crate::platform::temp_dir().join(uid("simpliy-job"));
        fs::create_dir(&dir).map_err(|e| format!("Arbeitsordner: {e}"))?;
        Ok(Self(dir))
    }
    fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub struct Engine {
    exe: PathBuf,
    data: PathBuf,
}

pub struct Sliced {
    pub output: PathBuf,
    pub log: String,
    /// Konfiguration, wie die Engine sie verstanden hat.
    pub effective: Value,
    /// Gedruckte Unterkante des Bauteils über dem Bett (Raft-Höhe), aus dem G-Code der Engine.
    pub part_bottom: f64,
    /// Druckreihenfolge der Objekte (nur beim sequentiellen Druck), aus dem G-Code der Engine.
    pub print_order: Vec<String>,
    /// Hinweise der Nachbearbeitung für den Nutzer (z. B. Coasting).
    pub notes: Vec<String>,
}

/// Neutrales Engine-Paket „Simpliy“ (ohne Druckermodell und Herstellerwerte) in Simpliys eigenem Engine-Datenordner.
/// Die Engine braucht eine gueltige Druckerkennung; alle Werte kommen beim Slicen aus Simpliy. Prusa-Ordner bleiben unberuehrt.
const NEUTRAL: [(&str, &str); 6] = [
    ("Simpliy.idx", include_str!("neutral/Simpliy.idx")),
    ("Simpliy/vendor.yaml", include_str!("neutral/vendor.yaml")),
    ("Simpliy/preset-printer-simpliy.yaml", include_str!("neutral/preset-printer-simpliy.yaml")),
    ("Simpliy/preset-print-simpliy.yaml", include_str!("neutral/preset-print-simpliy.yaml")),
    ("Simpliy/preset-tool-simpliy.yaml", include_str!("neutral/preset-tool-simpliy.yaml")),
    ("Simpliy/preset-filament-simpliy.yaml", include_str!("neutral/preset-filament-simpliy.yaml")),
];

pub fn install_neutral(data: &Path) -> Result<(), String> {
    let root = data.join("presets").join("local").join("simpliy-fff");
    for (name, text) in NEUTRAL {
        let target = root.join(name);
        if fs::read_to_string(&target).ok().as_deref() == Some(text) {
            continue;
        }
        fs::create_dir_all(target.parent().ok_or("Pfad")?).map_err(|e| e.to_string())?;
        fs::write(&target, text).map_err(|e| format!("Neutrales Engine-Paket: {e}"))?;
    }
    Ok(())
}

/// Name der neutralen Druckergrundlage mit `tools` Werkzeugen (so meldet ihn die Engine).
pub fn neutral_printer(tools: usize) -> String {
    let tools = tools.clamp(1, 8);
    let names = vec!["Neutral"; tools].join(", ");
    if tools == 1 { format!("Simpliy {names}") } else { format!("Simpliy {tools}T {names}") }
}

impl Engine {
    pub fn open(path: &str) -> Result<Self, String> {
        let exe = PathBuf::from(path);
        if !exe.is_file() {
            return Err("PrusaSlicer nicht gefunden. Bitte den Pfad prüfen.".into());
        }
        let line = version_of_exe(path)?;
        // Geprueft ist VERSION; andere 3.x-Versionen muessen die benoetigten Funktionen mitbringen (probe).
        if line != VERSION {
            probe(&exe)?;
        }
        let data = data_path()?.parent().ok_or("Datenordner fehlt")?.join("prusa-cli");
        fs::create_dir_all(&data).map_err(|e| e.to_string())?;
        install_neutral(&data)?;
        crate::engine_bundles::complete(&exe, &data);
        Ok(Self { exe, data })
    }

    fn command(&self) -> std::process::Command {
        let mut command = hidden_engine(&self.exe);
        command.arg("--no-single-instance").arg("--datadir").arg(&self.data);
        command
    }

    /// Vollstaendige Konfiguration aus einer Profilauswahl.
    pub fn base_config(&self, preset: &Value) -> Result<Value, String> {
        let primary = self.profile_config(preset)?;
        let count = primary["configuration"]["filament_settings"]["temperature"].as_array().map_or(1, |a| a.len());
        if count <= 1 {
            return Ok(primary);
        }
        let first = preset["filament"].as_str().unwrap_or("").to_owned();
        let mut known = HashMap::from([(first.clone(), primary.clone())]);
        let mut per_slot = Vec::with_capacity(count);
        for slot in 0..count {
            let name = preset["filaments"][slot].as_str().filter(|n| !n.is_empty()).unwrap_or(&first).to_owned();
            if !known.contains_key(&name) {
                let mut single = preset.clone();
                single["filament"] = json!(name);
                known.insert(name.clone(), self.profile_config(&single)?);
            }
            per_slot.push(known[&name].clone());
        }
        Ok(merge_materials(primary, &per_slot))
    }

    fn profile_config(&self, preset: &Value) -> Result<Value, String> {
        let scratch = Scratch::new()?;
        let saved = scratch.file("config.json");
        let mut command = self.command();
        for (key, flag) in [
            ("printer", "--printer-profile"),
            ("print", "--print-profile"),
            ("tool", "--tool-print-profile"),
            ("filament", "--material-profile"),
        ] {
            let value = preset[key]
                .as_str()
                .filter(|v| !v.is_empty() && v.len() < 500 && !v.starts_with('-'))
                .ok_or_else(|| format!("Basisprofil unvollständig: {key}"))?;
            command.arg(flag).arg(value);
        }
        let result = command.arg("--save").arg(&saved).output().map_err(|e| e.to_string())?;
        let mut config = read_json(&saved).map_err(|_| explain(&String::from_utf8_lossy(&result.stderr)))?;
        crate::engine_compat::complete(&mut config);
        Ok(config)
    }

    /// Beschreibung aller Einstellungen, die diese Engine kennt.
    pub fn config_schema(&self) -> Result<Value, String> {
        let scratch = Scratch::new()?;
        let saved = scratch.file("schema.json");
        // Eigener leerer Datenordner: die Engine stürzt ab, wenn parallele Aufrufe denselben Ordner einrichten, und braucht hier keine Profile.
        let data = scratch.file("data");
        fs::create_dir(&data).map_err(|e| e.to_string())?;
        let result = hidden_engine(&self.exe).arg("--no-single-instance").arg("--datadir").arg(&data).arg("--export-config-schema").arg(&saved).output().map_err(|e| e.to_string())?;
        read_json(&saved).map_err(|_| explain(&String::from_utf8_lossy(&result.stderr)))
    }

    /// Netz eines Modells. Andere Formate als STL wandelt die Engine um.
    pub fn load_mesh(&self, path: &str) -> Result<Mesh, String> {
        let source = Path::new(path);
        let extension = source.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        if !source.is_absolute() || !MODEL_TYPES.contains(&extension.as_str()) {
            return Err("Nicht unterstütztes Modellformat".into());
        }
        let meta = fs::metadata(source).map_err(|_| format!("Modelldatei nicht gefunden: {path}"))?;
        if meta.len() > MAX_MODEL_BYTES {
            return Err("Modelldatei größer als 1 GB".into());
        }
        let stl = if extension == "stl" { source.to_path_buf() } else { self.converted(source, &meta)? };
        Mesh::from_stl(&fs::read(stl).map_err(|e| e.to_string())?)
    }

    /// Beim Anzeigen geladenes Netz, solange die Datei gleich ist.
    pub fn cached_mesh(&self, path: &str) -> Result<std::sync::Arc<Mesh>, String> {
        match crate::meshes::fresh(path) {
            Some(mesh) => Ok(mesh),
            None => Ok(crate::meshes::keep(path, self.load_mesh(path)?)),
        }
    }

    fn converted(&self, source: &Path, meta: &fs::Metadata) -> Result<PathBuf, String> {
        let mut hasher = DefaultHasher::new();
        (source, meta.len(), meta.modified().ok()).hash(&mut hasher);
        let folder = self.data.with_file_name("mesh-cache");
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let target = folder.join(format!("{:016x}.stl", hasher.finish()));
        if target.is_file() {
            return Ok(target);
        }
        let scratch = Scratch::new()?;
        let temporary = scratch.file("converted.stl");
        let result = self
            .command()
            .arg("--export-stl")
            .arg("--output")
            .arg(&temporary)
            .arg(source)
            .output()
            .map_err(|e| e.to_string())?;
        if !temporary.is_file() {
            return Err(format!("Import fehlgeschlagen: {}", explain(&String::from_utf8_lossy(&result.stderr))));
        }
        fs::copy(&temporary, &target).map_err(|e| e.to_string())?;
        Ok(target)
    }

    /// Was die Engine aus diesen Einstellungen macht. Der Aufruf kostet Sekunden und liefert bei gleicher Engine und gleichen
    /// Einstellungen immer dasselbe (Reparaturlauf, erneutes Slicen), deshalb wird die Antwort gemerkt. Geprüft wird sie jedes Mal.
    fn echoed_config(&self, scratch: &Scratch, config: &Value) -> Result<Value, String> {
        static KNOWN: std::sync::Mutex<Vec<(EchoKey, Value)>> = std::sync::Mutex::new(Vec::new());
        let bytes = serde_json::to_vec(config).map_err(|e| e.to_string())?;
        let stamp = fs::metadata(&self.exe).ok().map(|m| (m.len(), m.modified().ok()));
        let key: EchoKey = (self.exe.clone(), self.data.clone(), stamp, bytes);
        if let Some((_, effective)) = KNOWN.lock().ok().and_then(|list| list.iter().find(|(k, _)| *k == key).cloned()) {
            return Ok(effective);
        }
        let sent = scratch.file("sent.json");
        let echoed = scratch.file("echo.json");
        fs::write(&sent, &key.3).map_err(|e| e.to_string())?;
        let check = self.command().arg("--load").arg(&sent).arg("--save").arg(&echoed).output().map_err(|e| e.to_string())?;
        let effective = read_json(&echoed).map_err(|_| explain(&String::from_utf8_lossy(&check.stderr)))?;
        if let Ok(mut list) = KNOWN.lock() {
            if list.len() >= 8 { list.remove(0); }
            list.push((key, effective.clone()));
        }
        Ok(effective)
    }

    fn write_project(&self, job: &project::Job, target: &Path, temporary: bool) -> Result<(), String> {
        let meshes = job
            .models
            .iter()
            .map(|m| match &m.inline {
                Some(inline) => inline.mesh(),
                None => self.cached_mesh(&m.path).map(|mesh| (*mesh).clone()),
            })
            .collect::<Result<Vec<_>, _>>()?;
        let file = fs::File::create(target).map_err(|e| e.to_string())?;
        // Die Projektdatei zum Slicen wird gleich wieder gelöscht: schnell packen statt klein.
        project::write_with(file, job, &meshes, temporary.then_some(1))
    }

    pub fn export_project(&self, job: &project::Job, output: &Path) -> Result<(), String> {
        require_new(output, &["3mf"])?;
        let scratch = Scratch::new()?;
        let temporary = scratch.file("project.3mf");
        self.write_project(job, &temporary, false)?;
        copy_new(&temporary, output)
    }

    /// Zonen-Prozesse: Hauptprozess und jede Zone einzeln slicen, dann die Schichten zu einem G-Code zusammensetzen.
    fn slice_with_zones(&self, job: &project::Job, output: &Path) -> Result<Sliced, String> {
        let binary = job.config["configuration"]["printer_settings"]["binary_gcode"] == json!(true);
        require_new(output, &[if binary { "bgcode" } else { "gcode" }])?;
        let scratch = Scratch::new()?;
        let as_text = |j: &project::Job| {
            let mut copy = j.clone();
            copy.parts.clear();
            copy.config["configuration"]["printer_settings"]["binary_gcode"] = json!(false);
            copy
        };
        let read = |path: &Path| fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned()).map_err(|e| e.to_string());
        let main_out = scratch.file("main.gcode");
        set_job_status("Hauptprozess wird gesliced");
        let main = self.slice(&as_text(job), &main_out)?;
        let base = read(&main_out)?;
        let mut notes = main.notes;
        let mut parts = Vec::new();
        for (i, part) in job.parts.iter().enumerate() {
            set_job_status(&format!("Zone {} von {} wird gesliced", i + 1, job.parts.len()));
            let out = scratch.file(&format!("zone{i}.gcode"));
            notes.extend(self.slice(&as_text(&part.job), &out)?.notes);
            parts.push((part.zone.clone(), read(&out)?));
        }
        set_job_status("Zonen werden zusammengesetzt");
        let merged = crate::zones::merge(&base, &parts)?;
        // Auch das Zusammengesetzte wird geprüft; die Einzelläufe haben nur ihre eigenen Dateien gesehen.
        set_job_status("Endkontrolle des zusammengesetzten G-Codes");
        crate::endcheck::gcode(&merged.text, &job.config)?;
        let temporary = scratch.file("merged.out");
        if binary {
            fs::write(&temporary, crate::bgcode::from_ascii(&merged.text)).map_err(|e| e.to_string())?;
        } else {
            fs::write(&temporary, &merged.text).map_err(|e| e.to_string())?;
        }
        copy_new(&temporary, output)?;
        let log = format!("{}
Zonen-Protokoll:
{}", main.log, merged.log.join("
"));
        Ok(Sliced { output: output.to_path_buf(), log, effective: main.effective, part_bottom: 0.0, print_order: Vec::new(), notes })
    }

    pub fn slice(&self, job: &project::Job, output: &Path) -> Result<Sliced, String> {
        if !job.parts.is_empty() {
            return self.slice_with_zones(job, output);
        }
        let binary = job.config["configuration"]["printer_settings"]["binary_gcode"] == json!(true);
        let extension = if binary { "bgcode" } else { "gcode" };
        require_new(output, &[extension])?;
        // Diese Option startet beim Export fremde Programme.
        if job.config["configuration"]["print_settings"]["post_process"].as_array().is_some_and(|a| !a.is_empty()) {
            return Err("Externe Nachbearbeitungsskripte sind gesperrt.".into());
        }

        let scratch = Scratch::new()?;
        reset_progress();
        advance_progress(2);
        set_job_status("Einstellungen werden geprüft");
        let effective = self.echoed_config(&scratch, &job.config)?;
        if crate::engine_compat::needed(&job.config, &effective) {
            let mut adapted = job.clone();
            crate::engine_compat::adapt(&mut adapted.config);
            return self.slice(&adapted, output);
        }
        let mut adapted = job.clone();
        let dropped = crate::engine_compat::drop_newer(&mut adapted.config, &effective);
        if !dropped.is_empty() {
            let mut sliced = self.slice(&adapted, output)?;
            sliced.notes.push(format!("Diese Einstellungen gibt es erst ab PrusaSlicer 3.0.0-beta1 und wurden nicht angewendet: {}", dropped.join(", ")));
            return Ok(sliced);
        }
        let lost = lost_values(&job.config, &effective, &job.applied);
        if !lost.is_empty() {
            return Err(format!("Die Engine hat diese Werte nicht übernommen: {}", lost.join(", ")));
        }

        crate::endcheck::config(&job.config)?;

        advance_progress(9);
        set_job_status("Projekt wird vorbereitet");
        let project = scratch.file("project.3mf");
        self.write_project(job, &project, true)?;

        let temporary = scratch.file(&format!("result.{extension}"));
        let mut command = self.command();
        // Die Hoehe legt Simpliy fest. ensure-on-bed wuerde geschnittene Teile wieder anheben.
        command.arg("--dont-arrange").arg("--no-ensure-on-bed").arg("--export-gcode").arg("--output").arg(&temporary).arg(&project);
        advance_progress(13);
        set_job_status("Prusa-Engine startet");
        let mut child = command
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Slicing startet nicht: {e}"))?;
        let memory = crate::memory_limit::engine_limit(&child);
        let stdout = child.stdout.take().ok_or("Engine-Ausgabe fehlt")?;
        let stderr = child.stderr.take().ok_or("Engine-Fehlerausgabe fehlt")?;
        let out_reader = std::thread::spawn(move || collect_log(stdout));
        let err_reader = std::thread::spawn(move || collect_log(stderr));
        let status = loop {
            if CANCEL.load(Ordering::Acquire) {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Slicing abgebrochen.".into());
            }
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                break status;
            }
            // Waehrend des Schreibens waechst die Datei: echte Groesse statt stehender Anzeige.
            if let Some(bytes) = growing_output(&temporary) {
                set_job_status(&format!("G-Code wird geschrieben · {:.1} MB", bytes as f64 / 1_048_576.0));
            }
            std::thread::sleep(Duration::from_millis(80));
        };
        let out_log = out_reader.join().unwrap_or_default();
        let err_log = err_reader.join().unwrap_or_default();

        // Die Engine meldet Eingabefehler mit Rueckgabecode 0 und ohne Datei.
        let written = fs::metadata(&temporary).map_or(0, |m| m.len());
        if !status.success() || written == 0 {
            let code = status.code().map_or_else(|| "unbekannt".to_owned(), |c| format!("{c} / 0x{:X}", c as u32));
            // 0xC0000409 (Fail-Fast): die Engine ist abgestürzt, bei Mehrwerkzeug-Aufträgen mit Reinigungsturm und vielen Werkzeugwechseln
            // wurde ein stark wachsender Speicherverbrauch beobachtet. Der Kern bleibt unverändert, also nur der Hinweis.
            let crashed = status.code().is_some_and(|c| c as u32 == 0xC000_0409);
            let hint = if crashed { "\nDie Prusa-Engine ist abgestürzt. Bei vielen Werkzeugen mit Reinigungsturm und Höhenbereichen hilft meist: weniger Werkzeugwechsel, Höhenbereiche zusammenfassen oder den Reinigungsturm ausschalten." } else { "" };
            if let Some(limit) = memory.as_ref().filter(|limit| limit.reached()) {
                return Err(format!("Die Prusa-Engine brauchte mehr als {} GB Arbeitsspeicher und wurde gestoppt, damit der PC bedienbar bleibt. Meist hilft: weniger Werkzeugwechsel, Höhenbereiche zusammenfassen, den Reinigungsturm ausschalten oder das Netz vereinfachen.\n(Engine-Exit-Code: {code})", limit.gigabytes()));
            }
            return Err(format!("{}{hint}\n(Engine-Exit-Code: {code})", explain(if err_log.trim().is_empty() { &out_log } else { &err_log })));
        }
        advance_progress(98);
        // Die Engine schreibt auch fuer binaeren G-Code Text. Erst kennzeichnen, dann selbst in bgcode wandeln.
        let raw = fs::read(&temporary).map_err(|e| e.to_string())?;
        let part_bottom;
        let print_order: Vec<String>;
        let mut notes: Vec<String> = Vec::new();
        {
            // Text und binärer G-Code laufen durch denselben Prüfpfad: Liefert die Engine doch binär, wird zuerst dekodiert.
            // Lässt sich das nicht dekodieren, entsteht keine Datei.
            let mut text = engine_text(&raw)?;
            part_bottom = crate::zonepost::part_bottom(&text);
            print_order = crate::sequential::print_order(&text);
            if let Some(hint) = crate::layer_gaps::note(&text) { notes.push(hint); }
            crate::sequential::check(&text)?; // Kollisionsprüfung für „Objekte nacheinander drucken“ mit den Druckerwerten der Engine
            text = with_summary(&text, &job.summary, &job.restore, now_utc());
            text = crate::fans::apply(&text, &job.fans);
            text = crate::temps::apply(&text, &job.temps);
            if !job.zone_post.is_empty() {
                set_job_status("Zonenwerte werden gesetzt");
                let marks = crate::contact_roles::classify(&text, &contact_bodies(job));
                text = crate::zonepost::apply_marked(&text, &job.zone_post, &marks)?;
            }
            if job.coasting.enabled {
                set_job_status("Coasting wird angewendet");
                let (coasted, report) = crate::coasting::apply(&text, &job.coasting)?;
                text = coasted;
                notes.push(format!("Coasting (experimentell): {} Bahnen gekürzt, {:.2} mm Filament weniger{}", report.paths, report.removed, if report.skipped_arcs > 0 { format!(", {} Bahnen mit Bögen unverändert", report.skipped_arcs) } else { String::new() }));
            }
            if job.models.iter().any(|m| m.inline.is_some()) {
                set_job_status("Stützen werden gekennzeichnet");
                // Nach dem Coasting erneut zugeordnet: Es kann Bahnen kürzen und Zeilen verschieben.
                let marks = crate::contact_roles::classify(&text, &contact_bodies(job));
                if marks.unsure > 0 {
                    notes.push(format!("{} Bahnen eigener Stützen liegen nur teilweise in einer Kontaktfläche; sie werden als normales Stützmaterial geführt.", marks.unsure));
                }
                text = label_marked(&text, &marks);
            }
            set_job_status("Endkontrolle des G-Codes");
            crate::endcheck::gcode(&text, &job.config)?;
            if binary {
                set_job_status("Binären G-Code schreiben");
                fs::write(&temporary, crate::bgcode::from_ascii(&text)).map_err(|e| e.to_string())?;
            } else {
                fs::write(&temporary, text).map_err(|e| e.to_string())?;
            }
        }
        copy_new(&temporary, output)?;
        advance_progress(100);
        Ok(Sliced { output: output.to_path_buf(), log: err_log, effective, part_bottom, print_order, notes })
    }
}

/// G-Code der Engine als Text für den einen Prüfpfad: binärer G-Code wird dekodiert, sonst gibt es keine Ausgabe.
fn engine_text(raw: &[u8]) -> Result<String, String> {
    if raw.starts_with(b"GCDE") {
        crate::bgcode::gcode_text(raw).map_err(|e| format!("Binären G-Code der Engine nicht prüfbar, keine Ausgabe: {e}"))
    } else {
        Ok(String::from_utf8_lossy(raw).into_owned())
    }
}

#[cfg(test)]
mod engine_text_tests {
    #[test]
    fn binary_engine_output_goes_through_the_same_checks_as_text() {
        let text = "; generated\nM83\nG1 X1 Y1 E1\n";
        let decoded = super::engine_text(&crate::bgcode::from_ascii(text)).unwrap();
        assert!(decoded.contains("G1 X1 Y1 E1"));
        // dekodierter Text erreicht die Endkontrolle: Bahn außerhalb des Betts wird erkannt
        let config = serde_json::json!({"configuration": {"printer_settings": {"bed_shape": [[0, 0], [100, 0], [100, 100], [0, 100]]}}});
        let off = super::engine_text(&crate::bgcode::from_ascii("M83\n;LAYER_CHANGE\nG1 X10 Y10 Z0.2\nG1 X300 Y10 E2\n")).unwrap();
        assert!(crate::endcheck::gcode(&off, &config).is_err());
        // beschädigter binärer G-Code: keine Ausgabe statt ungeprüfter Weitergabe
        let mut broken = crate::bgcode::from_ascii(text);
        let n = broken.len() - 8;
        broken[n] ^= 1;
        assert!(super::engine_text(&broken).is_err());
    }
}

/// Die CLI setzt bei MMU nur Platz 0 auf das gewaehlte Material, die uebrigen bleiben auf dem
/// Standardmaterial. Darum wird jeder Platz aus Platz 0 seiner eigenen Abfrage gefuellt.
fn merge_materials(mut target: Value, per_slot: &[Value]) -> Value {
    let mut keys: Vec<String> = Vec::new();
    for config in per_slot {
        if let Some(settings) = config["configuration"]["filament_settings"].as_object() {
            for key in settings.keys() {
                if !keys.contains(key) {
                    keys.push(key.clone());
                }
            }
        }
    }
    for key in keys {
        let values: Vec<Value> = per_slot
            .iter()
            .map(|config| config["configuration"]["filament_settings"][&key][0].clone())
            .collect();
        target["configuration"]["filament_settings"][&key] = Value::Array(values);
    }
    if let Some(materials) = target["preset"]["materials"].as_array_mut() {
        for (slot, material) in materials.iter_mut().enumerate() {
            if let Some(chosen) = per_slot.get(slot).map(|c| &c["preset"]["materials"][0]).filter(|m| m.is_object()) {
                *material = chosen.clone();
            }
        }
    }
    target
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn support_bodies_get_support_roles_and_no_move_changes() {
        let source = ";TYPE:External perimeter\n; printing object Simpliy-Stuetze m id:1 copy 0\nG1 X1 E1\n;TYPE:Top solid infill\nG1 X2 E2\n; stop printing object Simpliy-Stuetze m id:1 copy 0\nG1 X3 E3\n";
        let out = label_support_bodies(source);
        assert!(out.contains(";TYPE:Support material\nG1 X1"));
        assert!(out.contains(";TYPE:Support material interface\nG1 X2"));
        assert!(out.contains(";TYPE:Top solid infill\nG1 X3"));
        let infill = label_support_bodies("; printing object Simpliy-Stuetze m id:1 copy 0\n;TYPE:Internal infill\nG1 X1 E1\n;TYPE:Solid infill\nG1 X2 E2\n; stop printing object Simpliy-Stuetze m id:1 copy 0\n");
        assert!(infill.contains(";TYPE:Support material\nG1 X1"), "Innenfüllung ist keine Kontaktlage");
        assert!(infill.contains(";TYPE:Support material interface\nG1 X2"));
        let moves = |t: &str| t.lines().filter(|l| l.starts_with('G')).map(str::to_owned).collect::<Vec<_>>();
        assert_eq!(moves(source), moves(&out));
    }

    #[test]
    fn progress_stages_follow_the_engine_log_order() {
        let log = ["Starting the slicing process.", "Slicing volumes...", "Generating perimeters...", "Detecting solid surfaces...",
            "Preparing fill surfaces...", "Discovering vertical shells...", "Processing external surfaces...", "Bridge over infill - Start",
            "Bridge over infill - End", "Support generator - Start", "Support generator - Creating interfaces", "Slicing process finished.",
            "Exporting G-code..."];
        let seen: Vec<u32> = log.iter().map(|line| stage_of(line).expect(line).0).collect();
        assert!(seen.windows(2).all(|pair| pair[0] < pair[1]), "{seen:?}");
        assert!(stage_of("Loading preset bundle").is_none());
    }

    #[test]
    fn detects_values_the_engine_dropped() {
        let sent = json!({"configuration": {"print_settings": {"perimeters": 5, "layer_height": 0.2}}});
        let got = json!({"configuration": {"print_settings": {"perimeters": 2, "layer_height": 0.200_000_01}}});
        let keys = vec!["perimeters".to_owned(), "layer_height".to_owned()];
        assert_eq!(lost_values(&sent, &got, &keys), vec!["perimeters".to_owned()]);
    }

    #[test]
    fn every_slot_gets_the_material_chosen_for_it() {
        let config = |t: i32, name: &str| {
            json!({"configuration": {"filament_settings": {"temperature": [t, 205, 205]}},
                   "preset": {"materials": [{"name": name}, {"name": "PLA"}, {"name": "PLA"}]}})
        };
        let merged = merge_materials(config(230, "PETG"), &[config(230, "PETG"), config(260, "ASA"), config(230, "PETG")]);
        assert_eq!(merged["configuration"]["filament_settings"]["temperature"], json!([230, 260, 230]));
        assert_eq!(merged["preset"]["materials"][1]["name"], "ASA");
    }

    #[test]
    fn explains_without_noise() {
        assert_eq!(explain("[x] [info] hi\n\u{1b}[31mBad width\u{1b}[0m\nBad width\n"), "PrusaSlicer meldet:\nBad width");
    }
}

#[cfg(test)]
mod version_tests {
    use super::*;

    #[test]
    fn engine_version_is_read_from_the_output_and_only_3x_counts() {
        assert_eq!(version_line("3.0.0-alpha15
").as_deref(), Some("3.0.0-alpha15"));
        assert_eq!(version_line("PrusaSlicer-3.1.0 based on Slic3r
3.1.0
").as_deref(), Some("3.1.0"));
        assert_eq!(version_line("2.9.7
"), None);
        assert_eq!(version_line("irgendwas
"), None);
    }

    #[test]
    fn reference_version_is_the_newest_known() {
        assert!(crate::updates::version_of(VERSION).unwrap() >= crate::updates::version_of("3.0.0-alpha15").unwrap());
    }
}

#[cfg(test)]
mod neutral_tests;
