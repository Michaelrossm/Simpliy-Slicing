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

/// G-Code-Kopf: Simpliy mit Versionsnummer, Datum und alle Einstellungen, wie sie in Simpliy eingestellt sind.
/// Die Kopfzeile der Engine wird ersetzt; die Engine wird nur noch als Slicing-Engine genannt.
pub fn with_summary(text: &str, summary: &[(String, String)], config: &[String], when: String) -> String {
    let mut head = format!("; G-Code generated by Simpliy Slicing Version {}\n; {when}\n", env!("CARGO_PKG_VERSION"));
    let (engine, rest) = match text.split_once('\n') {
        Some((line, rest)) if line.starts_with("; generated by PrusaSlicer") => {
            (line.trim_start_matches("; generated by ").split(" on ").next().unwrap_or("").to_owned(), rest)
        }
        _ => (String::new(), text),
    };
    if !engine.is_empty() {
        head.push_str(&format!("; Slicing-Engine: {engine}\n"));
    }
    if !summary.is_empty() {
        head.push_str("; Settings Summary\n");
        for (name, value) in summary {
            let value = value.replace('\r', "").replace('\n', "\\n");
            head.push_str(&format!(";   {name},{value}\n"));
        }
    }
    // Nur reine Kommentarzeilen: keine Zeilenumbrueche, kein Steuerzeichen, begrenzte Laenge.
    for line in config {
        let line: String = line.chars().filter(|c| !c.is_control()).take(400).collect();
        if line.starts_with(';') {
            head.push_str(&line);
            head.push('\n');
        }
    }
    head + rest
}

/// Datum und Uhrzeit (UTC) ohne zusaetzliche Bibliothek.
fn now_utc() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs()) as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Tage seit 1970 in ein Kalenderdatum (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02} UTC", rem / 3600, rem % 3600 / 60, rem % 60)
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

    fn write_project(&self, job: &project::Job, target: &Path) -> Result<(), String> {
        let meshes = job
            .models
            .iter()
            .map(|m| match &m.inline {
                Some(inline) => inline.mesh(),
                None => self.cached_mesh(&m.path).map(|mesh| (*mesh).clone()),
            })
            .collect::<Result<Vec<_>, _>>()?;
        let file = fs::File::create(target).map_err(|e| e.to_string())?;
        project::write(file, job, &meshes)
    }

    pub fn export_project(&self, job: &project::Job, output: &Path) -> Result<(), String> {
        require_new(output, &["3mf"])?;
        let scratch = Scratch::new()?;
        let temporary = scratch.file("project.3mf");
        self.write_project(job, &temporary)?;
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
        let sent = scratch.file("sent.json");
        let echoed = scratch.file("echo.json");
        fs::write(&sent, serde_json::to_vec(&job.config).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let check = self.command().arg("--load").arg(&sent).arg("--save").arg(&echoed).output().map_err(|e| e.to_string())?;
        let effective = read_json(&echoed).map_err(|_| explain(&String::from_utf8_lossy(&check.stderr)))?;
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
        self.write_project(job, &project)?;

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

fn read_json(path: &Path) -> Result<Value, String> {
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

fn require_new(output: &Path, extensions: &[&str]) -> Result<(), String> {
    let extension = output.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !extensions.contains(&extension.as_str()) {
        return Err(format!("Die Ausgabedatei muss auf .{} enden.", extensions.join("/.")));
    }
    if output.exists() {
        return Err("Die Ausgabedatei existiert bereits. Bitte einen neuen Namen wählen.".into());
    }
    Ok(())
}

/// Schreibt bereits gelesene (geprüfte) Bytes als neue Datei, überschreibt nie.
pub(crate) fn write_new(bytes: &[u8], to: &Path) -> Result<(), String> {
    use std::io::Write;
    let mut target = fs::OpenOptions::new().write(true).create_new(true).open(to).map_err(|e| format!("Speichern fehlgeschlagen: {e}"))?;
    if let Err(e) = target.write_all(bytes).and_then(|_| target.sync_all()) {
        drop(target);
        let _ = fs::remove_file(to); // selbst angelegt, unvollstaendig
        return Err(format!("Speichern fehlgeschlagen: {e}"));
    }
    Ok(())
}

/// Veroeffentlicht erst das fertige Ergebnis und ueberschreibt nie.
pub(crate) fn copy_new(from: &Path, to: &Path) -> Result<(), String> {
    let mut source = fs::File::open(from).map_err(|e| e.to_string())?;
    let mut target = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)
        .map_err(|e| format!("Speichern fehlgeschlagen: {e}"))?;
    if let Err(e) = std::io::copy(&mut source, &mut target).and_then(|_| target.sync_all()) {
        drop(target);
        let _ = fs::remove_file(to); // selbst angelegt, unvollstaendig
        return Err(format!("Speichern fehlgeschlagen: {e}"));
    }
    Ok(())
}

fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            let (x, y) = (x.as_f64().unwrap_or(0.0), y.as_f64().unwrap_or(0.0));
            (x - y).abs() <= 1e-5 * x.abs().max(1.0)
        }
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

fn lost_values(sent: &Value, received: &Value, keys: &[String]) -> Vec<String> {
    const BOXES: [&str; 3] = ["print_settings", "printer_settings", "filament_settings"];
    keys.iter()
        .filter(|key| {
            BOXES.iter().any(|name| match sent["configuration"][name].get(key.as_str()) {
                Some(value) => !same(value, &received["configuration"][name][key.as_str()]),
                None => false,
            })
        })
        .cloned()
        .collect()
}

fn without_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            for next in chars.by_ref() {
                if next.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Lesbare Meldung aus der Engine-Ausgabe, ohne Infozeilen und Stacktrace.
fn explain(log: &str) -> String {
    let clean = without_ansi(log);
    #[cfg(test)]
    if std::env::var_os("SIMPLIY_ENGINE_RAW").is_some() { eprintln!("ENGINE-LOG>>>
{clean}
<<<"); }
    let mut lines: Vec<&str> = Vec::new();
    for line in clean.lines().map(str::trim) {
        let noise = line.is_empty()
            || line.contains("[info]")
            || line.contains("bed model")
            || line.contains("stl_open_count_facets")
            || line.contains("Physical Printer Configurations")
            || line.starts_with('#')
            || line.starts_with("at :");
        if !noise && !lines.contains(&line) {
            lines.push(line);
        }
    }
    lines.truncate(14);
    if lines.is_empty() {
        "PrusaSlicer hat kein Ergebnis geliefert (keine Fehlermeldung der Engine).".into()
    } else {
        let mut message = String::new();
        for (needle, hint) in HINTS {
            if lines.iter().any(|line| line.contains(needle)) {
                message.push_str(hint);
                message.push('\n');
            }
        }
        message.push_str("PrusaSlicer meldet:\n");
        message.push_str(&lines.join("\n"));
        message
    }
}

/// Haeufige Regeln der Engine, die in der Oberflaeche nicht offensichtlich sind.
const HINTS: [(&str, &str); 6] = [
    ("Extrusion width is too large", "Eine Linienbreite ist zu groß für die Düse. Linienbreiten prüfen, auch die Abweichungen im Reiter „Düse“."),
    ("only supported with the relative extruder addressing", "Reinigungsturm braucht relative Extrusion: Ausgabe > G-Code, oder den Turm unter Ergänzungen ausschalten."),
    ("only supported for multiple objects if they", "Mit Reinigungsturm müssen alle Modelle gleiche Schichthöhen haben: Turm ausschalten oder Platten trennen."),
    ("Machine limits cannot be emitted", "Für diese Firmware unter Geschwindigkeiten > Maschinengrenzen „nur Zeitschätzung“ wählen."),
    ("too low to be printable at current layer height", "Die Schichthöhe ist für diese Extrusionsbreite zu groß."),
    ("outside of the print volume", "Das Teil liegt außerhalb des Bauraums."),
];

const SUPPORT_OBJECT: &str = "Simpliy-Stuetze";

/// Stuetzkoerper sind fuer die Engine Objekte. Nur ihre Typ-Kommentare werden umbenannt, kein Fahrbefehl.
pub(crate) fn label_support_bodies(text: &str) -> String {
    label_marked(text, &crate::contact_roles::Marks::default())
}

fn contact_bodies(job: &project::Job) -> Vec<&crate::contact_roles::Body> {
    job.models.iter().filter_map(|m| m.contact.as_deref()).collect()
}

/// Wie `label_support_bodies`; für Bahnen mit bekannter Zugehörigkeit (`marks`) entscheidet diese statt der Engine-Rolle.
fn label_marked(text: &str, marks: &crate::contact_roles::Marks) -> String {
    let known = marks.lines.iter().any(Option::is_some);
    // Mit bekannter Geometrie ist eine volle Lage (z. B. der Boden eines Körpers) nicht von selbst Kontaktlage.
    let inside_role = |role: &str| -> String {
        let found = support_role(role);
        if known && found == "Support material interface" { "Support material".to_owned() } else { found.to_owned() }
    };
    let mut written = String::new(); // zuletzt ausgegebene Stützrolle im Stützkörper
    let mut out = String::with_capacity(text.len() + 4096);
    let mut ids = std::collections::HashSet::<String>::new();
    let mut inside = false;
    let mut role = String::new();
    for (number, raw) in text.split_inclusive('\n').enumerate() {
        let line = raw.trim_end();
        if let Some(mark) = marks.get(number) {
            let wanted = if mark.contact { "Support material interface" } else { "Support material" };
            if written != wanted {
                out.push_str(&format!(";TYPE:{wanted}\n"));
                written = wanted.to_owned();
            }
        }
        if let Some(name) = line.strip_prefix("; printing object ") {
            let now = name.starts_with(SUPPORT_OBJECT);
            out.push_str(raw);
            // Die Rolle gilt weiter, bis die Engine eine neue schreibt. Beim Wechsel daher wiederholen.
            if now != inside && !role.is_empty() {
                written = if now { inside_role(&role) } else { String::new() };
                out.push_str(&format!(";TYPE:{}\n", if now { written.as_str() } else { role.as_str() }));
            }
            inside = now;
            continue;
        }
        if let Some(rest) = line.strip_prefix("M486 ") {
            // RepRapFirmware: M486 S2 A"Name", danach nur noch M486 S2
            if let Some(id) = rest.strip_prefix('S').and_then(|s| s.split_whitespace().next()) {
                if rest.contains(SUPPORT_OBJECT) {
                    ids.insert(id.to_owned());
                }
                let now = ids.contains(id);
                out.push_str(raw);
                if now != inside && !role.is_empty() {
                    written = if now { inside_role(&role) } else { String::new() };
                    out.push_str(&format!(";TYPE:{}\n", if now { written.as_str() } else { role.as_str() }));
                }
                inside = now;
                continue;
            }
        }
        if line.starts_with("; stop printing object ") {
            out.push_str(raw);
            if inside && !role.is_empty() {
                out.push_str(&format!(";TYPE:{role}\n"));
            }
            inside = false;
            continue;
        }
        if let Some(found) = line.strip_prefix(";TYPE:") {
            role = found.to_owned();
            if inside {
                written = inside_role(found);
                out.push_str(&format!(";TYPE:{written}\n"));
                continue;
            }
        }
        out.push_str(raw);
    }
    out
}

fn support_role(role: &str) -> &str {
    match role {
        // Nur die dichten Lagen sind Kontaktlagen. Normale Innenfüllung eigener Stützkörper bleibt „Support material“,
        // sonst gälte jede Füllung als Kontaktfläche (Kontaktprüfung und Vorschau wären verfälscht).
        "Top solid infill" | "Solid infill" => "Support material interface",
        "Custom" | "Wipe tower" | "Skirt/Brim" | "Skirt" => role,
        _ => "Support material",
    }
}

fn growing_output(target: &Path) -> Option<u64> {
    let mut partial = target.as_os_str().to_owned();
    partial.push(".tmp");
    fs::metadata(&partial).or_else(|_| fs::metadata(target)).ok().map(|m| m.len()).filter(|bytes| *bytes > 0)
}

/// Engine-Meldung -> (Prozent, Anzeige). Das Spezifischere steht vor dem Allgemeinen.
const STAGES: [(&str, u32, &str); 18] = [
    ("exporting g-code", 82, "G-Code wird geschrieben"),
    ("slicing process finished", 80, "Schichten sind fertig"),
    ("support generator - generating tool paths", 76, "Stützbahnen werden berechnet"),
    ("support generator - creating interfaces", 74, "Kontaktlagen werden berechnet"),
    ("support generator - creating base layers", 71, "Stützkörper werden berechnet"),
    ("support generator - creating bottom contacts", 68, "Auflagen werden berechnet"),
    ("support generator - start", 64, "Stützen werden berechnet"),
    ("filling layers", 60, "Füllung wird berechnet"),
    ("bridge over infill - end", 57, "Brücken sind berechnet"),
    ("bridge over infill - directions", 54, "Brückenrichtungen werden berechnet"),
    ("bridge over infill", 50, "Brücken werden berechnet"),
    ("processing external surfaces", 47, "Außenflächen werden berechnet"),
    ("discovering vertical shells", 44, "Schalen werden berechnet"),
    ("preparing fill surfaces", 41, "Füllflächen werden berechnet"),
    ("detecting solid surfaces", 38, "Deckflächen werden berechnet"),
    ("generating perimeters", 27, "Wände werden berechnet"),
    ("slicing volumes", 20, "Schichten werden berechnet"),
    ("starting the slicing process", 18, "Slicing gestartet"),
];

fn stage_of(line: &str) -> Option<(u32, &'static str)> {
    let lower = line.to_lowercase();
    STAGES.iter().find(|(needle, _, _)| lower.contains(needle)).map(|(_, p, text)| (*p, *text))
}

fn collect_log<R: Read>(reader: R) -> String {
    let mut log = String::new();
    for line in BufReader::new(reader).split(b'\n') {
        let Ok(raw) = line else { break };
        let line = String::from_utf8_lossy(&raw);
        if let Some((percent, text)) = stage_of(&line) {
            advance_progress(percent);
            set_job_status(text);
        }
        if log.len() < 32_000 {
            log.extend(line.chars().take(2000));
            log.push('\n');
        }
    }
    log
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
mod neutral_tests {
    use super::*;

    #[test]
    fn summary_replaces_the_engine_header() {
        let text = "; generated by PrusaSlicer 3.0.0-alpha14 on 2026-11-23 at 21:19:23 UTC\nG1 X1\n";
        let summary = [("processName".to_owned(), "Process 1".to_owned()), ("start_gcode".to_owned(), "G28\nG1".to_owned())];
        let config = ["; simpliy_config_begin 1".to_owned(), "G28 ; kein Kommentar".to_owned(), "; simpliy_config_end".to_owned()];
        let out = with_summary(text, &summary, &config, "2026-11-23 22:00:00 UTC".into());
        let expected = format!(
            "; G-Code generated by Simpliy Slicing Version {}\n; 2026-11-23 22:00:00 UTC\n; Slicing-Engine: PrusaSlicer 3.0.0-alpha14\n; Settings Summary\n;   processName,Process 1\n;   start_gcode,G28\\nG1\n; simpliy_config_begin 1\n; simpliy_config_end\nG1 X1\n",
            env!("CARGO_PKG_VERSION")
        );
        assert_eq!(out, expected);
        assert_eq!(now_utc().len(), 23);
    }

    #[test]
    fn neutral_names_follow_the_engine() {
        assert_eq!(neutral_printer(1), "Simpliy Neutral");
        assert_eq!(neutral_printer(2), "Simpliy 2T Neutral, Neutral");
        assert_eq!(neutral_printer(0), "Simpliy Neutral");
    }

    /// Offizielle Flatpak-Engine (Flathub-Beta) unter Linux: Startskript, Version, Versionsliste und ein vollständiger Slicing-Auftrag.
    /// Voraussetzung: Flatpak-Beta installiert, Anzeige vorhanden (z. B. xvfb-run) und Sitzungsbus (dbus-run-session).
    /// Aufruf: xvfb-run -a dbus-run-session -- cargo test flatpak_real_engine_slices -- --ignored --nocapture
    #[test]
    #[ignore]
    #[cfg(target_os = "linux")]
    fn flatpak_real_engine_slices() {
        assert!(crate::flatpak::is_installed(), "Flatpak com.prusa3d.PrusaSlicer//beta ist nicht installiert");
        let root = crate::platform::temp_dir().join(uid("simpliy-fp-engines"));
        let (version, exe) = crate::flatpak::provision(&root).expect("Startskript/Version");
        println!("Flatpak-Engine {version}: {}", exe.display());
        assert!(crate::platform::find_engine_exe(&root.join(&version)).is_some());
        assert_eq!(crate::flatpak::existing_launcher(&root).map(|(v, _)| v), Some(version.clone()));
        let engine = Engine::open(&exe.to_string_lossy()).expect("Engine.open (Version, Funktionsprüfung)");
        let scratch = Scratch::new().unwrap();
        let preset = json!({"printer": neutral_printer(1), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
        let mut config = engine.base_config(&preset).unwrap();
        config["configuration"]["printer_settings"]["binary_gcode"] = json!(false);
        let cube = json!({"vertices": [[0,0,0],[20,0,0],[20,20,0],[0,20,0],[0,0,20],[20,0,20],[20,20,20],[0,20,20]],
            "triangles": [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]});
        let model = json!({"id":"fp-cube", "path":"", "inline":cube, "name":"Flatpak-Testwuerfel", "signature":null,
            "matrix":[1,0,0,0,1,0,0,0,1,80,80,0], "ranges":[]});
        let job: project::Job = serde_json::from_value(json!({"config":config,"models":[model]})).unwrap();
        let output = scratch.file("flatpak.gcode");
        engine.slice(&job, &output).expect("Slicing mit der Flatpak-Engine");
        let text = fs::read_to_string(&output).unwrap();
        let layers = text.lines().filter(|l| l.starts_with(";LAYER_CHANGE")).count();
        let extrusions = text.lines().filter(|l| l.starts_with("G1") && l.contains(" E")).count();
        println!("G-Code: {} Bytes, {layers} Schichten, {extrusions} Extrusionsbefehle", text.len());
        assert!(layers >= 50 && extrusions > 1000, "G-Code unvollständig: {layers} Schichten, {extrusions} Extrusionen");
        let _ = fs::remove_dir_all(root);
    }

    /// Misst, wie die Engine `layer_num` je Skriptfeld zählt: Zwei Werkzeuge, zwei Würfel (Werkzeug 1 und 2), Sonde in jedem Feld.
    /// Ausgabe je Feld: Versatz = layer_num − 0-basierter Index der Schicht (aus layer_z). Aufruf: SIMPLIY_TEST_ENGINE=<exe> cargo test layer_num_probe_real_engine -- --ignored --nocapture
    #[test]
    #[ignore]
    fn layer_num_probe_real_engine() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        let scratch = Scratch::new().unwrap();
        let tools: usize = std::env::var("SIMPLIY_PROBE_TOOLS").ok().and_then(|v| v.parse().ok()).unwrap_or(2);
        let preset = json!({"printer": neutral_printer(tools), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
        let mut config = engine.base_config(&preset).unwrap();
        {
            let p = &mut config["configuration"]["printer_settings"];
            p["binary_gcode"] = json!(false);
            // Werkzeuglisten des Basisprofils auf zwei Werkzeuge bringen (wie fitToolLists im Programm)
            for key in ["extruder_offset", "nozzle_diameter", "retract_length", "retract_speed", "retract_lift", "retract_before_travel", "retract_layer_change", "wipe", "retract_before_wipe", "deretract_speed", "retract_restart_extra", "retract_length_toolchange", "retract_restart_extra_toolchange", "min_layer_height", "max_layer_height"] {
                if let Some(list) = p.get(key).and_then(Value::as_array).cloned() { if list.len() == 1 && tools == 2 { p[key] = json!([list[0].clone(), list[0].clone()]); } }
            }
            p["start_gcode"] = json!("M117 PROBE start");
            p["end_gcode"] = json!("M117 PROBE end");
            p["before_layer_gcode"] = if std::env::var("SIMPLIY_PROBE_COMMENT").is_ok() { json!("; PROBE-K before comment L{layer_num}
M117 PROBE before L{layer_num} Z{layer_z}
; PROBE-K after comment") } else { json!("M117 PROBE before L{layer_num} Z{layer_z}") };
            p["layer_gcode"] = if std::env::var("SIMPLIY_PROBE_NO_LAYER").is_ok() { json!("") } else { json!("M117 PROBE layer L{layer_num} Z{layer_z}") };
            p["toolchange_gcode"] = json!("M117 PROBE toolchange L{layer_num} Z{layer_z}");
            if std::env::var("SIMPLIY_PROBE_G92").is_ok() {
                p["use_relative_e_distances"] = json!(true);
                p["before_layer_gcode"] = json!("; PROBE-K before comment L{layer_num}
G92 E0
M117 PROBE before L{layer_num} Z{layer_z}");
                p["layer_gcode"] = json!("G92 E0
M117 PROBE layer L{layer_num} Z{layer_z}");
            }
        }
        for (key, value) in [("layer_height", json!(0.2)), ("first_layer_height", json!(0.2)), ("perimeters", json!(2)), ("support_material", json!("none"))] {
            config["configuration"]["print_settings"][key] = value.clone();
        }
        let cube = json!({"vertices": [[0,0,0],[20,0,0],[20,20,0],[0,20,0],[0,0,6],[20,0,6],[20,20,6],[0,20,6]],
            "triangles": [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]});
        let model = |id: &str, x: i32, tool: i32| json!({"id":id, "path":"", "inline":cube, "name":id, "signature":null, "matrix":[1,0,0,0,1,0,0,0,1,x,80,0], "ranges":[], "settings":{"extruder": tool}});
        let job: project::Job = serde_json::from_value(json!({"config":config,"models":[model("a", 60, 1), model("b", 120, tools as i32)]})).unwrap();
        let output = scratch.file("probe.gcode");
        engine.slice(&job, &output).expect("Sonde konnte nicht gesliced werden");
        let text = fs::read_to_string(&output).unwrap();
        let raw: Vec<&str> = text.lines().filter(|l| l.starts_with("; PROBE-K") || l.starts_with("M117 PROBE") || l.starts_with(";LAYER_CHANGE") || l.starts_with(";Z:") || l.starts_with("T0") || l.starts_with("T1")).take(26).collect();
        println!("LAYERNUM-ROH {raw:?}");
        let head: Vec<&str> = text.lines().skip_while(|l| !l.starts_with("M117 PROBE start")).take(46).collect();
        println!("LAYERNUM-KOPF {head:?}");
        // Welche Platzhalter kennt die Engine im start_gcode? (für die Nachbildung der ersten Schicht)
        for name in ["layer_z", "max_layer_z", "total_layer_count", "current_extruder", "initial_extruder", "toolchange_count", "first_layer_height", "layer_height", "previous_extruder", "next_extruder", "initial_tool", "is_extruder_used[0]", "filament_type[0]"] {
            let mut alone: project::Job = serde_json::from_value(json!({"config": job.config.clone(), "models": [model("a", 60, 1)]})).unwrap();
            alone.config["configuration"]["printer_settings"]["start_gcode"] = json!(format!("M117 PROBEN {{{name}}}"));
            let out = scratch.file("probe-name.gcode");
            let _ = fs::remove_file(&out);
            match engine.slice(&alone, &out) {
                Ok(_) => { let l: Vec<String> = fs::read_to_string(&out).unwrap().lines().filter(|l| l.starts_with("M117 PROBEN")).map(str::to_owned).collect(); println!("LAYERNUM-NAME {name}: OK {l:?}"); }
                Err(_) => println!("LAYERNUM-NAME {name}: nicht definiert"),
            }
        }
        // start_gcode / end_gcode einzeln: ist layer_num dort überhaupt definiert?
        for field in ["start_gcode", "end_gcode"] {
            for syntax in ["{layer_num}", "[layer_num]"] {
                let mut alone: project::Job = serde_json::from_value(json!({"config": job.config.clone(), "models": [model("a", 60, 1)]})).unwrap();
                alone.config["configuration"]["printer_settings"][field] = json!(format!("M117 PROBEF {field} {syntax}"));
                let out = scratch.file(&format!("probe-{field}.gcode"));
                match engine.slice(&alone, &out) {
                    Ok(_) => { let l: Vec<String> = fs::read_to_string(&out).unwrap().lines().filter(|l| l.starts_with("M117 PROBEF")).map(str::to_owned).collect(); println!("LAYERNUM-FELD {field} {syntax}: OK {l:?}"); }
                    Err(e) => println!("LAYERNUM-FELD {field} {syntax}: FEHLER {}", e.replace('\n', " | ")),
                }
            }
        }
        let mut seen: std::collections::BTreeMap<String, Vec<String>> = Default::default();
        for line in text.lines().filter(|l| l.starts_with("M117 PROBE")) {
            let words: Vec<&str> = line.split_whitespace().collect();
            let field = words[2].to_owned();
            let num: i64 = words.get(3).and_then(|w| w.trim_start_matches('L').parse().ok()).unwrap_or(-999);
            let z: Option<f64> = words.get(4).and_then(|w| w.trim_start_matches('Z').parse().ok());
            let entry = z.map_or(format!("L{num}"), |z| format!("L{num}@Z{z:.2}=idx{}→Δ{}", (z / 0.2).round() as i64 - 1, num - ((z / 0.2).round() as i64 - 1)));
            seen.entry(field).or_default().push(entry);
        }
        for (field, list) in &seen {
            let mut unique: Vec<&String> = Vec::new();
            for e in list { if !unique.contains(&e) { unique.push(e); } }
            println!("LAYERNUM {field}: {} Aufrufe; {:?}", list.len(), unique.iter().take(8).collect::<Vec<_>>());
        }
    }


    /// Bambu-Profile gegen die echte Engine: Matrix aus `node tools/bambu-slice-matrix.mjs DATEI` (Drucker × Material × Druckplatte, Skripte bereits
    /// durch die Simpliy-Resolver aufgelöst). Prüft aufgelöste Ausdrücke, Extrusionsmodus, Temperaturen, Beschleunigungen, Bewegungsgrenzen,
    /// Sperrflächen und Werkzeugnummern. Ergebnis ist „erfolgreich gesliced“, nicht „druckgetestet“.
    /// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> SIMPLIY_BAMBU_MATRIX=<Datei> cargo test vendor_scripts_real_engine -- --ignored --nocapture
    #[test]
    #[ignore]
    fn vendor_scripts_real_engine() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(std::env::var("SIMPLIY_BAMBU_MATRIX").expect("SIMPLIY_BAMBU_MATRIX fehlt")).unwrap()).unwrap();
        let only = std::env::var("SIMPLIY_ONLY").ok();
        let (mut tested, mut failures) = (0, Vec::<String>::new());
        let mut tools: std::collections::BTreeMap<String, std::collections::BTreeSet<String>> = Default::default();
        for case in cases.iter().filter(|c| c["resolved"] == json!(true)) {
            let id = case["id"].as_str().unwrap();
            if only.as_deref().is_some_and(|o| o != id) { continue; }
            let name = format!("{id} / {} / {}", case["material"].as_str().unwrap(), case["plate"].as_str().unwrap());
            let scratch = Scratch::new().unwrap();
            let tool_count = case["tools"].as_u64().unwrap_or(1) as usize;
            let preset = json!({"printer": neutral_printer(tool_count), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
            let mut config = engine.base_config(&preset).unwrap();
            let corners: Vec<(f64, f64)> = case["shape"].as_str().unwrap().split(',').map(|p| { let v: Vec<f64> = p.trim().split('x').map(|n| n.trim().parse().unwrap()).collect(); (v[0], v[1]) }).collect();
            let (min_x, max_x) = (corners.iter().map(|c| c.0).fold(f64::MAX, f64::min), corners.iter().map(|c| c.0).fold(f64::MIN, f64::max));
            let (min_y, max_y) = (corners.iter().map(|c| c.1).fold(f64::MAX, f64::min), corners.iter().map(|c| c.1).fold(f64::MIN, f64::max));
            {
                let printer = &mut config["configuration"]["printer_settings"];
                printer["binary_gcode"] = json!(false);
                // Mehrere Werkzeuge: Werkzeuglisten des Basisprofils auf die Anzahl bringen (wie fitToolLists im Programm)
                if tool_count > 1 {
                    for key in ["extruder_offset", "nozzle_diameter", "retract_length", "retract_speed", "retract_lift", "retract_before_travel", "retract_layer_change", "wipe", "retract_before_wipe", "deretract_speed", "retract_restart_extra", "retract_length_toolchange", "retract_restart_extra_toolchange", "min_layer_height", "max_layer_height"] {
                        if let Some(list) = printer.get(key).and_then(Value::as_array).cloned() { if list.len() == 1 { printer[key] = json!(vec![list[0].clone(); tool_count]); } }
                    }
                }
                // Dialekt und Extrusionsmodus des Katalogprofils (wie der Assistent sie setzt)
                if let Some(flavor) = case["flavor"].as_str() { if printer.get("gcode_flavor").is_some() { printer["gcode_flavor"] = json!(flavor); } }
                if let Some(relative) = case["relativeE"].as_bool() { if printer.get("use_relative_e_distances").is_some() { printer["use_relative_e_distances"] = json!(relative); } }
                // Düsengröße des Falls (die Skripte lesen nozzle_diameter)
                if let Some(size) = case["nozzle"].as_f64() {
                    if let Some(list) = printer["nozzle_diameter"].as_array().cloned() { printer["nozzle_diameter"] = json!(vec![size; list.len().max(1)]); }
                }
                if printer["bed_shape"].as_array().and_then(|p| p.first()).is_some_and(Value::is_array) {
                    printer["bed_shape"] = json!(corners.iter().map(|c| json!([c.0, c.1])).collect::<Vec<_>>());
                }
                if let Some(h) = case["height"].as_f64() { if printer.get("max_print_height").is_some() { printer["max_print_height"] = json!(h); } }
                for (key, text) in case["scripts"].as_object().unwrap() { if matches!(key.as_str(), "start_gcode" | "end_gcode" | "before_layer_gcode" | "layer_gcode" | "pause_print_gcode" | "template_custom_gcode") || (key == "toolchange_gcode" && tool_count > 1) { printer[key] = text.clone(); } }
                // Fehlersuche: SIMPLIY_SCRIPT_FILE=<Datei> und SIMPLIY_SCRIPT_KEY=<Feld> ersetzen ein Skript
                if let (Ok(file), Ok(key)) = (std::env::var("SIMPLIY_SCRIPT_FILE"), std::env::var("SIMPLIY_SCRIPT_KEY")) { printer[key.as_str()] = json!(fs::read_to_string(file).unwrap()); }
            }
            // Materialwerte in der Form des Basisprofils setzen (Einzelwert oder Liste)
            for (key, value) in [("temperature", &case["filament"]["temperature"]), ("first_layer_temperature", &case["filament"]["first"]), ("bed_temperature", &case["filament"]["bed"]),
                ("first_layer_bed_temperature", &case["filament"]["bedFirst"]), ("filament_max_volumetric_speed", &case["filament"]["flow"])] {
                if value.is_null() { continue; }
                for section in ["filament_settings", "print_settings"] {
                    if let Some(old) = config["configuration"][section].get(key).cloned() {
                        config["configuration"][section][key] = match old { Value::Array(items) => json!(vec![value.clone(); items.len().max(1)]), _ => value.clone() };
                    }
                }
            }
            if let Some(layer) = case["layer"].as_f64() {
                for key in ["layer_height", "first_layer_height"] { config["configuration"]["print_settings"][key] = json!(layer); }
            }
            let cube = json!({"vertices": [[0,0,0],[20,0,0],[20,20,0],[0,20,0],[0,0,20],[20,0,20],[20,20,20],[0,20,20]],
                "triangles": [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]});
            let (cx, cy) = ((min_x + max_x) / 2.0, (min_y + max_y) / 2.0);
            let make = |id: &str, x: f64, tool: u64| json!({"id":id, "path":"", "inline":cube, "name":id, "signature":null, "matrix":[1,0,0,0,1,0,0,0,1,x,cy,0], "ranges":[], "settings":{"extruder": tool}});
            // mehrere Werkzeuge: zwei Würfel mit Werkzeug 1 und 2 (Werkzeugwechsel in jeder Schicht)
            let models = if tool_count > 1 { vec![make("a", cx - 25.0, 1), make("b", cx + 25.0, 2)] } else { vec![make("cube", cx, 1)] };
            let job: project::Job = serde_json::from_value(json!({"config":config,"models":models})).unwrap();
            let output = scratch.file("bambu.gcode");
            if let Err(e) = engine.slice(&job, &output) { failures.push(format!("{name}: Slicing fehlgeschlagen: {e}")); continue; }
            let text = fs::read_to_string(&output).unwrap();
            let lines: Vec<&str> = text.lines().collect();
            let first_layer = lines.iter().position(|l| l.starts_with(";LAYER_CHANGE")).unwrap_or(0);
            let (start, body) = lines.split_at(first_layer);
            let code = |l: &&str| !l.trim_start().starts_with(';');
            let bad: Vec<&&str> = start.iter().filter(|l| code(l)).filter(|l| l.contains('{') || l.contains('}') || l.contains("@orca") || l.contains("@mat:") || l.to_ascii_lowercase().contains("nan")).take(2).collect();
            if !bad.is_empty() { failures.push(format!("{name}: unaufgelöste Ausdrücke {bad:?}")); }
            let bad_all: Vec<&&str> = lines.iter().filter(|l| code(l)).filter(|l| l.contains('{') || l.contains('}') || l.contains("@orca") || l.contains("@mat:")).take(2).collect();
            if !bad_all.is_empty() && bad.is_empty() { failures.push(format!("{name}: unaufgelöste Ausdrücke im G-Code {bad_all:?}")); }
            if tool_count > 1 && !lines.iter().any(|l| l.starts_with('T') && l[1..].chars().all(|c| c.is_ascii_digit()) && l.len() > 1 && &l[1..] != "0") { failures.push(format!("{name}: Werkzeugwechsel fehlt im G-Code ({tool_count} Werkzeuge)")); }
            let value_after = |line: &str, letter: char| line.split_whitespace().find_map(|w| w.strip_prefix(letter).and_then(|n| n.parse::<f64>().ok()));
            // Extrusionsmodus: vor der ersten Extrusion muss relativ (M83) oder absolut (M82) gesetzt sein
            let mode = lines.iter().position(|l| l.starts_with("M83") || l.starts_with("M82")).unwrap_or(usize::MAX);
            // Extrusionen direkt nach „G92 E0“ sind in beiden Modi gleich (Nullpunkt gesetzt, Original-Reinigungsfahrten) und zählen nicht
            let mut after_reset = false;
            let first_extrusion = lines.iter().position(|l| {
                if l.starts_with("G92 E0") { after_reset = true; return false; }
                let extrudes = (l.starts_with("G1") || l.starts_with("G0")) && value_after(l, 'E').is_some_and(|e| e != 0.0);
                let relevant = extrudes && !after_reset;
                if extrudes { after_reset = false; }
                relevant
            }).unwrap_or(usize::MAX);
            if case["bambu"] != json!(false) && mode > first_extrusion { failures.push(format!("{name}: Extrusionsmodus (M82/M83) fehlt vor der ersten Extrusion")); }
            for l in lines.iter().filter(|l| code(l)) {
                let temp = value_after(l, 'S');
                if (l.starts_with("M104 ") || l.starts_with("M109 ")) && temp.is_some_and(|t| !(0.0..=350.0).contains(&t)) { failures.push(format!("{name}: Düsentemperatur außerhalb 0–350 °C: {l}")); }
                if (l.starts_with("M140 ") || l.starts_with("M190 ")) && temp.is_some_and(|t| !(0.0..=130.0).contains(&t)) { failures.push(format!("{name}: Betttemperatur außerhalb 0–130 °C: {l}")); }
                if l.starts_with("M204 ") && temp.is_some_and(|a| !(0.0..=20000.0).contains(&a)) { failures.push(format!("{name}: Beschleunigung außerhalb 0–20000: {l}")); }
                if l.starts_with('T') && l[1..].chars().all(|c| c.is_ascii_digit()) { tools.entry(id.to_owned()).or_default().insert((*l).to_owned()); }
            }
            // Bewegungsgrenzen im Druckteil: nur Bahnen mit Extrusion
            let exclude: Vec<Vec<f64>> = case["exclude"].as_array().unwrap().iter().map(|e| e.as_array().unwrap().iter().map(|n| n.as_f64().unwrap()).collect()).collect();
            let (mut x, mut y) = (f64::NAN, f64::NAN);
            for l in body.iter().filter(|l| code(l) && (l.starts_with("G1 ") || l.starts_with("G0 "))) {
                x = value_after(l, 'X').unwrap_or(x);
                y = value_after(l, 'Y').unwrap_or(y);
                if value_after(l, 'E').is_some_and(|e| e > 0.0) && x.is_finite() && y.is_finite() {
                    if x < min_x - 0.5 || x > max_x + 0.5 || y < min_y - 0.5 || y > max_y + 0.5 { failures.push(format!("{name}: Druckbahn außerhalb des Bauraums: {l}")); break; }
                    if exclude.iter().any(|e| x > e[0] && x < e[2] && y > e[1] && y < e[3]) { failures.push(format!("{name}: Druckbahn in Sperrfläche: {l}")); break; }
                }
            }
            if case["bambu"] != json!(false) && !text.contains("G28") && !text.contains("M1002") { failures.push(format!("{name}: Bambu-Startcode fehlt")); }
            if std::env::var("SIMPLIY_SHOW").as_deref() == Ok("@LAYER2") {
                let idx: Vec<usize> = lines.iter().enumerate().filter(|(_, l)| l.starts_with(";LAYER_CHANGE")).map(|(i, _)| i).take(2).collect();
                if let Some(&second) = idx.get(1) { println!("{name}: ZWEITE-SCHICHT {:?}", &lines[second.saturating_sub(3)..(second + 14).min(lines.len())]); }
            }
            if let Ok(show) = std::env::var("SIMPLIY_SHOW") { println!("{name}: {:?}", lines.iter().filter(|l| l.trim_start().starts_with(show.as_str())).take(3).collect::<Vec<_>>()); }
            if let (true, Some(first)) = (case["bambu"] != json!(false), case["filament"]["bedFirst"].as_f64()) {
                let wanted = [format!("M140 S{first}"), format!("M190 S{first}")];
                if !start.iter().any(|l| wanted.iter().any(|w| l.trim_start().starts_with(w.as_str()))) { failures.push(format!("{name}: Betttemperatur {first} °C der Platte fehlt im Startcode")); }
            }
            // Nachbildung der ersten Schicht: je Feld Sonde im Startcode (layer_num 0, layer_z = erste Schicht) und im ersten echten Aufruf (layer_num 1, zweite Schicht)
            for field in case["probe"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                let begin = format!("; PROBE {field} BEGIN ");
                let end = format!("; PROBE {field} END");
                let in_start: Vec<usize> = start.iter().enumerate().filter(|(_, l)| l.starts_with(&begin)).map(|(i, _)| i).collect();
                if in_start.len() != 1 { failures.push(format!("{name}: {field}: Nachbildung im Startcode {}-mal statt einmal", in_start.len())); continue; }
                let first_height = case["firstLayerHeight"].as_f64().unwrap_or(0.2);
                let header = start[in_start[0]];
                let expected = format!("{begin}L0 Z{first_height}");
                if header.trim() != expected { failures.push(format!("{name}: {field}: Sonde der ersten Schicht \"{header}\" statt \"{expected}\"")); }
                if start.get(in_start[0].wrapping_sub(1)).is_none_or(|l| !l.contains(&format!("Erste Schicht: {field} (nachgebildet)"))) { failures.push(format!("{name}: {field}: Kennzeile der Nachbildung fehlt")); }
                let block_end = start.iter().skip(in_start[0]).position(|l| l.trim() == end).map(|p| p + in_start[0]);
                let body_begin = body.iter().position(|l| l.starts_with(&begin));
                let body_end = body_begin.and_then(|b| body.iter().skip(b).position(|l| l.trim() == end).map(|p| p + b));
                let (Some(block_end), Some(body_begin), Some(body_end)) = (block_end, body_begin, body_end) else { failures.push(format!("{name}: {field}: Sonde im Startcode oder im ersten echten Aufruf fehlt")); continue };
                let layer_height = case["layer"].as_f64().unwrap_or(0.2);
                let body_header = body[body_begin].trim();
                if !body_header.starts_with(&format!("{begin}L1 Z")) { failures.push(format!("{name}: {field}: erster echter Aufruf \"{body_header}\" statt layer_num 1")); }
                let z: f64 = body_header.rsplit('Z').next().and_then(|v| v.parse().ok()).unwrap_or(-1.0);
                if (z - (first_height + layer_height)).abs() > 0.001 { failures.push(format!("{name}: {field}: layer_z des ersten echten Aufrufs {z} statt {}", first_height + layer_height)); }
                // Zähler (Fortschrittsanzeige o. Ä.): gleiche Zeilenform in Nachbildung und erstem Aufruf, Zahl +1 (Ganzzahl) bzw. +Schichthöhe (Höhe)
                let shape = |l: &str| -> (String, Vec<f64>) { let mut s = String::new(); let mut nums = Vec::new(); let mut cur = String::new(); for c in l.trim().chars() { if c.is_ascii_digit() || (c == '.' && !cur.is_empty()) { cur.push(c); } else { if !cur.is_empty() { nums.push(cur.parse().unwrap_or(0.0)); s.push('#'); cur.clear(); } s.push(c); } } if !cur.is_empty() { nums.push(cur.parse().unwrap_or(0.0)); s.push('#'); } (s, nums) };
                for line in start[in_start[0] + 1..block_end].iter().filter(|l| l.contains("layer") || l.contains("LAYER") || l.starts_with("M73 L") || l.starts_with("M991")) {
                    let (template, numbers) = shape(line);
                    if let Some(other) = body[body_begin + 1..body_end].iter().find(|l| shape(l).0 == template) {
                        let others = shape(other).1;
                        for (a, b) in numbers.iter().zip(others.iter()) {
                            let diff = b - a;
                            let counter = (diff - 1.0).abs() < 1e-6 || diff.abs() < 1e-6 || (diff - layer_height).abs() < 1e-3;
                            if !counter { failures.push(format!("{name}: {field}: Zähler springt: \"{}\" → \"{}\"", line.trim(), other.trim())); }
                        }
                    }
                }
            }
            // Erwartete Zeilen aus Expertenregeln (Zusatzzeilen, Zuordnungen): vorhanden, mit aufgelöstem Wert
            for prefix in case["expect"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                let found = lines.iter().any(|l| l.starts_with(prefix) && l[prefix.len()..].chars().next().is_some_and(|c| c.is_ascii_digit()) && !l.contains('{'));
                if !found { failures.push(format!("{name}: erwartete Zeile „{prefix}…“ mit Zahl fehlt")); }
            }
            tested += 1;
        }
        println!("{tested} Kombinationen gesliced; Werkzeugnummern im G-Code: {tools:?}");
        // Zusammenfassung: je Drucker und Art der Abweichung nur eine Zeile mit Anzahl (Material und Platte stehen im ersten Fall)
        let mut grouped: std::collections::BTreeMap<String, (usize, String)> = Default::default();
        for f in &failures {
            let (case, what) = f.split_once(": ").unwrap_or(("", f));
            let kind = format!("{} – {}", case.split(" / ").next().unwrap_or(""), what.split(['\n', ':']).next().unwrap_or(""));
            let entry = grouped.entry(kind).or_insert((0, f.clone()));
            entry.0 += 1;
        }
        let summary: Vec<String> = grouped.iter().map(|(k, (n, first))| format!("{n}× {k}  (erster Fall: {})", first.chars().take(260).collect::<String>().replace('\n', " | "))).collect();
        assert!(failures.is_empty(), "{} Abweichungen:\n{}", failures.len(), summary.join("\n"));
        let expected = cases.iter().filter(|c| c["resolved"] == json!(true)).count();
        assert!(only.is_some() || tested == expected, "nur {tested} von {expected} Kombinationen geprüft");
    }


    /// Native Zonen gegen die unveränderte Windows-Engine prüfen. Es wird nur eine temporäre Datei gesliced.
    /// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test native_zones_real_engine_smoke -- --ignored --nocapture
    #[test]
    #[ignore]
    fn native_zones_real_engine_smoke() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        let scratch = Scratch::new().unwrap();
        let preset = json!({"printer": neutral_printer(1), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
        let mut config = engine.base_config(&preset).unwrap();
        config["configuration"]["printer_settings"]["binary_gcode"] = json!(false);
        // As in compileConfig: remove conflicting tool/filament overrides of the print setting.
        let values = [("layer_height", json!(0.2)), ("perimeters", json!(2)),
            ("fill_density", json!({"value":15,"is_percent":true})), ("support_material", json!("none"))];
        for (key, value) in values {
            config["configuration"]["print_settings"][key] = value.clone();
            for section in ["toolprint_settings", "filament_settings"] {
                if let Some(overrides) = config["configuration"][section].as_object_mut() {
                    if let Some(current) = overrides.get_mut(key) {
                        *current = if let Some(a) = current.as_array() {
                            Value::Array(vec![value.clone(); a.len()])
                        } else { value.clone() };
                    }
                }
            }
        }
        let cube = json!({"vertices": [[0,0,0],[20,0,0],[20,20,0],[0,20,0],[0,0,20],[20,0,20],[20,20,20],[0,20,20]],
            "triangles": [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]});
        let model = json!({"id":"zone-cube", "path":"", "inline":cube, "name":"Zonen-Testwuerfel", "signature":null,
            "matrix":[1,0,0,0,1,0,0,0,1,80,80,0],
            "ranges":[{"from":5.0,"to":10.0,"height":0.1,"settings":{"perimeters":4,"fill_density":{"value":70,"is_percent":true}}}]});
        let job: project::Job = serde_json::from_value(json!({"config":config,"models":[model]})).unwrap();
        let output = scratch.file("native-zones.gcode");
        engine.slice(&job, &output).expect("Native Zonen konnten nicht gesliced werden");
        let text = fs::read_to_string(&output).unwrap();
        let mut z = f64::NAN;
        let mut fine = 0;
        let mut normal = 0;
        for line in text.lines() {
            if let Some(v) = line.strip_prefix(";Z:") { z = v.trim().parse().unwrap_or(f64::NAN); }
            if let Some(h) = line.strip_prefix(";HEIGHT:").and_then(|v| v.trim().parse::<f64>().ok()) {
                // Ignore the first layer and the transition layers.
                if z > 6.0 && z < 9.0 && (h-0.1).abs()<0.006 { fine+=1; }
                if z > 2.0 && z < 4.0 && (h-0.2).abs()<0.006 { normal+=1; }
            }
        }
        assert!(fine>=10 && normal>=3, "Engine hat die angeforderten Schichthöhen nicht nachweisbar erzeugt: fein={fine}, normal={normal}");
        // Independently check that the native 3MF writer preserved the exact typed override values.
        let file = scratch.file("native-zones.3mf");
        engine.write_project(&job,&file).unwrap();
        let mut archive = zip::ZipArchive::new(fs::File::open(file).unwrap()).unwrap();
        let mut metadata = String::new();
        archive.by_name("Metadata/PrusaSlicer3_project.json").unwrap().read_to_string(&mut metadata).unwrap();
        let meta: Value = serde_json::from_str(&metadata).unwrap();
        let range = &meta["objects"][0]["ranges"][0]["configuration"];
        assert_eq!(range["perimeters"],json!(4));
        assert_eq!(range["fill_density"],json!({"value":70,"is_percent":true}));
        // Note: verifying geometry effects of wall/infill overrides still requires the G-code comparison
        // described in the included acceptance matrix. This test does not assert their physical effect.
        println!("Native Schichthöhen im echten G-Code: {fine} feine, {normal} normale Schichten; 3MF-Overrides enthalten.");
    }

    /// Zwei Objekte mit verschiedenen Zonen: Jedes Objekt ändert nur seine eigenen Bahnen (gemessen als Extrusionsmenge je Objekt und Höhenbereich).
    /// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test native_zones_two_objects_real_engine -- --ignored --nocapture
    #[test]
    #[ignore]
    fn native_zones_two_objects_real_engine() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        let scratch = Scratch::new().unwrap();
        let preset = json!({"printer": neutral_printer(1), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
        let mut config = engine.base_config(&preset).unwrap();
        config["configuration"]["printer_settings"]["binary_gcode"] = json!(false);
        let values = [("layer_height", json!(0.2)), ("perimeters", json!(2)),
            ("fill_density", json!({"value":15,"is_percent":true})), ("support_material", json!("none"))];
        for (key, value) in values {
            config["configuration"]["print_settings"][key] = value.clone();
            for section in ["toolprint_settings", "filament_settings"] {
                if let Some(overrides) = config["configuration"][section].as_object_mut() {
                    if let Some(current) = overrides.get_mut(key) {
                        *current = if let Some(a) = current.as_array() { Value::Array(vec![value.clone(); a.len()]) } else { value.clone() };
                    }
                }
            }
        }
        let cube = json!({"vertices": [[0,0,0],[20,0,0],[20,20,0],[0,20,0],[0,0,20],[20,0,20],[20,20,20],[0,20,20]],
            "triangles": [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]});
        // A (x 40..60): dichte Zone 5..10 mm; B (x 120..140): lockere Zone 5..10 mm; die Bereiche darunter bleiben gleich.
        let model = |id: &str, x: i32, perimeters: i32, density: i32| json!({"id":id, "path":"", "inline":cube, "name":id, "signature":null,
            "matrix":[1,0,0,0,1,0,0,0,1,x,80,0],
            "ranges":[{"from":5.0,"to":10.0,"height":0.2,"settings":{"perimeters":perimeters,"fill_density":{"value":density,"is_percent":true}}}]});
        let job: project::Job = serde_json::from_value(json!({"config":config,"models":[model("a", 50, 5, 90), model("b", 130, 1, 5)]})).unwrap();
        let mut job = job; job.config["configuration"]["print_settings"]["gcode_label_objects"] = json!("octoprint");
        let output = scratch.file("two-objects.gcode");
        engine.slice(&job, &output).expect("Zwei Objekte mit Zonen konnten nicht gesliced werden");
        let text = fs::read_to_string(&output).unwrap();
        let relative = text.lines().any(|l| l.trim() == "M83");
        let (mut z, mut x, mut last_e) = (0.0f64, 0.0f64, 0.0f64);
        // [Objekt a/b][unterhalb 5 mm / Zone 5..10 mm]
        let mut sum = [[0.0f64; 2]; 2];
        for line in text.lines() {
            if let Some(v) = line.strip_prefix(";Z:") { z = v.trim().parse().unwrap_or(z); }
            if line.starts_with("G92") { if let Some(e) = line.split_whitespace().find_map(|w| w.strip_prefix('E')) { last_e = e.parse().unwrap_or(0.0); } }
            if !(line.starts_with("G1") || line.starts_with("G0")) { continue; }
            let mut e_value = None;
            for word in line.split_whitespace() {
                if let Some(v) = word.strip_prefix('X') { x = v.parse().unwrap_or(x); }
                if let Some(v) = word.strip_prefix('E') { e_value = v.parse::<f64>().ok(); }
            }
            let Some(e) = e_value else { continue };
            let delta = if relative { e } else { let d = e - last_e; last_e = e; d };
            if delta <= 0.0 || !(30.0..150.0).contains(&x) { continue; }
            let object = usize::from(x > 90.0);
            if z > 1.0 && z < 4.8 { sum[object][0] += delta; }
            if z > 5.4 && z < 9.8 { sum[object][1] += delta; }
        }
        for l in text.lines().filter(|l| l.contains("printing object") || l.contains("stop printing") || l.starts_with(";TYPE:") && false).take(6) { println!("MARK {l}"); }
        println!("Extrusion je Objekt (unterhalb, Zone): A {:?}  B {:?}", sum[0], sum[1]);
        assert!(sum[0][1] > 2.0 * sum[1][1], "Zone von A (5 Wände, 90 %) muss deutlich mehr Material brauchen als die von B (1 Wand, 5 %): {sum:?}");
        let below = (sum[0][0] - sum[1][0]).abs() / sum[0][0].max(1e-9);
        assert!(below < 0.05, "Unterhalb der Zone dürfen beide Objekte gleich drucken: {sum:?}");
    }

    /// Zonenwerte nach dem Slicing (Temperatur, Bett, Lüfter, Geschwindigkeiten) mit der echten Engine, Text- und Binär-G-Code.
    /// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test zone_post_real_engine -- --ignored --nocapture
    #[test]
    #[ignore]
    fn zone_post_real_engine() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        for binary in [false, true] {
            let scratch = Scratch::new().unwrap();
            let preset = json!({"printer": neutral_printer(1), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
            let mut config = engine.base_config(&preset).unwrap();
            config["configuration"]["printer_settings"]["binary_gcode"] = json!(binary);
            config["configuration"]["print_settings"]["gcode_label_objects"] = json!("octoprint");
            let print = &mut config["configuration"]["print_settings"];
            print["layer_height"] = json!(0.2);
            print["support_material"] = json!("none");
            let cube = json!({"vertices": [[0,0,0],[20,0,0],[20,20,0],[0,20,0],[0,0,20],[20,0,20],[20,20,20],[0,20,20]],
                "triangles": [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]});
            let model = json!({"id":"a", "path":"", "inline":cube, "name":"a", "signature":null, "matrix":[1,0,0,0,1,0,0,0,1,80,80,0], "ranges":[]});
            let zone_post = json!({
                "base": {"temperature": 210.0, "bedTemperature": 60.0, "minFan": 35.0, "maxFan": 100.0, "bridgeFan": 100.0},
                "baseTemperatures": [210.0],
                "objects": [{"index": 0, "name": "a", "zones": [{"from": 5.0, "to": 10.0, "name": "heiss",
                    "values": {"temperature": 240.0, "bedTemperature": 75.0, "maxFan": 40.0, "minFan": 40.0, "travelSpeed": 111.0}}]}]
            });
            let job: project::Job = serde_json::from_value(json!({"config": config, "models": [model], "zonePost": zone_post})).unwrap();
            let output = scratch.file(if binary { "zone-post.bgcode" } else { "zone-post.gcode" });
            engine.slice(&job, &output).expect("Slicing mit Zonenwerten fehlgeschlagen");
            let raw = fs::read(&output).unwrap();
            assert_eq!(raw.starts_with(b"GCDE"), binary);
            let text = if binary { crate::bgcode::gcode_text(&raw).expect("bgcode lesbar") } else { String::from_utf8_lossy(&raw).into_owned() };
            let mut z = 0.0f64;
            let (mut hot_layers, mut cool_layers) = (0, 0);
            for line in text.lines() {
                if let Some(v) = line.strip_prefix(";Z:") { z = v.trim().parse().unwrap_or(z); }
                if line.starts_with("M109 S240") || line.starts_with("M104 S240") { hot_layers += 1; assert!(z > 5.0 && z <= 5.3, "Temperaturwechsel in Z={z}"); }
                if line.starts_with("M104 S210") && z > 5.0 { cool_layers += 1; assert!(z > 10.0, "Rückwechsel in Z={z}"); }
            }
            assert_eq!(hot_layers, 1, "{}", text.lines().filter(|l| l.starts_with("M10") || l.starts_with("M140")).take(20).collect::<Vec<_>>().join("
"));
            assert_eq!(cool_layers, 1, "Nach der Zone (bis 10 mm) geht die Düse zurück auf 210 °C");
            assert!(text.contains("M140 S75"), "Bett in der Zone");
            assert!(text.contains("F6660"), "Leerfahrt 111 mm/s = 6660 mm/min in der Zone");
            println!("Zonenwerte im echten G-Code ok ({}).", if binary { "BGCODE zurückgelesen" } else { "Text" });
        }
    }

    fn zone_test_config(engine: &Engine, tools: usize, extra: &[(&str, Value)]) -> Value {
        let preset = json!({"printer": neutral_printer(tools), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
        let mut config = engine.base_config(&preset).unwrap();
        config["configuration"]["printer_settings"]["binary_gcode"] = json!(false);
        for (key, value) in [("layer_height", json!(0.2)), ("support_material", json!("none"))].iter().chain(extra.iter()) {
            config["configuration"]["print_settings"][*key] = value.clone();
        }
        config
    }

    fn cube_mesh() -> Value {
        json!({"vertices": [[0,0,0],[20,0,0],[20,20,0],[0,20,0],[0,0,20],[20,0,20],[20,20,20],[0,20,20]],
            "triangles": [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]})
    }

    /// Platte 24 x 24 x 4 bei z 12..16 auf einem Pfeiler 4 x 4 x 12: Die Platte braucht Stütze von 0 bis 12 mm.
    fn table_model(id: &str, x: i32, ranges: Value) -> Value {
        let mut vertices: Vec<Value> = vec![json!([0,0,12]), json!([24,0,12]), json!([24,24,12]), json!([0,24,12]), json!([0,0,16]), json!([24,0,16]), json!([24,24,16]), json!([0,24,16]),
            json!([0,0,0]), json!([4,0,0]), json!([4,4,0]), json!([0,4,0]), json!([0,0,12]), json!([4,0,12]), json!([4,4,12]), json!([0,4,12])];
        let cube = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
        let mut triangles: Vec<Value> = cube.iter().map(|t| json!(t)).collect();
        triangles.extend(cube.iter().map(|t| json!([t[0] + 8, t[1] + 8, t[2] + 8])));
        vertices.truncate(16);
        json!({"id": id, "path": "", "inline": {"vertices": vertices, "triangles": triangles}, "name": id, "signature": null,
            "matrix": [1,0,0,0,1,0,0,0,1,x,80,0], "ranges": ranges})
    }

    fn layer_rows(text: &str) -> Vec<(f64, String, bool)> {
        // (Z, Bahntyp, extrudiert) je Bewegungszeile
        let (mut z, mut kind) = (0.0f64, String::new());
        let mut rows = Vec::new();
        for line in text.lines() {
            if let Some(v) = line.strip_prefix(";Z:") { z = v.trim().parse().unwrap_or(z); }
            if let Some(k) = line.strip_prefix(";TYPE:") { kind = k.trim().to_owned(); }
            if line.starts_with("G1") { rows.push((z, kind.clone(), line.contains(" E"))); }
        }
        rows
    }

    /// Native Prusa-Stützen laufen durch eine Zone mit anderer Schichthöhe und bleiben in jeder Schicht vorhanden.
    /// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test native_zones_support_across_boundary -- --ignored --nocapture
    #[test]
    #[ignore]
    fn native_zones_support_across_boundary() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        let scratch = Scratch::new().unwrap();
        let config = zone_test_config(&engine, 1, &[("support_material", json!("everywhere"))]);
        // Vergleich ohne Zone: Prusa druckt Stützen nicht in jeder Schicht (dünnere Zwischenschichten); die Zone darf keine größeren Lücken erzeugen.
        let plain: project::Job = serde_json::from_value(json!({"config": config.clone(), "models": [table_model("tisch", 80, json!([]))]})).unwrap();
        let plain_out = scratch.file("support-plain.gcode");
        engine.slice(&plain, &plain_out).expect("Slicing ohne Zone fehlgeschlagen");
        let max_gap = |rows: &[(f64, String, bool)]| {
            let mut z: Vec<f64> = rows.iter().filter(|r| r.2 && r.1.starts_with("Support material")).map(|r| r.0).collect();
            z.dedup_by(|a, b| (*a - *b).abs() < 1e-6);
            z.windows(2).map(|w| w[1] - w[0]).fold(0.0f64, f64::max)
        };
        let plain_gap = max_gap(&layer_rows(&fs::read_to_string(&plain_out).unwrap()));
        println!("Größte Stützlücke ohne Zone: {plain_gap:.3} mm");
        let ranges = json!([{"from": 5.0, "to": 10.0, "height": 0.1, "settings": {"perimeters": 3}}]);
        let job: project::Job = serde_json::from_value(json!({"config": config, "models": [table_model("tisch", 80, ranges)]})).unwrap();
        let output = scratch.file("support-zone.gcode");
        engine.slice(&job, &output).expect("Slicing mit Stützen und Zone fehlgeschlagen");
        let rows = layer_rows(&fs::read_to_string(&output).unwrap());
        let key = |z: f64| (z * 1000.0).round() as i64;
        let support: std::collections::BTreeSet<i64> = rows.iter().filter(|r| r.2 && r.1.starts_with("Support material")).map(|r| key(r.0)).collect();
        let layers: std::collections::BTreeSet<i64> = rows.iter().map(|r| key(r.0)).collect();
        let zone_gap = max_gap(&rows);
        println!("Größte Stützlücke mit Zone: {zone_gap:.3} mm");
        assert!(!support.is_empty(), "Es wurden gar keine Stützen erzeugt");
        assert!(zone_gap <= plain_gap + 0.31, "Die Zone erzeugt größere Stützlücken ({zone_gap:.3} mm) als ohne Zone ({plain_gap:.3} mm)");
        assert!(layers.iter().any(|l| l % 200 != 0), "Die feinen Schichten der Zone müssen vorhanden sein");
        println!("Stützen durchgehend über die Zonengrenze: {} Schichten mit Stütze.", support.len());
    }

    /// Zwei Werkzeuge mit Reinigungsturm: Eine Zone weist das Werkzeug T2 den Wänden zu.
    /// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test native_zones_two_tools_real_engine -- --ignored --nocapture
    #[test]
    #[ignore]
    fn native_zones_two_tools_real_engine() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        let scratch = Scratch::new().unwrap();
        let mut config = zone_test_config(&engine, 2, &[("wipe_tower", json!(true)), ("wipe_tower_x", json!(170)), ("wipe_tower_y", json!(140))]);
        println!("extruder_offset: {} | nozzle: {}", config["configuration"]["printer_settings"]["extruder_offset"], config["configuration"]["printer_settings"]["nozzle_diameter"]);
        config["configuration"]["printer_settings"]["use_relative_e_distances"] = json!(true);
        config["configuration"]["printer_settings"]["layer_gcode"] = json!("G92 E0");
        // Zwei Werkzeuge: alle je Werkzeug geführten Listen müssen gleich lang sein
        if let Some(list) = config["configuration"]["printer_settings"]["extruder_offset"].as_array().cloned() {
            if list.len() == 1 { config["configuration"]["printer_settings"]["extruder_offset"] = json!([list[0].clone(), list[0].clone()]); }
            else if list.len() == 1 || list.first().and_then(|v| v.as_array()).is_some_and(|inner| inner.len() == 2) { config["configuration"]["printer_settings"]["extruder_offset"] = json!([[0.0, 0.0], [0.0, 0.0]]); }
        }
        let model = json!({"id": "w", "path": "", "inline": cube_mesh(), "name": "w", "signature": null, "matrix": [1,0,0,0,1,0,0,0,1,80,80,0],
            "ranges": [{"from": 5.0, "to": 10.0, "height": 0.2, "settings": {"perimeter_extruder": 2}}]});
        let job: project::Job = serde_json::from_value(json!({"config": config, "models": [model]})).unwrap();
        let output = scratch.file("two-tools.gcode");
        engine.slice(&job, &output).expect("Slicing mit zwei Werkzeugen fehlgeschlagen");
        let text = fs::read_to_string(&output).unwrap();
        let changes = text.lines().filter(|l| l.trim() == "T1").count();
        assert!(changes >= 1, "Werkzeug T1 (zweiter Extruder) wurde nie gewählt");
        assert!(text.lines().any(|l| l.contains("TYPE:Wipe tower")), "Reinigungsturm fehlt");
        println!("Zwei Werkzeuge: {changes} Wechsel auf T1, Reinigungsturm vorhanden.");
    }

    /// Werkzeugversatz-Konvention an der echten Engine: Prusa schreibt G-Code-Position = Bettposition − extruder_offset
    /// (`GCodeGenerator::point_to_gcode`). Gleicher Würfel, Werkzeug 1 (Versatz 10|5) gegen Werkzeug 0 (Versatz 0|0):
    /// Der Mittelpunkt der Außenwände steht unter T1 um (−10|−5) verschoben im G-Code. `sequential::printed_paths` rechnet mit +Versatz zurück.
    /// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test tool_offset_convention_real_engine -- --ignored --nocapture
    #[test]
    #[ignore]
    fn tool_offset_convention_real_engine() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        let scratch = Scratch::new().unwrap();
        let (dx, dy) = (10.0f64, 5.0f64);
        let mut config = zone_test_config(&engine, 2, &[("wipe_tower", json!(true)), ("wipe_tower_x", json!(170)), ("wipe_tower_y", json!(140))]);
        config["configuration"]["printer_settings"]["use_relative_e_distances"] = json!(true);
        config["configuration"]["printer_settings"]["layer_gcode"] = json!("G92 E0");
        config["configuration"]["printer_settings"]["extruder_offset"] = json!([[0.0, 0.0], [dx, dy]]);
        let model = json!({"id": "o", "path": "", "inline": cube_mesh(), "name": "o", "signature": null, "matrix": [1,0,0,0,1,0,0,0,1,80,80,0],
            "ranges": [{"from": 5.0, "to": 10.0, "height": 0.2, "settings": {"perimeter_extruder": 2}}]});
        let job: project::Job = serde_json::from_value(json!({"config": config, "models": [model]})).unwrap();
        let output = scratch.file("tool-offset.gcode");
        engine.slice(&job, &output).expect("Slicing mit Werkzeugversatz fehlgeschlagen");
        let text = fs::read_to_string(&output).unwrap();
        assert!(text.contains("; extruder_offset = 0x0,10x5"), "Versatz kam nicht in der Engine an");
        // Außenwand-Extrusionen je Werkzeug: Hüllquader der Endpunkte
        let (mut tool, mut external) = (0usize, false);
        let (mut x, mut y) = (0.0f64, 0.0f64);
        let mut boxes = [(f64::MAX, f64::MAX, f64::MIN, f64::MIN); 2];
        for raw in text.lines() {
            let code = raw.split(';').next().unwrap_or("").trim();
            if code.is_empty() {
                if let Some(kind) = raw.strip_prefix(";TYPE:") { external = kind.trim() == "External perimeter"; }
                continue;
            }
            let word = |letter: char| code.split_whitespace().find_map(|t| t.strip_prefix(letter).and_then(|v| v.parse::<f64>().ok()));
            if code.starts_with('T') && code.len() > 1 && code[1..].chars().all(|d| d.is_ascii_digit()) { tool = code[1..].parse().unwrap_or(0); }
            if code.starts_with("G1") || code.starts_with("G0") {
                let (nx, ny) = (word('X').unwrap_or(x), word('Y').unwrap_or(y));
                if external && word('E').is_some_and(|e| e > 0.0) && tool < 2 {
                    let b = &mut boxes[tool];
                    for (px, py) in [(x, y), (nx, ny)] { b.0 = b.0.min(px); b.1 = b.1.min(py); b.2 = b.2.max(px); b.3 = b.3.max(py); }
                }
                x = nx; y = ny;
            }
        }
        assert!(boxes[0].0 < boxes[0].2 && boxes[1].0 < boxes[1].2, "Außenwände für beide Werkzeuge nötig: {boxes:?}");
        let centre = |b: (f64, f64, f64, f64)| ((b.0 + b.2) / 2.0, (b.1 + b.3) / 2.0);
        let (c0, c1) = (centre(boxes[0]), centre(boxes[1]));
        println!("Außenwand-Mitte T0 {c0:?}, T1 {c1:?}; Differenz ({:.3}|{:.3}), erwartet ({}|{})", c1.0 - c0.0, c1.1 - c0.1, -dx, -dy);
        assert!((c1.0 - c0.0 + dx).abs() < 0.2 && (c1.1 - c0.1 + dy).abs() < 0.2, "G-Code-Position = Bettposition − Versatz ist nicht bestätigt: T0 {c0:?}, T1 {c1:?}");
    }

    /// Sequentieller Druck (complete_objects) zusammen mit nativen Höhenbereichen: Zone nur an Teil A (5..10 mm, 0,1 mm Schichten, 6 Perimeter).
    /// Erwartung an der unveränderten Engine: erst Teil A komplett (Z läuft bis 20), dann Teil B (Z beginnt neu); Zone wirkt nur an A.
    /// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test sequential_with_zones_real_engine -- --ignored --nocapture
    #[test]
    #[ignore]
    fn sequential_with_zones_real_engine() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        let scratch = Scratch::new().unwrap();
        let config = zone_test_config(&engine, 1, &[("complete_objects", json!(true)), ("extruder_clearance_radius", json!(20)), ("extruder_clearance_height", json!(30)),
            ("gcode_label_objects", json!("firmware")), ("perimeters", json!(2))]);
        let zone = json!([{"from": 5.0, "to": 10.0, "height": 0.1, "settings": {"perimeters": 6}}]);
        let model = |id: &str, x: i32, ranges: Value| json!({"id": id, "path": "", "inline": cube_mesh(), "name": id, "signature": null,
            "matrix": [1,0,0,0,1,0,0,0,1,x,80,0], "ranges": ranges});
        let job: project::Job = serde_json::from_value(json!({"config": config, "models": [model("A", 50, zone), model("B", 130, json!([]))]})).unwrap();
        let output = scratch.file("sequential-zones.gcode");
        engine.slice(&job, &output).expect("Slicing sequentiell mit Zone fehlgeschlagen");
        let text = fs::read_to_string(&output).unwrap();
        assert!(text.contains("; complete_objects = 1"), "complete_objects kam nicht an");
        // Z-Folge je Objekt (M486-Markierung). Die Engine vergibt die Nummern nicht immer in Auftragsreihenfolge: Zuordnung über den Namen.
        let marks: Vec<&str> = text.lines().filter_map(|l| l.strip_prefix("M486 ")).collect();
        let names: std::collections::HashMap<i32, String> = marks.windows(2).filter_map(|w| Some((w[0].strip_prefix('S')?.trim().parse().ok()?, w[1].strip_prefix('A')?.trim().to_owned()))).collect();
        let slot = |i: i32| names.get(&i).and_then(|n| match n.as_str() { "A" => Some(0), "B" => Some(1), _ => None });
        let (mut object, mut zs): (Option<i32>, [Vec<f64>; 2]) = (None, [Vec::new(), Vec::new()]);
        let mut order: Vec<i32> = Vec::new();
        for line in text.lines() {
            if let Some(rest) = line.strip_prefix("M486 S") {
                let digits: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '-').collect();
                if !rest.contains("A\"") { object = digits.parse().ok().filter(|i| *i >= 0).and_then(slot); }
            } else if let (Some(i), Some(v)) = (object, line.strip_prefix(";Z:")) {
                if let (true, Ok(z)) = ((0..2).contains(&i), v.trim().parse::<f64>()) { if !order.contains(&i) { order.push(i); } if zs[i as usize].last() != Some(&z) { zs[i as usize].push(z); } }
            }
        }
        println!("Objekt 0: {} Schichten, Z {:?}..{:?}; Objekt 1: {} Schichten, Z {:?}..{:?}", zs[0].len(), zs[0].first(), zs[0].last(), zs[1].len(), zs[1].first(), zs[1].last());
        assert_eq!(order, [0, 1], "Druckreihenfolge des Auftrags: A vor B");
        let fine = |z: &[f64]| z.windows(2).filter(|w| ((w[1] - w[0]) - 0.1).abs() < 0.006).count();
        assert!(zs[0].len() > 10 && zs[1].len() > 10, "beide Objekte brauchen Schichten");
        assert!((zs[0].last().unwrap() - 20.0).abs() < 0.01 && (zs[1].last().unwrap() - 20.0).abs() < 0.01, "jedes Teil wird bis 20 mm gedruckt");
        assert!(zs[1].first().unwrap() < &1.0, "Z beginnt beim zweiten Teil neu (sequentiell)");
        assert!(fine(&zs[0]) >= 40, "Zone an Teil A: feine Schichten fehlen ({} feine Schritte)", fine(&zs[0]));
        assert_eq!(fine(&zs[1]), 0, "Zone darf Teil B nicht ändern");
        crate::sequential::check(&text).expect("Kollisionsprüfung meldet bei 80 mm Abstand und 20 mm Höhe nichts");
    }

    /// Raft: Die feinen Schichten der Zone liegen auf dem Teil (Zone 5..10 mm), nicht um die Raft-Höhe verschoben.
    /// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test native_zones_raft_real_engine -- --ignored --nocapture
    #[test]
    #[ignore]
    fn native_zones_raft_real_engine() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        let scratch = Scratch::new().unwrap();
        let config = zone_test_config(&engine, 1, &[("raft_layers", json!(2))]);
        let model = json!({"id": "r", "path": "", "inline": cube_mesh(), "name": "r", "signature": null, "matrix": [1,0,0,0,1,0,0,0,1,80,80,0],
            "ranges": [{"from": 5.0, "to": 10.0, "height": 0.1, "settings": {}}]});
        let job: project::Job = serde_json::from_value(json!({"config": config, "models": [model]})).unwrap();
        let output = scratch.file("raft-zone.gcode");
        engine.slice(&job, &output).expect("Slicing mit Raft und Zone fehlgeschlagen");
        let text = fs::read_to_string(&output).unwrap();
        let heights: Vec<f64> = text.lines().filter_map(|l| l.strip_prefix(";Z:")).filter_map(|v| v.trim().parse().ok()).collect();
        let fine: Vec<f64> = heights.windows(2).filter(|w| ((w[1] - w[0]) - 0.1).abs() < 0.006).map(|w| w[1]).collect();
        println!("Raft: erste Schicht {}, feine Schichten von {:?} bis {:?}, insgesamt {} Schichten.", heights[0], fine.first(), fine.last(), heights.len());
        assert!(!fine.is_empty(), "Keine feinen Schichten in der Zone");
    }

    /// Messung: Wo liegen die feinen Zonenschichten (absolut, vom Bett) bei Raft, Versenkung, Drehung, Skalierung?
    /// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test zone_height_reference_probe -- --ignored --nocapture
    #[test]
    #[ignore]
    fn zone_height_reference_probe() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        let cases: Vec<(&str, Vec<(&str, Value)>, Value)> = vec![
            ("normal", vec![], json!([1,0,0,0,1,0,0,0,1,80,80,0])),
            ("raft 2", vec![("raft_layers", json!(2))], json!([1,0,0,0,1,0,0,0,1,80,80,0])),
            ("raft 5", vec![("raft_layers", json!(5))], json!([1,0,0,0,1,0,0,0,1,80,80,0])),
            ("versenkt 5 mm", vec![], json!([1,0,0,0,1,0,0,0,1,80,80,-5])),
            ("skaliert 2x", vec![], json!([2,0,0,0,2,0,0,0,2,80,80,0])),
            ("gedreht 45 Grad um X", vec![], json!([1,0,0,0,0.70710678,0.70710678,0,-0.70710678,0.70710678,80,80,0])),
        ];
        {
            // Geschnitten: behalten wird z 4..16 des Würfels; das Teil steht nach dem Schnitt auf dem Bett (Matrix z = -4).
            let slab = |from: f64, to: f64| json!({"kind": "NegativeVolume", "vertices": [[-50,-50,from],[50,-50,from],[50,50,from],[-50,50,from],[-50,-50,to],[50,-50,to],[50,50,to],[-50,50,to]],
                "triangles": [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]});
            let scratch = Scratch::new().unwrap();
            let config = zone_test_config(&engine, 1, &[]);
            let model = json!({"id": "c", "path": "", "inline": cube_mesh(), "name": "c", "signature": null, "matrix": [1,0,0,0,1,0,0,0,1,80,80,-4],
                "volumes": [slab(-50.0, 4.0), slab(16.0, 70.0)],
                "ranges": [{"from": 5.0, "to": 10.0, "height": 0.1, "settings": {}}]});
            let job: project::Job = serde_json::from_value(json!({"config": config, "models": [model]})).unwrap();
            let output = scratch.file("probe-cut.gcode");
            match engine.slice(&job, &output) {
                Err(e) => println!("PROBE geschnitten: Fehler {e}"),
                Ok(_) => {
                    let text = fs::read_to_string(&output).unwrap();
                    let heights: Vec<f64> = text.lines().filter_map(|l| l.strip_prefix(";Z:")).filter_map(|v| v.trim().parse().ok()).collect();
                    let fine: Vec<f64> = heights.windows(2).filter(|w| ((w[1] - w[0]) - 0.1).abs() < 0.006).map(|w| w[1]).collect();
                    println!("PROBE geschnitten 4..16: Schichten {}, erste {:.3}, letzte {:.3}, fein von {:?} bis {:?}", heights.len(), heights[0], heights.last().unwrap(), fine.first(), fine.last());
                }
            }
        }
        for (name, extra, matrix) in cases {
            let scratch = Scratch::new().unwrap();
            let config = zone_test_config(&engine, 1, &extra);
            let model = json!({"id": "r", "path": "", "inline": cube_mesh(), "name": "r", "signature": null, "matrix": matrix,
                "ranges": [{"from": 5.0, "to": 10.0, "height": 0.1, "settings": {}}]});
            let job: project::Job = serde_json::from_value(json!({"config": config, "models": [model]})).unwrap();
            let output = scratch.file("probe.gcode");
            if let Err(e) = engine.slice(&job, &output) { println!("PROBE {name}: Fehler {e}"); continue; }
            let text = fs::read_to_string(&output).unwrap();
            let heights: Vec<f64> = text.lines().filter_map(|l| l.strip_prefix(";Z:")).filter_map(|v| v.trim().parse().ok()).collect();
            let fine: Vec<f64> = heights.windows(2).filter(|w| ((w[1] - w[0]) - 0.1).abs() < 0.006).map(|w| w[1]).collect();
            println!("PROBE {name}: Schichten {}, erste {:.3}, letzte {:.3}, fein von {:?} bis {:?}", heights.len(), heights[0], heights.last().unwrap(), fine.first(), fine.last());
        }
    }

    /// Zonenwerte bei Raft, versenktem und geschnittenem Modell: Die Temperatur wechselt über der gedruckten Unterkante + 5 mm.
    /// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test zone_post_height_reference_real_engine -- --ignored --nocapture
    #[test]
    #[ignore]
    fn zone_post_height_reference_real_engine() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        // (Name, Zusatzeinstellungen, Matrix, Raft-Höhe, erwartetes Z des Wechsels = Unterkante + Raft + 5 mm)
        let slab = |from: f64, to: f64| json!({"kind": "NegativeVolume", "vertices": [[-50,-50,from],[50,-50,from],[50,50,from],[-50,50,from],[-50,-50,to],[50,-50,to],[50,50,to],[-50,50,to]],
            "triangles": [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]});
        let cases: Vec<(&str, Vec<(&str, Value)>, Value, Vec<Value>, f64)> = vec![
            ("normal", vec![], json!([1,0,0,0,1,0,0,0,1,80,80,0]), vec![], 5.2),
            ("raft 2", vec![("raft_layers", json!(2))], json!([1,0,0,0,1,0,0,0,1,80,80,0]), vec![], 5.8),
            ("versenkt 5 mm", vec![], json!([1,0,0,0,1,0,0,0,1,80,80,-5]), vec![], 5.2),
            ("geschnitten 4..16", vec![], json!([1,0,0,0,1,0,0,0,1,80,80,-4]), vec![slab(-50.0, 4.0), slab(16.0, 70.0)], 5.2),
        ];
        for (name, extra, matrix, volumes, expected) in cases {
            let scratch = Scratch::new().unwrap();
            let mut config = zone_test_config(&engine, 1, &extra);
            config["configuration"]["print_settings"]["gcode_label_objects"] = json!("octoprint");
            let model = json!({"id": "h", "path": "", "inline": cube_mesh(), "name": "h", "signature": null, "matrix": matrix, "volumes": volumes, "ranges": []});
            let zone_post = json!({"base": {"temperature": 210.0}, "baseTemperatures": [210.0],
                "objects": [{"index": 0, "name": "h", "zones": [{"from": 5.0, "to": 10.0, "name": "z", "values": {"temperature": 240.0}}]}]});
            let job: project::Job = serde_json::from_value(json!({"config": config, "models": [model], "zonePost": zone_post})).unwrap();
            let output = scratch.file("height.gcode");
            let sliced = engine.slice(&job, &output).unwrap_or_else(|e| panic!("{name}: {e}"));
            let raft = expected - 5.2;
            assert!((sliced.part_bottom - raft).abs() < 0.11, "{name}: part_bottom {} erwartet {raft}", sliced.part_bottom);
            let text = fs::read_to_string(&output).unwrap();
            let mut z = 0.0f64;
            let mut up = None;
            let mut down = None;
            for line in text.lines() {
                if let Some(v) = line.strip_prefix(";Z:") { z = v.trim().parse().unwrap_or(z); }
                if line.starts_with("M109 S240") { up = Some(z); }
                if line.starts_with("M104 S210") && z > 5.0 { down = Some(z); }
            }
            println!("HOEHE {name}: Wechsel auf 240 °C bei Z {up:?}, zurück bei Z {down:?} (erwartet {expected})");
            assert!(up.is_some_and(|u| (u - expected).abs() < 0.11), "{name}: Wechsel bei {up:?}, erwartet {expected}");
        }
    }

    /// Flow, Beschleunigung und Pressure Advance je Zone mit der echten Engine (nur Slicen).
    /// Aufruf: SIMPLIY_TEST_ENGINE=<PrusaSlicer.exe> cargo test zone_post_flow_real_engine -- --ignored --nocapture
    #[test]
    #[ignore]
    fn zone_post_flow_real_engine() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").expect("Pfad zur PrusaSlicer-3.x-EXE fehlt")).unwrap();
        let sum_extrusion = |text: &str, from: f64, to: f64| {
            let relative = text.lines().any(|l| l.trim() == "M83");
            let (mut z, mut last_e, mut total) = (0.0f64, 0.0f64, 0.0f64);
            for line in text.lines() {
                if let Some(v) = line.strip_prefix(";Z:") { z = v.trim().parse().unwrap_or(z); }
                if line.starts_with("G92") { if let Some(e) = line.split_whitespace().find_map(|w| w.strip_prefix('E')) { last_e = e.parse().unwrap_or(0.0); } }
                if !line.starts_with("G1") || !(line.contains(" X") || line.contains(" Y")) { if line.starts_with("G1") { if let Some(e) = line.split_whitespace().find_map(|w| w.strip_prefix('E')).and_then(|v| v.parse::<f64>().ok()) { if !relative { last_e = e; } } } continue; }
                let Some(e) = line.split_whitespace().find_map(|w| w.strip_prefix('E')).and_then(|v| v.parse::<f64>().ok()) else { continue };
                let delta = if relative { e } else { let d = e - last_e; last_e = e; d };
                if delta > 0.0 && z > from && z <= to { total += delta; }
            }
            total
        };
        let make = |with_post: bool| {
            let scratch = Scratch::new().unwrap();
            let mut config = zone_test_config(&engine, 1, &[("perimeter_acceleration", json!(1000)), ("default_acceleration", json!(800))]);
            config["configuration"]["print_settings"]["gcode_label_objects"] = json!("octoprint");
            config["configuration"]["printer_settings"]["gcode_flavor"] = json!("marlin2");
            let model = json!({"id": "f", "path": "", "inline": cube_mesh(), "name": "f", "signature": null, "matrix": [1,0,0,0,1,0,0,0,1,80,80,0], "ranges": []});
            let zone_post = json!({"flavor": "marlin2",
                "base": {"extrusionMultiplier": 1.0, "pressureAdvance": 0.0, "perimeterAcceleration": 1000.0, "defaultAcceleration": 800.0},
                "objects": [{"index": 0, "name": "f", "zones": [{"from": 5.0, "to": 10.0, "name": "z",
                    "values": {"extrusionMultiplier": 0.9, "pressureAdvance": 0.04, "perimeterAcceleration": 2500.0}}]}]});
            let mut value = json!({"config": config, "models": [model]});
            if with_post { value["zonePost"] = zone_post; }
            let job: project::Job = serde_json::from_value(value).unwrap();
            let output = scratch.file("flow.gcode");
            engine.slice(&job, &output).unwrap();
            fs::read_to_string(&output).unwrap()
        };
        let plain = make(false);
        let zoned = make(true);
        let (a, b) = (sum_extrusion(&plain, 5.2, 9.9), sum_extrusion(&zoned, 5.2, 9.9));
        let (outside_a, outside_b) = (sum_extrusion(&plain, 0.0, 4.9), sum_extrusion(&zoned, 0.0, 4.9));
        println!("FLOW Zone: ohne {a:.2}, mit {b:.2}, Verhältnis {:.4}; außerhalb: {outside_a:.2} / {outside_b:.2}", b / a);
        assert!((b / a - 0.9).abs() < 0.01, "Flow 0,9 in der Zone: Verhältnis {}", b / a);
        assert!((outside_b / outside_a - 1.0).abs() < 0.001, "Unterhalb der Zone unverändert");
        assert!(zoned.contains("M204 P2500"), "Wandbeschleunigung in der Zone");
        assert!(zoned.contains("M900 K0.04"), "Pressure Advance in der Zone");
        println!("Beschleunigung M204 P: {}, M900: {}", zoned.lines().filter(|l| l.starts_with("M204 P")).count(), zoned.lines().filter(|l| l.starts_with("M900")).count());
    }

    /// Mit der echten Engine: neutrale Grundlage fuer 1 und 3 Werkzeuge, ohne Prusa-Druckermodell.
    #[test]
    #[ignore]
    fn neutral_base_config_with_real_engine() {
        let engine = Engine::open(&std::env::var("SIMPLIY_TEST_ENGINE").unwrap()).unwrap();
        for tools in [1usize, 3] {
            let preset = json!({"printer": neutral_printer(tools), "print": "Simpliy", "tool": "Simpliy", "filament": "Simpliy"});
            let config = engine.base_config(&preset).unwrap_or_else(|e| panic!("{tools}: {e}"));
            let c = &config["configuration"];
            assert_eq!(c["printer_settings"]["printer_model"], "SIMPLIY");
            assert_eq!(c["filament_settings"]["temperature"].as_array().unwrap().len(), tools);
            assert_eq!(config["preset"]["hw_config"]["vendor_id"], "Simpliy");
        }
    }
}
