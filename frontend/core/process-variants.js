// Basis und Varianten: Eine Variante hat wie jeder Prozess alle Werte und folgt der Basis nur dort, wo sie nichts selbst geändert hat.
// `proc.variant` = {base: Prozess-Id, own: [Schlüssel, '@feld_id'], seen: zuletzt übernommener Stand der Basis}.
// Eigene Änderungen werden am Unterschied zu `seen` erkannt, egal auf welchem Weg der Wert geschrieben wurde. Nur eine Ebene.
import {sameValues} from './profiles.js';

/** Zuordnungen wie Drucker, Material, Qualität: sie folgen der Basis wie Werte. */
const isField = key => key.endsWith('_id') && key !== 'library_id' && key !== 'profile_id';
const fieldsOf = proc => Object.fromEntries(Object.entries(proc).filter(([key]) => isField(key)));
const union = (a, b) => new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
const equal = (a, b, key) => Object.hasOwn(a, key) === Object.hasOwn(b, key) && sameValues(a[key], b[key]);
const snapshot = proc => ({values: structuredClone(proc.values || {}), fields: fieldsOf(proc)});

function follow(target, source, key) {
  if (Object.hasOwn(source, key)) target[key] = structuredClone(source[key]);
  else delete target[key];
}

export const baseOf = (proc, processes) => (proc?.variant ? processes.find(p => p.id === proc.variant.base) || null : null);

/** Schlüssel, die die Variante selbst geändert hat (ohne Zuordnungsfelder). */
export const ownKeys = proc => new Set((proc?.variant?.own || []).filter(key => !key.startsWith('@')));

export function makeVariant(source, id, processes, name) {
  const base = baseOf(source, processes) || source;
  let free = name || `${base.name} – Variante`;
  for (let n = 2; processes.some(p => p.name === free); n++) free = `${name || `${base.name} – Variante`} (${n})`;
  const copy = {...structuredClone(source), id, name: free};
  delete copy.library_id;
  // Von einer Variante aus entsteht eine Geschwister-Variante mit denselben eigenen Werten.
  if (base === source) copy.variant = {base: source.id, own: [], seen: snapshot(source)};
  return copy;
}

export function syncVariants(processes) {
  for (const proc of processes) {
    if (!proc.variant) continue;
    const base = baseOf(proc, processes);
    if (!base || base === proc || base.variant || !base.values || !proc.values) {
      delete proc.variant;
      continue;
    }
    const {seen} = proc.variant;
    // Anderer Drucker als zuletzt: ruht, bis er wieder passt.
    if (proc.printer_id !== seen.fields.printer_id) continue;
    const own = new Set(proc.variant.own);
    for (const key of union(proc.values, seen.values)) if (!equal(proc.values, seen.values, key)) own.add(key);
    const fields = fieldsOf(proc);
    for (const key of union(fields, seen.fields)) if (!equal(fields, seen.fields, key)) own.add(`@${key}`);

    proc.origins ??= {};
    for (const key of union(proc.values, base.values)) {
      if (own.has(key) || equal(proc.values, base.values, key)) continue;
      follow(proc.values, base.values, key);
      follow(proc.origins, base.origins || {}, key);
    }
    const from = fieldsOf(base);
    for (const key of union(fields, from)) if (!own.has(`@${key}`)) follow(proc, from, key);
    proc.variant = {base: base.id, own: [...own], seen: snapshot(base)};
  }
}

/** Einen Wert (oder ohne `key` alle) wieder wie in der Basis. */
export function resetToBase(proc, processes, key) {
  const base = baseOf(proc, processes);
  if (!base) return false;
  if (key === undefined) {
    const from = fieldsOf(base);
    for (const field of union(fieldsOf(proc), from)) follow(proc, from, field);
    proc.values = structuredClone(base.values);
    proc.origins = structuredClone(base.origins || {});
    proc.variant = {base: base.id, own: [], seen: snapshot(base)};
    return true;
  }
  proc.variant.own = proc.variant.own.filter(k => k !== key);
  follow(proc.values, base.values, key);
  follow((proc.origins ??= {}), base.origins || {}, key);
  follow(proc.variant.seen.values, base.values, key);
  return true;
}

/**
 * Rückgängig/Wiederholen für einen Prozess, der zusammen mit einer Zuweisung angelegt wurde.
 * Er verschwindet nur, wenn ihn kein Teil mehr nutzt und keine Variante auf ihm aufbaut; „Wiederholen“ bringt ihn
 * mit allen inzwischen geänderten Werten zurück.
 */
export function createdProcessStep(state, id, previousActive) {
  let removed = null;
  return {
    undo() {
      const now = state();
      const used = now.models.some(m => m.process === id || Object.values(m.zone_processes || {}).includes(id))
        || now.processes.some(p => p.variant?.base === id);
      const found = now.processes.find(p => p.id === id);
      if (used || !found) return;
      removed = found;
      now.processes = now.processes.filter(p => p !== found);
      if (now.active_process_id === id) now.active_process_id = previousActive;
    },
    redo() {
      const now = state();
      if (!removed || now.processes.some(p => p.id === id)) return;
      now.processes.push(removed);
      now.active_process_id = id;
      removed = null;
    },
  };
}
