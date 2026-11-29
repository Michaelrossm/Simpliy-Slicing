//! Slicing-Ablauf: Fortschritt und Status, Slicen mit eigenen Stützen und Prüfung, Vorschau, Export und Abbruch.
//! Die Engine (PrusaSlicer) läuft dabei unverändert als externer Prozess (`engine.rs`).
use super::*;

pub(crate) static SLICING: AtomicBool = AtomicBool::new(false);
pub(crate) static PROGRESS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
pub(crate) fn reset_progress() {
    PROGRESS.store(0, Ordering::Release);
}
/// Laeuft nur vorwaerts: Bei mehreren Objekten meldet die Engine dieselbe Stufe mehrfach.
pub(crate) fn advance_progress(percent: u32) {
    PROGRESS.fetch_max(percent.min(100), Ordering::AcqRel);
}
pub(crate) static JOB_STATUS: Mutex<String> = Mutex::new(String::new());
pub(crate) fn set_job_status(message: &str) {
    if let Ok(mut status) = JOB_STATUS.lock() { *status = message.to_string(); }
}
#[tauri::command]
pub fn slicing_progress() -> u32 {
    PROGRESS.load(Ordering::Acquire)
}
#[tauri::command]
pub fn slicing_status() -> String {
    JOB_STATUS.lock().map(|s| s.clone()).unwrap_or_default()
}
pub(crate) struct SlicingGuard;
impl Drop for SlicingGuard { fn drop(&mut self) { SLICING.store(false, Ordering::Release); } }
#[tauri::command]
pub async fn slice_project(engine_path: String, job: project::Job, output: String) -> Result<Value, String> {
    blocking(move || {
        if SLICING.swap(true, Ordering::Acquire) {
            return Err("Ein Slicing-Vorgang läuft bereits.".into());
        }
        let _guard = SlicingGuard;
        engine::reset_cancel();
        let engine = engine::Engine::open(&engine_path)?;
        let mut job = job;
        let prepared=expand_supports(&engine, &mut job)?;
        // Direct output has no opportunity to validate mixed support toolpaths.
        prepared.use_safe_fallback(&mut job);
        let sliced = engine.slice(&job, Path::new(&output))?;
        Ok(json!({"output": sliced.output.to_string_lossy(), "log": sliced.log, "effective": sliced.effective, "partBottom": sliced.part_bottom}))
    })
    .await
}

/// Alte Vorschau-Dateien loeschen: beim Start alle, sonst alles ausser den neuesten zwei.
pub(crate) fn clean_previews(all: bool) {
    let Ok(dir) = preview_directory() else { return };
    let Ok(entries) = fs::read_dir(&dir) else { return };
    let mut files: Vec<(SystemTime, PathBuf)> = entries
        .flatten()
        .filter(|e| e.path().is_file())
        .map(|e| (e.metadata().and_then(|m| m.modified()).unwrap_or(UNIX_EPOCH), e.path()))
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    let keep = if all { 0 } else { 2 };
    for (_, path) in files.into_iter().skip(keep) {
        let _ = fs::remove_file(path);
    }
}

pub(crate) fn preview_directory() -> Result<PathBuf, String> {
    let dir = crate::platform::temp_dir().join("SimpliySlicing").join("preview");
    fs::create_dir_all(&dir).map_err(|e| format!("Vorschauordner nicht verfuegbar: {e}"))?;
    Ok(dir)
}
#[tauri::command]
pub async fn slice_preview(engine_path: String, job: project::Job) -> Result<Value, String> {
    blocking(move || {
        if SLICING.swap(true, Ordering::Acquire) { return Err("Ein Slicing-Vorgang laeuft bereits.".into()); }
        let _guard = SlicingGuard;
        engine::reset_cancel();
        let binary = job.config["configuration"]["printer_settings"]["binary_gcode"] == json!(true);
        clean_previews(false);
        let mut path=preview_directory()?.join(format!("{}.{}",uid("preview"),if binary {"bgcode"} else {"gcode"}));
        let engine = engine::Engine::open(&engine_path)?;
        let mut job = job;
        let original = (!binary && !job.disable_weak_retry).then(|| job.clone());
        let mut prepared = expand_supports(&engine, &mut job)?;
        if binary && prepared.has_automatic_trial() {
            return Err("Automatische und eigene Stuetzen zusammen benoetigen vorerst Text-G-Code zur Kollisionspruefung. Bitte binaeren G-Code ausschalten.".into());
        }
        let mut sliced = engine.slice(&job, &path)?;
        let mut fallback_note = None::<String>;
        if prepared.has_automatic_trial() {
            set_job_status("Automatische und eigene Stuetzen werden auf Kollisionen geprueft");
            let reason = match gcode::load(&path.to_string_lossy(), |_| {}) {
                Ok(preview) => {
                    let report = supports::inspect::inspect(&preview, &prepared.checks);
                    if preview.arcs > 0 { Some("nicht auswertbare G-Code-Boegen".to_owned()) }
                    else if !report.floating.is_empty() { Some(format!("{} schwebende Stellen",report.floating.len())) }
                    else if !report.missing.is_empty() || !report.broken.is_empty() { Some("fehlende oder unterbrochene Stuetzen".to_owned()) }
                    else { match supports::inspect::mixed_support_overlap(&preview) {
                        Ok(Some([x,y,z])) => Some(format!("ueberlappende Bahnen bei X {x:.1} Y {y:.1} Z {z:.1}")),
                        Ok(None) => None,
                        Err(error) => Some(error),
                    }}
                }
                Err(error) => Some(format!("G-Code konnte nicht geprueft werden: {error}")),
            };
            if engine::cancelled() { return Err("Slicing abgebrochen.".into()); }
            if let Some(reason)=reason {
                prepared.use_safe_fallback(&mut job);
                fs::remove_file(&path).map_err(|e|format!("Vorlaeufige Vorschau konnte nicht entfernt werden: {e}"))?;
                path=preview_directory()?.join(format!("{}.gcode",uid("preview")));
                set_job_status("Kollisionsfreie Stuetzeinstellungen werden erneut gesliced");
                sliced=engine.slice(&job,&path)?;
                fallback_note=Some(format!("Automatische Prusa-Stuetzen wurden fuer dieses Modell ausgeschaltet: {reason}. Eigene Stuetzen bleiben erhalten."));
            }
        }
        let mut repaired = 0usize;
        if let Some(mut original) = original {
            if let Ok(first) = gcode::load(&path.to_string_lossy(), |_| {}) {
                let before = supports::inspect::inspect(&first, &prepared.checks);
                if !before.weak.is_empty() && before.weak.len() <= 8 {
                    let changed = supports::job::retry_weak_as_native(&mut original, &before.weak);
                    if changed > 0 {
                        set_job_status("Schwache Kontakte werden mit Prusa erneut versucht");
                        if let Ok(candidate_prepared) = expand_supports(&engine, &mut original) {
                            let candidate_path=preview_directory()?.join(format!("{}.gcode",uid("preview")));
                            if engine::cancelled() { return Err("Slicing abgebrochen.".into()); }
                            if let Ok(candidate) = engine.slice(&original, &candidate_path) {
                                let improved=std::cell::Cell::new(0usize);
                                let accepted = gcode::load(&candidate_path.to_string_lossy(), |_| {}).ok().is_some_and(|after| {
                                    let result=supports::inspect::inspect(&after, &candidate_prepared.checks);
                                    improved.set(before.weak.len().saturating_sub(result.weak.len()));
                                    let contained=|after:&[[f64;3]],before:&[[f64;3]],tolerance:f64| after.iter().all(|p|before.iter().any(|q|
                                        (p[0]-q[0]).abs()<tolerance && (p[1]-q[1]).abs()<tolerance && (p[2]-q[2]).abs()<tolerance));
                                    let no_new_weak=contained(&result.weak,&before.weak,0.05);
                                    let no_new_faults=contained(&result.missing,&before.missing,0.05)
                                        && contained(&result.broken,&before.broken,0.05)
                                        && contained(&result.floating,&before.floating,0.5);
                                    let needs_mixed_check=original.models.iter().any(|m|m.name.starts_with("Simpliy-Stuetze"));
                                    let collision_free=!needs_mixed_check || matches!(supports::inspect::mixed_support_overlap(&after),Ok(None));
                                    supports::plan::profile(&format!("Kontakt-Nachversuch: schwach {} -> {}, fehlend {} -> {}, gebrochen {} -> {}, schwebend {} -> {}, neue schwache {}, Kollision frei {}, nicht dekodierte Boegen {}", before.weak.len(), result.weak.len(), before.missing.len(), result.missing.len(), before.broken.len(), result.broken.len(), before.floating.len(), result.floating.len(), !no_new_weak, collision_free, after.arcs));
                                    after.arcs==0 && collision_free && no_new_weak && no_new_faults && result.weak.len()<before.weak.len()
                                        && result.missing.len()<=before.missing.len() && result.broken.len()<=before.broken.len()
                                        && result.floating.len()<=before.floating.len()
                                });
                                if accepted {
                                    let _=fs::remove_file(&path);
                                    path=candidate_path.clone();sliced=candidate;prepared=candidate_prepared;
                                    repaired=improved.get();
                                    if prepared.has_automatic_trial() {fallback_note=None;}
                                } else {let _=fs::remove_file(&candidate_path);}
                            } else {
                                let _=fs::remove_file(&candidate_path);
                                if engine::cancelled() { return Err("Slicing abgebrochen.".into()); }
                            }
                        }
                    }
                }
            }
        }
        if engine::cancelled() { return Err("Slicing abgebrochen.".into()); }
        let mut support_info = Value::Null;
        if !prepared.checks.is_empty() && !binary {
            set_job_status("St?tzen werden gepr?ft");
            support_info = match gcode::load(&path.to_string_lossy(), |_| {}) {
                Ok(preview) => {
                    let report = supports::inspect::inspect(&preview, &prepared.checks);
                    let mut warning=report.warning();
                    if let Some(note)=&fallback_note { if !warning.is_empty(){warning.push('\n');} warning.push_str(note); }
                    let mut text=report.summary();
                    if prepared.has_automatic_trial() && fallback_note.is_none() {text.push_str(", automatische Prusa-Stuetzen ausserhalb der Schutzbereiche geprueft");}
                    if repaired>0 {text.push_str(&format!(", {repaired} schwache Kontakte mit Prusa verbessert"));}
                    json!({"text": text, "warning": warning})
                }
                Err(error) => json!({"text": "St?tzen nicht gepr?ft", "warning": format!("St?tzen konnten nicht gepr?ft werden: {error}")}),
            };
        }
        Ok(json!({"output": sliced.output.to_string_lossy(), "log": sliced.log, "effective": sliced.effective, "supportInfo": support_info, "partBottom": sliced.part_bottom}))
    }).await
}
#[tauri::command]
pub async fn export_preview(source: String, output: String) -> Result<(), String> {
    blocking(move || {
        let root=fs::canonicalize(preview_directory()?).map_err(|e|e.to_string())?;
        let src=fs::canonicalize(&source).map_err(|e|format!("Vorschau nicht gefunden: {e}"))?;
        if src.parent()!=Some(root.as_path()) {return Err("Nur vorbereiteter G-Code kann exportiert werden.".into());}
        let extension=src.extension().and_then(|x|x.to_str()).ok_or("Dateityp fehlt")?;
        if !["gcode","bgcode"].contains(&extension) || Path::new(&output).extension().and_then(|x|x.to_str()).map(|s|s.to_ascii_lowercase()).as_deref()!=Some(extension) {return Err("Ausgabe-Dateityp passt nicht zur Vorschau.".into());}
        engine::copy_new(&src, Path::new(&output))
    }).await
}
#[tauri::command]
pub async fn export_project(engine_path: String, job: project::Job, output: String) -> Result<(), String> {
    blocking(move || {
        let engine = engine::Engine::open(&engine_path)?;
        let mut job = job;
        let prepared=expand_supports(&engine, &mut job)?;
        prepared.use_safe_fallback(&mut job);
        engine.export_project(&job, Path::new(&output))
    })
    .await
}

#[tauri::command]
pub fn cancel_slicing() {
    engine::cancel();
}
