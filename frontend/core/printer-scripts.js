// Skripte (Start-, End-, Schicht-, Werkzeugwechsel-G-Code …) gehören zum Drucker. Sie standen in importierten Profilen aber auch in Prozessen und
// Materialien und wirkten dadurch für jeden Drucker ("global"). Hier: die Liste der Druckerskripte, Umstellung von Simplify3D-Platzhaltern auf Prusa
// und das Verschieben der Skripte aus Prozessen, gespeicherten Prozessen und Materialien in den Drucker. Ersetzte Werte bleiben als Sicherung erhalten.

/** Skriptfelder des Druckers (Schlüssel, Beschriftung). */
export const PRINTER_SCRIPTS = [
  ['start_gcode', 'Start-G-Code'], ['end_gcode', 'End-G-Code'], ['before_layer_gcode', 'Vor dem Schichtwechsel'], ['layer_gcode', 'Nach dem Schichtwechsel'],
  ['toolchange_gcode', 'Werkzeugwechsel'], ['pause_print_gcode', 'Pause'], ['color_change_gcode', 'Farbwechsel'], ['template_custom_gcode', 'Eigener G-Code (Vorlage)'],
];
export const SCRIPT_KEY_LIST = PRINTER_SCRIPTS.map(([key]) => key);

// Simplify3D-Platzhalter -> Prusa-Platzhalter (Werkzeug 0; build_* = Grenzen des ersten Layers der Modelle)
const S3D = [['[bed0_temperature]', '[first_layer_bed_temperature]'], ['[extruder0_temperature]', '[first_layer_temperature]'],
  ['[build_min_x]', '{first_layer_print_min[0]}'], ['[build_min_y]', '{first_layer_print_min[1]}'], ['[build_max_x]', '{first_layer_print_max[0]}'], ['[build_max_y]', '{first_layer_print_max[1]}']];

/** Simplify3D-Platzhalter durch die der Prusa-Engine ersetzen. */
export const s3dToPrusa = text => S3D.reduce((out, [from, to]) => out.split(from).join(to), String(text ?? ''));

/** Aufruf des RRF-Startmakros mit festen Zahlen (gilt nur für ein Modell): Pfad behalten, Zahlen durch Platzhalter der Engine ersetzen. */
const LITERAL = /^(\s*M98\s+P"[^"]+start\.g")\s+S-?[\d.]+\s+H-?[\d.]+\s+X-?[\d.]+\s+Y-?[\d.]+\s+I-?[\d.]+\s+J-?[\d.]+\s*$/;
const MACRO_ARGUMENTS = 'S[first_layer_bed_temperature] H[first_layer_temperature] X{first_layer_print_min[0]} Y{first_layer_print_min[1]} I{first_layer_print_max[0]} J{first_layer_print_max[1]}';

/** Skripttext für den Drucker: Simplify3D-Platzhalter umstellen, feste Zahlen im Startmakro-Aufruf durch Platzhalter ersetzen. */
export function printerScriptText(key, text) {
  let out = String(text ?? '');
  const literal = key === 'start_gcode' ? out.match(LITERAL) : null;
  if (literal) out = `${literal[1]} ${MACRO_ARGUMENTS}`;
  return s3dToPrusa(out);
}

const filled = value => value !== undefined && value !== null && !(typeof value === 'string' && value.trim() === '') && !(Array.isArray(value) && !value.length);

/**
 * Skripte aus Prozessen, gespeicherten Prozessen und Materialien in die Drucker verschieben.
 * - Je Drucker und Feld gilt, in dieser Reihenfolge: der aktive Prozess, andere Prozesse des Druckers, gespeicherte Prozesse des Druckers.
 * - Gibt es mehrere verschiedene Werte, bleibt der erste; die anderen stehen in `conflicts` und in der Sicherung.
 * - Materialien tragen keine Druckerskripte: die Felder werden entfernt (sie wirkten nicht auf den Druck, siehe applyMaterial) und gesichert.
 * Alles Entfernte steht in `state.script_backup` (die letzten 5 Läufe).
 * @returns {{moved: string[], conflicts: string[], cleared: number, materials: number}}
 */
export function moveScriptsToPrinters(state, {now = new Date().toISOString(), isPrinterKey = () => false} = {}) {
  // Skripte plus (optional) alle weiteren Werte der Druckerebene, die ein Prozess fälschlich trägt und die den Drucker überschreiben würden
  const owned = key => SCRIPT_KEY_LIST.includes(key) || isPrinterKey(key);
  const report = {moved: [], conflicts: [], cleared: 0, materials: 0};
  const backup = {at: now, processes: [], library: [], materials: []};
  const processes = state.processes || [];
  const library = state.process_library || [];
  const activeId = state.active_process_id;
  const take = (values, owner, list, scriptsOnly = false) => {
    const removed = {};
    for (const key of Object.keys(values || {})) if (scriptsOnly ? SCRIPT_KEY_LIST.includes(key) : owned(key)) { removed[key] = values[key]; delete values[key]; report.cleared++; }
    if (Object.keys(removed).length) list.push({...owner, values: removed});
    return removed;
  };
  for (const printer of state.printers || []) {
    // Reihenfolge der Quellen: aktiver Prozess zuerst
    const own = processes.filter(p => p.printer_id === printer.id && p.values);
    own.sort((a, b) => (b.id === activeId) - (a.id === activeId));
    const sources = [
      ...own.map(p => ({values: p.values, origins: p.origins, owner: {id: p.id, name: p.name}, list: backup.processes})),
      ...library.filter(e => e.data?.printer_id === printer.id && e.data?.values).map(e => ({values: e.data.values, origins: e.data.origins, owner: {id: e.id, name: e.name}, list: backup.library})),
    ];
    const chosen = {};
    for (const source of sources) {
      const before = {...source.values};
      take(source.values, source.owner, source.list);
      for (const key of Object.keys(before).filter(owned)) {
        if (!filled(before[key])) continue;
        const text = SCRIPT_KEY_LIST.includes(key) ? printerScriptText(key, before[key]) : before[key];
        if (!(key in chosen)) chosen[key] = text;
        else if (JSON.stringify(chosen[key]) !== JSON.stringify(text)) report.conflicts.push(`${printer.name}: ${key} in „${source.owner.name}“ weicht ab (nicht übernommen, gesichert)`);
        if (source.origins) delete source.origins[key];
      }
    }
    printer.settings ??= {};
    for (const [key, text] of Object.entries(chosen)) { printer.settings[key] = text; report.moved.push(`${printer.name}: ${key}`); }
  }
  // Prozesse und gespeicherte Prozesse ohne vorhandenen Drucker: Skripte nur entfernen, wenn es einen Drucker gäbe, dem sie gehören – sonst unberührt
  for (const material of [...(state.filaments || []), ...(state.printers || []).flatMap(p => p.material_profiles || [])]) {
    const removed = take(material.settings, {id: material.id, name: material.name}, backup.materials, true);
    if (Object.keys(removed).length) report.materials++;
  }
  if (backup.processes.length || backup.library.length || backup.materials.length) state.script_backup = [...(state.script_backup || []), backup].slice(-5);
  return report;
}
