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
        // Jede Ausgabe bekommt Kennzeile und Prüfstand (auch ohne eigene Stützen): Nur so ist ein nachträglich veränderter
        // Simpliy-G-Code von einem geprüften unterscheidbar.
        let job_id = uid("auftrag");
        if !prepared.checks.is_empty() {
            // Dieselbe Endkontrolle wie für die Vorschau; ohne sie bleibt keine Datei liegen.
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
        }
        // Direktausgabe: Die Engine schreibt bei binärem G-Code selbst binär; die Kennzeile passt nur in Text.
        if !sliced.output.to_string_lossy().to_ascii_lowercase().ends_with(".bgcode") {
            release::mark(&sliced.output, &job_id)?;
        }
        release::register(&sliced.output, &release::Record { job: job_id, problems: Vec::new(), checks: prepared.checks.clone(), config: Some(job.config.clone()) })?;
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
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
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
        // Prüfbericht des aktuellen Stands: Nach einer übernommenen Runde ist er für genau diese Datei und diese Prüfdaten schon
        // berechnet (die Prüfung ist deterministisch). Die abschließende Prüfung unten läuft trotzdem frisch.
        let mut known: Option<(PathBuf, supports::inspect::Report)> = None;
        if let Some(base) = original.as_mut().filter(|_| !prepared.checks.is_empty()) {
            let started = std::time::Instant::now();
            let mut targeted = true;
            let mut carried: Option<(project::Job, usize, usize, usize)> = None;
            for round in 1..=MAX_REPAIR_ROUNDS {
                if started.elapsed() > REPAIR_BUDGET { break; }
                #[allow(unused_mut)]
                let mut before = match known.take() {
                    Some((file, report)) if file == path => report,
                    _ => {
                        let Ok(first) = gcode::load(&path.to_string_lossy(), |_| {}) else { break };
                        supports::inspect::inspect(&first, &prepared.checks)
                    }
                };
                // Nur im Test: eine vorgetäuschte schwebende Stelle löst den Rückfall mit der echten Engine aus.
                #[cfg(test)]
                if let Some(spot) = TEST_FLOATING.lock().unwrap().take() { before.floating.push(spot); }
                // Auch Stützbahnen „fast auf dem Bauteil“ werden örtlich ausgeschnitten (Ausschnitte aus `model_contact`).
                if before.floating.is_empty() && before.fused_count == 0 && before.too_close_count == 0 { break; }
                // Nur Diagnose: ersten (unreparierten) G-Code aufheben.
                if round == 1 {
                    if let Some(folder) = std::env::var_os("SIMPLIY_KEEP_FIRST_GCODE") {
                        let _ = fs::copy(&path, std::path::Path::new(&folder).join(format!("{job_id}-erster.gcode")));
                    }
                }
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
                        entry["tooCloseBefore"] = json!(before.too_close_count);
                        entry["tooCloseAfter"] = json!(result.too_close_count);
                        // Fundstellen (Beispiele) für die Ursachenanalyse im Protokoll.
                        let places = |list: &[[f64; 3]]| list.iter().take(40).map(|p| format!("{:.1},{:.1},{:.2}", p[0], p[1], p[2])).collect::<Vec<_>>();
                        entry["fusedAt"] = json!(places(&before.fused));
                        entry["fusedDepth"] = json!(before.fused_depth.iter().take(40).map(|d| (d * 100.0).round() / 100.0).collect::<Vec<_>>());
                        entry["tooCloseAt"] = json!(places(&before.too_close));
                        if result.floating.len() <= before.floating.len()
                            && result.floating.len() + result.fused_count + result.too_close_count < before.floating.len() + before.fused_count + before.too_close_count
                            && result.not_worse_than(&before) {
                            let _ = fs::remove_file(&path);
                            path = candidate_path;
                            sliced = candidate;
                            prepared = candidate_prepared;
                            known = Some((path.clone(), result));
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
        // Zusätzliche vollständige Prüf-Slicings nach den Reparaturrunden (für Messung und Begrenzung).
        let trials = std::cell::Cell::new(0usize);
        // Auftrag, aus dem der aktuell gültige G-Code entstand (für weitere Kandidaten).
        let mut current_base: Option<project::Job> = original.clone();
        if let Some(mut original) = original {
            let before = match known.take() {
                Some((file, report)) if file == path => Some(report),
                _ => gcode::load(&path.to_string_lossy(), |_| {}).ok().map(|first| supports::inspect::inspect(&first, &prepared.checks)),
            };
            if let Some(before) = before {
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
                                    current_base=Some(original.clone());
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
        // Weitere Rückfälle nach demselben Grundsatz: übernommen wird nur ein Kandidat, der nachweislich besser und sonst
        // nirgends schlechter ist. Jeder Kandidat wird vollständig gesliced und am G-Code geprüft.
        let locked = current_base.as_ref().map(supports::job::locked_places).unwrap_or_default();
        let mut own_native = 0usize;
        let mut own_native_time: Option<(f64, f64)> = None;
        let mut adaptive_note: Option<String> = None;
        let mut padded = 0usize;
        if let Some(mut base) = current_base.filter(|_| !prepared.checks.is_empty()) {
            let current_report = |path: &PathBuf, prepared: &supports::job::Prepared| gcode::load(&path.to_string_lossy(), |_| {}).ok().map(|preview| supports::inspect::inspect(&preview, &prepared.checks));
            // Zuerst der billigste Weg bei schwachem Kontakt: ein Plättchen in der Höhe, die durch dicke Brücken fehlt.
            // Übernommen nur, wenn weniger Kontakte schwach sind und sonst nichts schlechter ist.
            if let Some(before) = current_report(&path, &prepared).filter(|r| !r.weak.is_empty()) {
                let mut candidate_job = base.clone();
                let pads = supports::job::add_bridge_pads(&mut candidate_job, &before.weak);
                if pads > 0 {
                    set_job_status("Schwache Stützkontakte erhalten ein Stützplättchen");
                    if let Some(trial) = slice_trial(&engine, &trials, &candidate_job) {
                        let weak = trial.report.weak.len();
                        let accepted = trial.collision_free && weak < before.weak.len() && trial.report.not_worse_than(&before)
                            && trial.report.floating.len() <= before.floating.len();
                        supports::plan::profile(&format!("Stützplättchen: {pads} ergänzt, schwach {} -> {weak}, kollisionsfrei {}, schwebend {} -> {}, übernommen {accepted}",
                            before.weak.len(), trial.collision_free, before.floating.len(), trial.report.floating.len()));
                        if accepted {
                            let _ = fs::remove_file(&path);
                            path = trial.path; sliced = trial.sliced; prepared = trial.prepared;
                            base = candidate_job;
                            padded = before.weak.len() - weak;
                        } else { let _ = fs::remove_file(&trial.path); }
                    }
                    if engine::cancelled() { return Err("Slicing abgebrochen.".into()); }
                }
            }
            // 1. Prusa-Pfeiler mit zu schwachem Kontakt (feine Schichten) als eigene Stütze.
            //    Erst nur die schwachen Pfeiler, dann ihre Kontaktgruppe, dann (falls die Mischung am Bett kollidiert) alle
            //    Pfeiler des betroffenen Modells. Die erste gültige Stufe gewinnt; so bleibt der Eingriff (und die Druckzeit) klein.
            let mut last_changed = 0usize;
            for whole in [0u8, 1, 2] {
                if own_native > 0 { break; }
                let Some(before) = current_report(&path, &prepared).filter(|r| !r.weak.is_empty()) else { break };
                let mut candidate_job = base.clone();
                let changed = supports::job::weak_native_as_own(&mut candidate_job, &before.weak, whole);
                if changed == last_changed { continue; }
                last_changed = changed;
                if changed > 0 {
                    set_job_status("Schwache Prusa-Kontakte werden als eigene Stützen erneut versucht");
                    let mut first = slice_trial(&engine, &trials, &candidate_job);
                    // Neue schwebende Stellen der eigenen Stützen: eine gezielte Reparaturrunde wie oben (Stützblock, Zuschnitt).
                    if let Some(t) = first.as_ref().filter(|t| t.collision_free && t.report.weak.len() < before.weak.len() && t.report.floating.len() > before.floating.len()) {
                        let mut repaired_job = candidate_job.clone();
                        let fixes = supports::job::add_props(&mut repaired_job, &t.report.islands) + supports::job::add_trims(&mut repaired_job, &t.report.trims);
                        supports::plan::profile(&format!("Pfeiler als eigene Stütze: Reparatur {fixes} Ergänzungen aus {} Inseln", t.report.islands.len()));
                        if fixes > 0 && !engine::cancelled() {
                            let second = slice_trial(&engine, &trials, &repaired_job);
                            if second.is_none() { supports::plan::profile("Pfeiler als eigene Stütze: Reparatur nicht prüfbar"); }
                            if let Some(second) = second {
                                supports::plan::profile(&format!("Pfeiler als eigene Stütze: Reparaturrunde {fixes}, schwebend {} -> {}", t.report.floating.len(), second.report.floating.len()));
                                if second.report.floating.len() < t.report.floating.len() {
                                    if let Some(old) = first.take() { let _ = fs::remove_file(&old.path); }
                                    first = Some(second);
                                    candidate_job = repaired_job;
                                } else { let _ = fs::remove_file(&second.path); }
                            }
                        }
                    }
                    if let Some(trial) = first {
                        let accepted = trial.collision_free && trial.report.weak.len() < before.weak.len() && trial.report.not_worse_than(&before)
                            && trial.report.floating.len() <= before.floating.len();
                        let r = &trial.report;
                        supports::plan::profile(&format!("Pfeiler als eigene Stütze (ganzes Modell {whole}): {changed} geändert, schwach {} -> {}, kollisionsfrei {} {:?}, schwebend {} fehlend {} unterbrochen {} verschmolzen {} zu nah {} (vorher {} {} {} {} {}) {:?}, übernommen {accepted}",
                            before.weak.len(), r.weak.len(), trial.collision_free, trial.overlap, r.floating.len(), r.missing.len(), r.broken.len(), r.fused_count, r.too_close_count,
                            before.floating.len(), before.missing.len(), before.broken.len(), before.fused_count, before.too_close_count, r.floating.iter().take(3).collect::<Vec<_>>()));
                        if accepted {
                            let old_seconds = gcode_seconds(&fs::read_to_string(&path).unwrap_or_default());
                            if let (Some(a), Some(b)) = (old_seconds, trial.seconds) {
                                own_native_time = Some((a, b));
                            }
                            let _ = fs::remove_file(&path);
                            path = trial.path; sliced = trial.sliced; prepared = trial.prepared;
                            own_native = changed;
                            base = candidate_job;
                        } else { let _ = fs::remove_file(&trial.path); }
                    }
                    if engine::cancelled() { return Err("Slicing abgebrochen.".into()); }
                }
            }
            // 2. Adaptive Optimierung: Rückfall auf die eingestellte Form, wenn die optimierte Variante die Prüfung nicht besteht;
            //    bei „Kurze Druckzeit“/„Material“ zählen die echten Engine-Werte gegen die gültige Variante ohne Optimierung.
            if let (Some(goal), Some(before)) = (supports::job::adaptive_goal(&base), current_report(&path, &prepared)) {
                use supports::adaptive::Goal;
                let failing = !before.blocking().is_empty();
                if failing || matches!(goal, Goal::Time | Goal::Material | Goal::Balanced) {
                    let mut plain = base.clone();
                    if supports::job::without_adaptation(&mut plain) > 0 {
                        set_job_status("Optimierte Stützen werden mit der Variante ohne Optimierung verglichen");
                        let text = fs::read_to_string(&path).unwrap_or_default();
                        let (seconds, filament) = (gcode_seconds(&text), gcode_number(&text, "filament used [mm]"));
                        if let Some(mut trial) = slice_trial(&engine, &trials, &plain) {
                            // Auch die Variante ohne Optimierung bekommt die gezielte Ausschnittrunde (verschmolzen oder zu nah),
                            // übernommen nur, wenn sie nachweislich weniger Befunde hat und sonst nirgends schlechter ist.
                            // Fall organisch-figur 2026-12-08: Rückfall mit einer zu nahen Kontaktbahn, sonst nie repariert.
                            if trial.collision_free && trial.report.fused_count + trial.report.too_close_count > 0 && !trial.report.trims.is_empty() && !engine::cancelled() {
                                let mut trimmed = plain.clone();
                                let cut = supports::job::add_trims(&mut trimmed, &trial.report.trims);
                                if cut > 0 {
                                    if let Some(second) = slice_trial(&engine, &trials, &trimmed) {
                                        let better = second.collision_free && fault_count(&second.report) < fault_count(&trial.report)
                                            && second.report.not_worse_than(&trial.report) && second.report.floating.len() <= trial.report.floating.len();
                                        supports::plan::profile(&format!("Rückfall ohne Optimierung: {cut} Ausschnitte, verschmolzen {} -> {}, zu nah {} -> {}, übernommen {better}",
                                            trial.report.fused_count, second.report.fused_count, trial.report.too_close_count, second.report.too_close_count));
                                        if better { let _ = fs::remove_file(&trial.path); trial = second; } else { let _ = fs::remove_file(&second.path); }
                                    }
                                }
                            }
                            let valid = trial.collision_free && trial.report.blocking().is_empty();
                            let (take, why) = if failing {
                                (valid || fault_count(&trial.report) < fault_count(&before), "die optimierte Variante bestand die Stützenprüfung nicht")
                            } else if valid && trial.report.not_worse_than(&before) {
                                match (seconds, filament, trial.seconds, trial.filament) {
                                    (Some(ta), Some(fa), Some(tp), Some(fp)) => supports::adaptive::prefer_plain(goal, (ta, fa), (tp, fp)).map_or((false, ""), |why| (true, why)),
                                    _ => (false, ""),
                                }
                            } else { (false, "") };
                            supports::plan::profile(&format!("Adaptiv-Vergleich {}: Prüfung bestanden {}, Zeit {:?} -> {:?}, Filament {:?} -> {:?}, übernommen {take}", goal.name(), !failing, seconds, trial.seconds, filament, trial.filament));
                            if take {
                                let _ = fs::remove_file(&path);
                                path = trial.path; sliced = trial.sliced; prepared = trial.prepared;
                                adaptive_note = Some(format!("Stützenoptimierung zurückgenommen ({why}); gedruckt wird die eingestellte Stützenform."));
                            } else {
                                let _ = fs::remove_file(&trial.path);
                            }
                        } else if failing {
                            adaptive_note = Some("Optimierte Stützen bestehen die Prüfung nicht, und die Variante ohne Optimierung ließ sich nicht prüfen.".into());
                        }
                        if engine::cancelled() { return Err("Slicing abgebrochen.".into()); }
                    }
                }
            }
        }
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
                    if padded>0 {text.push_str(&format!(", {padded} schwache Kontakte mit Stützplättchen verbessert"));}
                    if repaired>0 {text.push_str(&format!(", {repaired} schwache Kontakte mit Prusa verbessert"));}
                    if own_native>0 {text.push_str(&format!(", {own_native} Prusa-Pfeiler wegen zu schwachem Kontakt als eigene Stütze gebaut"));}
                    if let Some((a,b))=own_native_time.filter(|(a,b)| *a>0.0 && b>a) {
                        if !warning.is_empty(){warning.push('\n');}
                        warning.push_str(&format!("Für ausreichenden Kontakt wurden {own_native} Prusa-Pfeiler als eigene Stützen gebaut; die Druckzeit steigt laut Engine um {:.0} min ({:+.0} %).", (b-a)/60.0, (b/a-1.0)*100.0));
                    }
                    if let Some(note)=&adaptive_note { if !warning.is_empty(){warning.push('\n');} warning.push_str(note); }
                    // Gesperrte Stützen ersetzt kein Rückfall: Befunde in ihrer Nähe werden ausdrücklich genannt.
                    let near_locked: Vec<[f64; 3]> = locked.iter().filter(|q| report.floating.iter().chain(&report.missing).chain(&report.broken).chain(&report.weak).chain(&report.too_close)
                        .any(|p| (p[0]-q[0]).hypot(p[1]-q[1]) <= 4.0 && p[2] <= q[2] + 1.0)).copied().collect();
                    if !near_locked.is_empty() {
                        if !warning.is_empty(){warning.push('\n');}
                        warning.push_str(&format!("{} gesperrte Stützen haben Befunde und wurden nicht automatisch ersetzt: {}. Zum automatischen Rückfall die Sperre aufheben oder die Stützen selbst ändern.",
                            near_locked.len(), near_locked.iter().take(4).map(|p| format!("X {:.1} Y {:.1} Z {:.1}", p[0], p[1], p[2])).collect::<Vec<_>>().join(", ")));
                    }
                    blocking_reasons = report.blocking();
                    if preview.arcs > 0 { blocking_reasons.push("nicht auswertbare Bögen".into()); }
                    json!({"text": text, "warning": warning, "blocking": blocking_reasons, "hard": !blocking_reasons.is_empty(), "intendedContacts": report.intended, "fused": report.fused_count, "floating": report.floating.len(), "fallback": rounds, "trialSlices": trials.get()})
                }
                Err(error) => {
                    blocking_reasons = vec!["Stützen konnten nicht geprüft werden".into()];
                    json!({"text": "Stützen nicht geprüft", "warning": format!("Stützen konnten nicht geprüft werden: {error}"), "blocking": blocking_reasons, "hard": true})
                }
            };
        }
        // Kennzeile und Prüfstand gehören zum fertigen Inhalt: erst kennzeichnen, dann umwandeln, dann festhalten.
        release::mark(&sliced.output, &job_id)?;
        let mut output = sliced.output.clone();
        if binary {
            set_job_status("Binären G-Code schreiben");
            let text = fs::read_to_string(&sliced.output).map_err(|e| e.to_string())?;
            output = preview_directory()?.join(format!("{}.bgcode", uid("preview")));
            let encoded = crate::bgcode::from_ascii(&text);
            release::same_print(&text, &encoded)?;
            fs::write(&output, encoded).map_err(|e| e.to_string())?;
        }
        {
            let record = release::Record { job: job_id.clone(), problems: blocking_reasons.clone(), checks: prepared.checks.clone(), config: Some(job.config.clone()) };
            release::register(&sliced.output, &record)?;
            if binary { release::register(&output, &record)?; }
        }
        Ok(json!({"output": output.to_string_lossy(), "preview": sliced.output.to_string_lossy(), "log": sliced.log, "effective": sliced.effective, "supportInfo": support_info, "partBottom": sliced.part_bottom, "printOrder": sliced.print_order, "notes": sliced.notes}))
    }).await
}
/// Ein vollständig geslicter und geprüfter Kandidat.
struct Trial {
    path: PathBuf,
    sliced: engine::Sliced,
    prepared: supports::job::Prepared,
    report: supports::inspect::Report,
    collision_free: bool,
    /// Erste Überschneidung eigener und Prusa-Stützbahnen, falls vorhanden.
    overlap: Option<[f64; 3]>,
    seconds: Option<f64>,
    filament: Option<f64>,
}

/// Slict einen Kandidatenauftrag und prüft ihn wie den Hauptauftrag. `None`: nicht prüfbar (dann gilt er nie als besser).
/// Der übergebene Auftrag bleibt unerweitert (wie in den Reparaturrunden), damit er Basis weiterer Kandidaten sein kann.
fn slice_trial(engine: &engine::Engine, count: &std::cell::Cell<usize>, job: &project::Job) -> Option<Trial> {
    count.set(count.get() + 1);
    let mut job = job.clone();
    let job = &mut job;
    let prepared = expand_supports(engine, job).ok()?;
    if prepared.has_automatic_trial() || engine::cancelled() { return None; }
    let path = preview_directory().ok()?.join(format!("{}.gcode", uid("preview")));
    let checked = engine.slice(job, &path).ok().and_then(|sliced| {
        let preview = gcode::load(&path.to_string_lossy(), |_| {}).ok().filter(|p| p.arcs == 0)?;
        let report = supports::inspect::inspect(&preview, &prepared.checks);
        let needs_mixed_check = job.models.iter().any(|m| m.name.starts_with("Simpliy-Stuetze"));
        let overlap_result = if needs_mixed_check { supports::inspect::mixed_support_overlap(&preview) } else { Ok(None) };
        let collision_free = matches!(overlap_result, Ok(None));
        let overlap = overlap_result.ok().flatten();
        let text = fs::read_to_string(&path).unwrap_or_default();
        Some((sliced, report, collision_free, overlap, gcode_seconds(&text), gcode_number(&text, "filament used [mm]")))
    });
    match checked {
        Some((sliced, report, collision_free, overlap, seconds, filament)) => Some(Trial { path, sliced, prepared, report, collision_free, overlap, seconds, filament }),
        None => { let _ = fs::remove_file(&path); None }
    }
}

/// Summe aller Befundarten der Stützenprüfung.
fn fault_count(r: &supports::inspect::Report) -> usize {
    r.floating.len() + r.missing.len() + r.broken.len() + r.weak.len() + r.fused_count + r.too_close_count
}

/// Kommentarwert „; <key> = <zahl>“ der Engine.
fn gcode_number(text: &str, key: &str) -> Option<f64> {
    text.lines().rev().take(4000).find_map(|line| line.strip_prefix("; ")?.strip_prefix(key)?.trim_start_matches([' ', '=']).trim().parse().ok())
}

/// Geschätzte Druckzeit der Engine in Sekunden („; estimated printing time (normal mode) = 1d 2h 3m 4s“).
fn gcode_seconds(text: &str) -> Option<f64> {
    let value = text.lines().rev().take(4000).find_map(|line| line.strip_prefix("; estimated printing time (normal mode)").map(|v| v.trim_start_matches([' ', '=']).trim().to_owned()))?;
    let mut total = 0.0;
    for part in value.split_whitespace() {
        let (number, unit) = part.split_at(part.find(|c: char| !c.is_ascii_digit())?);
        let n: f64 = number.parse().ok()?;
        total += n * match unit { "d" => 86400.0, "h" => 3600.0, "m" => 60.0, "s" => 1.0, _ => return None };
    }
    Some(total)
}

#[cfg(test)]
mod trial_tests {
    #[test]
    fn engine_time_and_filament_are_read_from_the_gcode_comments() {
        let text = "G1 X1\n; filament used [mm] = 47495.81\n; estimated printing time (normal mode) = 1d 2h 25m 40s\n";
        assert_eq!(super::gcode_seconds(text), Some(86400.0 + 2.0 * 3600.0 + 25.0 * 60.0 + 40.0));
        assert_eq!(super::gcode_number(text, "filament used [mm]"), Some(47495.81));
        assert_eq!(super::gcode_seconds("; estimated printing time (normal mode) = 33m 3s"), Some(1983.0));
        assert_eq!(super::gcode_seconds("nichts"), None);
    }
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
        let (bytes, status) = release::permitted(&src)?;
        if status == release::Status::Unchecked { return Err("Nicht freigegeben: Diese Vorschau hat keinen Prüfstand. Bitte neu slicen.".into()); }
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
