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
        if !prepared.checks.is_empty() {
            // Dieselbe Endkontrolle wie für die Vorschau; ohne sie bleibt keine Datei liegen.
            let job_id = uid("auftrag");
            let checked = gcode::load(&sliced.output.to_string_lossy(), |_| {}).map(|preview| {
                let mut problems = supports::inspect::inspect(&preview, &prepared.checks).blocking();
                if preview.arcs > 0 { problems.push("nicht auswertbare Bögen".into()); }
                problems
            });
            let problems = match checked { Ok(list) => list, Err(error) => vec![format!("Stützen konnten nicht geprüft werden: {error}")] };
            if !problems.is_empty() {
                let _ = fs::remove_file(&sliced.output);
                return Err(format!("Nicht freigegeben: {}.", problems.join(", ")));
            }
            release::mark(&sliced.output, &job_id)?;
            release::register(&sliced.output, &release::Record { job: job_id, problems, checks: prepared.checks.clone() })?;
        }
        Ok(json!({"output": sliced.output.to_string_lossy(), "log": sliced.log, "effective": sliced.effective, "partBottom": sliced.part_bottom, "printOrder": sliced.print_order}))
    })
    .await
}

/// Vorschau-Dateien, die die Oberflaeche noch braucht (G-Code je Platte zum Speichern, Senden und Anzeigen).
static IN_USE: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

#[tauri::command]
pub fn keep_previews(paths: Vec<String>) {
    if let Ok(mut list) = IN_USE.lock() { *list = paths.into_iter().map(PathBuf::from).collect(); }
}

/// Alte Vorschau-Dateien loeschen: beim Start alle, sonst alles ausser den neuesten zwei und den noch benutzten.
pub(crate) fn clean_previews(all: bool) {
    let in_use: Vec<PathBuf> = if all { Vec::new() } else { IN_USE.lock().map(|l| l.clone()).unwrap_or_default() };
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
        if in_use.contains(&path) { continue; }
        let _ = fs::remove_file(path);
    }
}

pub(crate) fn preview_directory() -> Result<PathBuf, String> {
    let dir = crate::platform::temp_dir().join("SimpliySlicing").join("preview");
    fs::create_dir_all(&dir).map_err(|e| format!("Vorschauordner nicht verfuegbar: {e}"))?;
    Ok(dir)
}
/// Höchstens so viele Ersetzungsstufen und so viel Zeit, bis ein Auftrag aufgibt.
const MAX_REPAIR_ROUNDS: usize = 2;
const REPAIR_BUDGET: std::time::Duration = std::time::Duration::from_secs(900);

#[cfg(test)]
pub(crate) static TEST_FLOATING: Mutex<Option<[f64; 3]>> = Mutex::new(None);

#[tauri::command]
pub async fn slice_preview(engine_path: String, job: project::Job) -> Result<Value, String> {
    blocking(move || {
        if SLICING.swap(true, Ordering::Acquire) { return Err("Ein Slicing-Vorgang laeuft bereits.".into()); }
        let _guard = SlicingGuard;
        engine::reset_cancel();
        let binary = job.config["configuration"]["printer_settings"]["binary_gcode"] == json!(true);
        clean_previews(false);
        // Auch für binäre Ausgabe wird als Text gesliced und geprüft; umgewandelt wird genau der geprüfte Stand.
        let job_id = uid("auftrag");
        let mut path=preview_directory()?.join(format!("{}.gcode",uid("preview")));
        let engine = engine::Engine::open(&engine_path)?;
        let mut job = job;
        if binary { job.config["configuration"]["printer_settings"]["binary_gcode"] = json!(false); }
        let original = (!job.disable_weak_retry).then(|| job.clone());
        let mut prepared = expand_supports(&engine, &mut job)?;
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
        // Nachweis am G-Code: schwebende Stellen werden örtlich repariert. Zuerst gezielt (Stützblock unter eigenen Bahnen,
        // anderer Aufbau eines Prusa-Pfeilers), sonst die betroffenen Stützen eine Stufe sicherer. Übernommen wird ein neuer
        // Stand nur, wenn er weniger schwebt und sonst nichts schlechter ist. Jeder Versuch steht im Protokoll des Auftrags.
        let mut original = original;
        let (mut replaced, mut propped) = (0usize, 0usize);
        let mut rounds: Vec<Value> = Vec::new();
        if let Some(base) = original.as_mut().filter(|_| !prepared.checks.is_empty()) {
            let started = std::time::Instant::now();
            let mut targeted = true;
            let mut carried: Option<(project::Job, usize, usize, usize)> = None;
            for round in 1..=MAX_REPAIR_ROUNDS {
                if started.elapsed() > REPAIR_BUDGET { break; }
                let Ok(first) = gcode::load(&path.to_string_lossy(), |_| {}) else { break };
                #[allow(unused_mut)]
                let mut before = supports::inspect::inspect(&first, &prepared.checks);
                drop(first);
                // Nur im Test: eine vorgetäuschte schwebende Stelle löst den Rückfall mit der echten Engine aus.
                #[cfg(test)]
                if let Some(spot) = TEST_FLOATING.lock().unwrap().take() { before.floating.push(spot); }
                if before.floating.is_empty() && before.fused_count == 0 { break; }
                let (mut trial, mut props, mut changed, mut cut) = carried.take().unwrap_or_else(|| (base.clone(), 0, 0, 0));
                if targeted && cut == 0 {
                    props += supports::job::add_props(&mut trial, &before.islands);
                    changed += supports::job::replace_native(&mut trial, &before.islands);
                    cut += supports::job::add_trims(&mut trial, &before.trims);
                }
                let kind = if props + changed + cut > 0 { "örtlich" } else { targeted = false; changed = supports::job::replace_floating(&mut trial, &before.floating); "Ersatzform" };
                let mut entry = json!({"job": job_id, "round": round, "kind": kind, "floatingBefore": before.floating.len(), "props": props, "trims": cut, "changed": changed, "accepted": false});
                if props + changed + cut == 0 { entry["reason"] = json!("keine sicherere Form mehr"); rounds.push(entry); break; }
                set_job_status("Schwebende Stellen werden repariert und neu geprüft");
                let mut next = trial.clone();
                let candidate_path = preview_directory()?.join(format!("{}.gcode", uid("preview")));
                let outcome = expand_supports(&engine, &mut next).and_then(|candidate_prepared| {
                    if candidate_prepared.has_automatic_trial() { return Err("zusätzliche Prusa-Stützen nötig".to_owned()); }
                    if engine::cancelled() { return Err("abgebrochen".to_owned()); }
                    let candidate = engine.slice(&next, &candidate_path)?;
                    let after = gcode::load(&candidate_path.to_string_lossy(), |_| {})?;
                    if after.arcs != 0 { return Err("nicht auswertbare Bögen".to_owned()); }
                    let result = supports::inspect::inspect(&after, &candidate_prepared.checks);
                    Ok((candidate, candidate_prepared, result))
                });
                if engine::cancelled() { let _ = fs::remove_file(&candidate_path); return Err("Slicing abgebrochen.".into()); }
                entry["seconds"] = json!(started.elapsed().as_secs());
                match outcome {
                    Ok((candidate, candidate_prepared, result)) => {
                        entry["floatingAfter"] = json!(result.floating.len());
                        entry["fusedBefore"] = json!(before.fused_count);
                        entry["fusedAfter"] = json!(result.fused_count);
                        if result.floating.len() <= before.floating.len() && result.floating.len() + result.fused_count < before.floating.len() + before.fused_count && result.not_worse_than(&before) {
                            let _ = fs::remove_file(&path);
                            path = candidate_path;
                            sliced = candidate;
                            prepared = candidate_prepared;
                            *base = trial;
                            replaced += changed;
                            propped += props;
                            fallback_note = None;
                            targeted = true;
                            entry["accepted"] = json!(true);
                            rounds.push(entry);
                            continue;
                        }
                        entry["reason"] = json!("keine nachweisbare Verbesserung");
                        // Findet der Stützblock neben der Wand keinen Platz, wird in der nächsten Stufe stattdessen das kurze
                        // schwebende Bahnstück selbst ausgeschnitten. Ob dann darüber etwas fehlt, entscheidet dieselbe Prüfung.
                        if targeted && props > 0 && result.fused_count > before.fused_count {
                            let mut again = base.clone();
                            let stubs = supports::job::island_trims(&before.islands);
                            let more = supports::job::add_trims(&mut again, &before.trims) + supports::job::add_trims(&mut again, &stubs);
                            if more > 0 { carried = Some((again, 0, changed, more)); }
                        }
                    }
                    Err(error) => entry["reason"] = json!(error),
                }
                let _ = fs::remove_file(&candidate_path);
                rounds.push(entry);
                if !targeted { break; }
                targeted = carried.is_some();
            }
        }
        for entry in &rounds { supports::plan::profile(&format!("Rückfall {entry}")); }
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
                                        && contained(&result.floating,&before.floating,0.5)
                                        && contained(&result.fused,&before.fused,0.5)
                                        && contained(&result.too_close,&before.too_close,0.5);
                                    let needs_mixed_check=original.models.iter().any(|m|m.name.starts_with("Simpliy-Stuetze"));
                                    let collision_free=!needs_mixed_check || matches!(supports::inspect::mixed_support_overlap(&after),Ok(None));
                                    supports::plan::profile(&format!("Kontakt-Nachversuch: schwach {} -> {}, fehlend {} -> {}, gebrochen {} -> {}, schwebend {} -> {}, neue schwache {}, Kollision frei {}, nicht dekodierte Boegen {}", before.weak.len(), result.weak.len(), before.missing.len(), result.missing.len(), before.broken.len(), result.broken.len(), before.floating.len(), result.floating.len(), !no_new_weak, collision_free, after.arcs));
                                    after.arcs==0 && collision_free && no_new_weak && no_new_faults && result.weak.len()<before.weak.len()
                                        && result.missing.len()<=before.missing.len() && result.broken.len()<=before.broken.len()
                                        && result.floating.len()<=before.floating.len()
                                        && result.fused_count<=before.fused_count
                                        && result.too_close_count<=before.too_close_count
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
        let mut blocking_reasons: Vec<String> = Vec::new();
        if !prepared.checks.is_empty() {
            set_job_status("Stützen werden geprüft");
            support_info = match gcode::load(&path.to_string_lossy(), |_| {}) {
                Ok(preview) => {
                    let report = supports::inspect::inspect(&preview, &prepared.checks);
                    let mut warning=report.warning();
                    if let Some(note)=&fallback_note { if !warning.is_empty(){warning.push('\n');} warning.push_str(note); }
                    let mut text=report.summary();
                    if prepared.has_automatic_trial() && fallback_note.is_none() {text.push_str(", automatische Prusa-Stuetzen ausserhalb der Schutzbereiche geprueft");}
                    if replaced>0 {text.push_str(&format!(", {replaced} Stützen wegen schwebender Bahnen ersetzt"));}
                    if propped>0 {text.push_str(&format!(", {propped} Stützblöcke unter schwebenden Bahnen ergänzt"));}
                    if repaired>0 {text.push_str(&format!(", {repaired} schwache Kontakte mit Prusa verbessert"));}
                    blocking_reasons = report.blocking();
                    if preview.arcs > 0 { blocking_reasons.push("nicht auswertbare Bögen".into()); }
                    json!({"text": text, "warning": warning, "blocking": blocking_reasons, "hard": !blocking_reasons.is_empty(), "intendedContacts": report.intended, "fused": report.fused_count, "floating": report.floating.len(), "fallback": rounds})
                }
                Err(error) => {
                    blocking_reasons = vec!["Stützen konnten nicht geprüft werden".into()];
                    json!({"text": "Stützen nicht geprüft", "warning": format!("Stützen konnten nicht geprüft werden: {error}"), "blocking": blocking_reasons, "hard": true})
                }
            };
        }
        // Kennzeile und Prüfstand gehören zum fertigen Inhalt: erst kennzeichnen, dann umwandeln, dann festhalten.
        if !prepared.checks.is_empty() { release::mark(&sliced.output, &job_id)?; }
        let mut output = sliced.output.clone();
        if binary {
            set_job_status("Binären G-Code schreiben");
            let text = fs::read_to_string(&sliced.output).map_err(|e| e.to_string())?;
            output = preview_directory()?.join(format!("{}.bgcode", uid("preview")));
            let encoded = crate::bgcode::from_ascii(&text);
            release::same_print(&text, &encoded)?;
            fs::write(&output, encoded).map_err(|e| e.to_string())?;
        }
        if !prepared.checks.is_empty() {
            let record = release::Record { job: job_id.clone(), problems: blocking_reasons.clone(), checks: prepared.checks.clone() };
            release::register(&sliced.output, &record)?;
            if binary { release::register(&output, &record)?; }
        }
        Ok(json!({"output": output.to_string_lossy(), "preview": sliced.output.to_string_lossy(), "log": sliced.log, "effective": sliced.effective, "supportInfo": support_info, "partBottom": sliced.part_bottom, "printOrder": sliced.print_order, "notes": sliced.notes}))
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
        // Geschrieben werden genau die geprüften Bytes.
        let bytes = release::permitted(&src)?;
        engine::write_new(&bytes, Path::new(&output))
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

#[cfg(test)]
mod preview_tests {
    use super::*;

    #[test]
    fn benutzte_vorschauen_bleiben_beim_aufraeumen_erhalten() {
        let dir = preview_directory().unwrap();
        let old = dir.join("test-benutzt-alt.gcode");
        fs::write(&old, "x").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        let newer: Vec<_> = (0..3).map(|i| { let p = dir.join(format!("test-neu-{i}.gcode")); fs::write(&p, "y").unwrap(); std::thread::sleep(std::time::Duration::from_millis(30)); p }).collect();
        keep_previews(vec![old.to_string_lossy().into_owned()]);
        clean_previews(false);
        assert!(old.exists(), "benutzte Datei darf nicht geloescht werden");
        keep_previews(vec![]);
        clean_previews(false);
        assert!(!old.exists(), "nicht mehr benutzte alte Datei wird geloescht");
        for p in newer { let _ = fs::remove_file(p); }
    }
}
