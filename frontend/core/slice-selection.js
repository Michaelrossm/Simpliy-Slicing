// Prozessauswahl vor dem Slicen: Gibt es mehrere Prozesse für denselben Drucker, wird gewählt, welche für diesen Druck verwendet werden,
// und (bei mehr als einem verwendeten Prozess) ob Schicht für Schicht (kontinuierlich) oder Bauteil nach Bauteil (sequentiell) gedruckt wird.
// Die Auswahl wirkt nur für den Auftrag: Bauteile, deren Prozess nicht gewählt ist, werden nicht mitgedruckt; nichts davon ändert Prozesse oder Bauteile dauerhaft.
// Sequentiell = Prusa „Objekte nacheinander drucken“ (complete_objects) mit der maximalen Räumungshöhe (extruder_clearance_height).


export const MODES = ['continuous', 'sequential'];

/** Druckkopf-Werte des Druckers (Räumungshöhe/-radius) aus dem wirksamen Prozess; fehlt ein Wert, bleibt er null (nichts wird erfunden). */
export function headOf(values) {
  const num = key => { const v = Number(String(Array.isArray(values?.[key]) ? values[key][0] : values?.[key]).replace(',', '.')); return v > 0 ? v : null; };
  return {height: num('extruder_clearance_height'), radius: num('extruder_clearance_radius')};
}

/** Prozesse des Druckers, aus denen gewählt werden kann (nur Prozesse mit Werten). */
export const candidatesOf = (processes, printerId) => processes.filter(p => p.values && p.printer_id === printerId);

export const effectiveProcess = (model, processes, activeId) => processes.find(p => p.id === model.process) || processes.find(p => p.id === activeId);

/** Ids der vom Auftrag verwendeten Prozesse: Prozess der Bauteile (sonst aktiver Prozess) und deren Zonenprozesse. */
export function usedIds(models, processes, activeId) {
  const ids = [];
  for (const model of models) {
    if (model.enabled === false) continue;
    for (const id of [effectiveProcess(model, processes, activeId)?.id, ...(model.zone_processes || [])]) if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Vorbelegung: letzte Wahl dieser Platte (soweit die Prozesse noch existieren und damit noch ein Bauteil gedruckt wird), sonst die vom Auftrag verwendeten Prozesse. */
export function defaultChoice(cands, models, processes, activeId, saved, head = {}) {
  const known = new Set(cands.map(c => c.id));
  const fromSaved = (saved?.ids || []).filter(id => known.has(id));
  const used = usedIds(models, processes, activeId).filter(id => known.has(id));
  const clearance = Number(saved?.clearance) > 0 ? Number(saved.clearance) : head.height ?? '';
  const printsSomething = models.some(m => m.enabled !== false && fromSaved.includes(effectiveProcess(m, processes, activeId)?.id));
  return {ids: printsSomething ? fromSaved : used, mode: MODES.includes(saved?.mode) ? saved.mode : 'continuous', clearance};
}

/** Sind mehrere gewählte Prozesse im Auftrag tatsächlich in Gebrauch und bleiben mindestens zwei Bauteile übrig (nur dann gibt es einen Druckmodus)? */
export function multiProcess(models, processes, activeId, ids) {
  const chosen = new Set(ids);
  const parts = models.filter(m => m.enabled !== false && chosen.has(effectiveProcess(m, processes, activeId)?.id)).length;
  return parts > 1 && usedIds(models, processes, activeId).filter(id => chosen.has(id)).length > 1;
}

/**
 * Wendet die Wahl vorübergehend an und liefert `restore()`. Bauteile mit nicht gewähltem Prozess werden abgeschaltet,
 * nicht gewählte Zonenprozesse aus den Bauteilen genommen; sequentiell setzt complete_objects und die Räumungshöhe im Hauptprozess
 * (die Reihenfolge der Bauteile bestimmt die Engine).
 * @param models Bauteile der Platte
 * @returns {{error: string} | {restore: Function, excluded: number, main: object}}
 */
export function applyChoice({models, processes, activeId, choice}) {
  const chosen = new Set(choice.ids);
  const undo = [];
  const restore = () => { for (let i = undo.length - 1; i >= 0; i--) undo[i](); undo.length = 0; };
  let excluded = 0;
  const excludedNames = [], droppedZones = [];
  for (const model of models) {
    if (model.enabled === false) continue;
    const proc = effectiveProcess(model, processes, activeId);
    if (proc && !chosen.has(proc.id)) { const before = model.enabled; model.enabled = false; undo.push(() => { if (before === undefined) delete model.enabled; else model.enabled = before; }); excluded++; excludedNames.push(model.name || model.id); }
  }
  for (const model of models) {
    if (!model.zone_processes?.some(id => !chosen.has(id))) continue;
    const before = model.zone_processes;
    const kept = before.filter(id => chosen.has(id));
    if (model.enabled !== false) droppedZones.push(model.name || model.id);
    if (kept.length) model.zone_processes = kept; else delete model.zone_processes;
    undo.push(() => { model.zone_processes = before; });
  }
  const remaining = models.filter(m => m.enabled !== false);
  if (!remaining.length) { restore(); return {error: 'Mit dieser Auswahl bleibt kein Bauteil zum Drucken. Bitte mindestens einen verwendeten Prozess wählen.'}; }
  // Sequentieller Druck mit Zonen: Native Höhenbereiche gehören je Bauteil zur Engine (Z beginnt je Bauteil neu, gemessen: engine.rs sequential_with_zones_real_engine);
  // die Nachbearbeitung der Zonenwerte arbeitet je Schicht und Objektmarke. Die alte G-Code-Zusammenführung (nur ein Modell) bleibt bei mehreren Bauteilen ausgeschlossen (zoneBlockReason).
  const main = effectiveProcess(remaining[0], processes, activeId);
  if (choice.mode === 'sequential' && multiProcess(models, processes, activeId, choice.ids) && main?.values) {
    // Die Werte gelten für die ganze Platte: auch in den Zonenprozessen der Bauteile setzen, sonst läge ein Unterschied vor, den die Engine nicht je Höhenbereich kennt.
    const targets = new Set([main]);
    for (const model of remaining) for (const id of model.zone_processes || []) { const zp = processes.find(x => x.id === id); if (zp?.values) targets.add(zp); }
    for (const target of targets) {
      for (const [key, value] of [['complete_objects', true], ['extruder_clearance_height', choice.clearance]]) {
        const had = Object.hasOwn(target.values, key), before = target.values[key];
        target.values[key] = value;
        undo.push(() => { if (had) target.values[key] = before; else delete target.values[key]; });
      }
    }
  }
  return {restore, excluded, excludedNames, droppedZones, main};
}
