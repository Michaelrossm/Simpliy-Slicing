// Prozessfarben in der 3D-Ansicht: Farbe je Prozess (nach seiner Stelle in der Liste) und Zuweisen per Klick.
import {effectiveProcess} from './slice-selection.js';
import {printerConflict} from './process-printer-rule.js';
import {makeVariant} from './process-variants.js';

export const PROCESS_COLOURS = ['#e4572e', '#35b35f', '#f3c21a', '#3f7de0', '#2fc4d6', '#a14fd1', '#e8649c', '#9aa5b1'];

export function processColour(processes, id) {
  const at = processes.findIndex(p => p.id === id);
  return at < 0 ? null : PROCESS_COLOURS[at % PROCESS_COLOURS.length];
}

/** Bauteil-Id -> Farbe seines Hauptprozesses. */
export function modelColours(models, processes, activeId) {
  return Object.fromEntries(models.map(m => [m.id, processColour(processes, effectiveProcess(m, processes, activeId)?.id)]));
}

/**
 * Bauteilen einen Hauptprozess geben. Ein gleichnamiger Zonen-Haken entfällt. Bei verschiedenen Druckern bleibt alles unverändert.
 * @returns {{error: string} | {changed: object[]}} `changed` = Bauteile, die einen anderen Hauptprozess bekommen
 */
export function changesFor(models, ids, processId, processes, printerOf) {
  const changed = models.filter(m => ids.includes(m.id) && m.process !== processId);
  for (const model of changed) {
    const error = printerConflict(model, [processId, ...(model.zone_processes || [])], processes, printerOf);
    if (error) return {error};
  }
  return {changed};
}

export function assignProcess(models, processId) {
  for (const model of models) {
    model.process = processId;
    const zones = (model.zone_processes || []).filter(id => id !== processId);
    if (zones.length) model.zone_processes = zones;
    else delete model.zone_processes;
  }
}

/** Variante eines Prozesses für die gewählten Bauteile: folgt ihm, bis ein Wert eigens geändert wird. */
export function processFor(source, models, processes, id) {
  const what = models.length === 1 ? models[0].name : `${models.length} Teile`;
  return makeVariant(source, id, processes, `${source.name} – ${what}`);
}
