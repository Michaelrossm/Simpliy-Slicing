// Düsenwerte: eine feste Liste von Parametern je Drucker und Düsengröße (wie die Farbwerte beim Material).
// Vorbelegt mit den Herstellerwerten (frontend/nozzle-defaults.json), eigene Eingaben liegen im Drucker (printer.nozzle_sets).
// Sie gelten beim Slicen statt der Prozesswerte; von Hand, per Auto-Konfiguration oder Material gesetzte Werte haben Vorrang. Gespeicherte Werte bleiben unverändert.

import {derivedSet, gapSet, singleValues, originalNozzle, temperatureOffset} from './nozzle-derive.js';
import {withAutoWidth, autoWidth} from './profiles.js';

/** [Gruppe, [[Schlüssel, Beschriftung, Einheit]]] – nur Werte, die wirklich von der Düse abhängen. Aufbau, Brücken, Beschleunigung, Einzug
 * und Füllung gehören zu Drucker, Material oder Entwurf und werden von der Düse nicht angefasst. */
export const NOZZLE_FIELDS = [
  ['Temperatur', [['temperature', 'Düsentemperatur', '°C'], ['first_layer_temperature', 'Düsentemperatur erste Schicht', '°C']]],
  ['Schichthöhe', [['layer_height', 'Schichthöhe (nur wenn die gewählte nicht passt)', 'mm'], ['min_layer_height', 'Kleinste Schichthöhe', 'mm'], ['max_layer_height', 'Größte Schichthöhe', 'mm'], ['first_layer_height', 'Erste Schicht', 'mm']]],
  ['Linienbreiten', [['extrusion_width', 'Standard', 'mm'], ['first_layer_extrusion_width', 'Erste Schicht', 'mm'], ['external_perimeter_extrusion_width', 'Außenwand', 'mm'],
    ['perimeter_extrusion_width', 'Innenwände', 'mm'], ['infill_extrusion_width', 'Füllung', 'mm'], ['solid_infill_extrusion_width', 'Massive Füllung', 'mm'],
    ['top_infill_extrusion_width', 'Oberseite', 'mm'], ['support_material_extrusion_width', 'Stützen', 'mm']]],
  ['Wände und Deckschichten', [['perimeters', 'Anzahl Wände', ''], ['top_solid_min_thickness', 'Mindestdicke oben', 'mm'], ['bottom_solid_min_thickness', 'Mindestdicke unten', 'mm']]],
  ['Brücken und Überhänge (nur Herstellerwerte)', [['thick_bridges', 'Dicke Brücken', 'ja/nein'], ['bridge_flow_ratio', 'Brücken-Flussverhältnis', ''], ['bridge_speed', 'Brücken', 'mm/s'],
    ['overhang_speed_1', 'Überhang 25 % Auflage', 'mm/s / %'], ['overhang_speed_2', 'Überhang 50 % Auflage', 'mm/s / %'], ['overhang_speed_3', 'Überhang 75 % Auflage', 'mm/s / %'],
    ['over_bridge_speed', 'Über Brücken', 'mm/s / %']]],
  ['Geschwindigkeiten', [['external_perimeter_speed', 'Außenwand', 'mm/s'], ['perimeter_speed', 'Innenwände', 'mm/s'], ['small_perimeter_speed', 'Kleine Wände', 'mm/s'],
    ['infill_speed', 'Füllung', 'mm/s'], ['solid_infill_speed', 'Massive Füllung', 'mm/s'], ['top_solid_infill_speed', 'Oberseite', 'mm/s'], ['support_material_speed', 'Stützen', 'mm/s'],
    ['gap_fill_speed', 'Lücken', 'mm/s']]],
  ['Stützen und Raft', [['support_material_contact_distance', 'Abstand zum Teil', 'mm'], ['support_material_xy_spacing', 'Seitlicher Abstand', 'mm / %'], ['support_material_spacing', 'Musterabstand', 'mm'],
    ['support_material_interface_spacing', 'Kontaktabstand', 'mm'], ['raft_contact_distance', 'Raft-Abstand', 'mm'], ['support_tree_tip_diameter', 'Baumstützen: Spitze', 'mm']]],
];
export const NOZZLE_KEYS = NOZZLE_FIELDS.flatMap(([, fields]) => fields.map(f => f[0]));
export const TEMPERATURE_KEYS = NOZZLE_FIELDS[0][1].map(f => f[0]);
/** Werte ohne verlässliche Regel: Sie wechseln nur, wenn es für den Drucker Herstellerwerte je Düse gibt. „Überhänge erkennen“ bleibt immer. */
export const MAKER_ONLY = ['thick_bridges', 'bridge_flow_ratio', 'bridge_speed', 'overhang_speed_1', 'overhang_speed_2', 'overhang_speed_3', 'over_bridge_speed'];
/** Werte, die im Herstellerpaket im Druckprofil stehen (alle anderen im Druckerprofil). */
export const FROM_PRINT_PROFILE = NOZZLE_KEYS.filter(k => !/^(min_layer_height|max_layer_height)/.test(k) && !TEMPERATURE_KEYS.includes(k));

/** Von Hand, über eine Auto-Konfiguration oder das Material gesetzt: Diese bewusste Wahl geht den Düsenwerten vor. */
export const chosenInProcess = (proc, key) => { const origin = proc?.origins?.[key] || ''; return origin === 'Manuell' || (origin.includes(': ') && !origin.startsWith('Hersteller')); };
const isWidth = key => key.endsWith('extrusion_width');
const sizeKey = size => String(Number(size));

/** Herstellerwerte eines Katalogdruckers für eine Düse (leer, wenn es keine gibt). */
export const makerSet = (defaults, entry, size) => defaults?.[entry?.id]?.sizes?.[sizeKey(size)] || {};

/**
 * Grundlage für eine Düse: die Herstellerwerte, sonst der Durchschnitt aller Herstellerprofile (core/nozzle-derive.js).
 * Hat der Katalogdrucker eigene Düsenvarianten, bleiben Tempo und Einzug bei diesen.
 */
export function baseSet(defaults, entry, printer, size, values, original = originalNozzle(printer, printer?.catalog_id && printer.catalog_id === entry?.id ? entry : null)) {
  const maker = makerSet(defaults, entry, size);
  const ours = set => Object.fromEntries(Object.entries(set).filter(([k]) => NOZZLE_KEYS.includes(k)));
  const ruled = set => Object.fromEntries(Object.entries(ours(set)).filter(([k]) => !MAKER_ONLY.includes(k))); // ohne Durchschnittswerte
  // Bei der Originaldüse gilt das Originalprofil: nichts wird darübergelegt.
  if (Math.abs(Number(size) - original) < 1e-6) return {values: ours(singleValues(values)), derived: false, original: true, maker: {}};
  const ctx = {size: Number(size), original, values, scale: !Object.keys(entry?.nozzleVariants || {}).length};
  // Herstellerwerte gelten; nur wo weder sie noch der Prozess etwas haben, füllt der Durchschnitt die Lücke.
  if (Object.keys(maker).length) return {values: {...ruled(gapSet(defaults, ctx)), ...ours(maker)}, derived: false, maker};
  return {values: ruled(derivedSet(defaults, ctx)), derived: true, maker: {}};
}

/** Wirksame Düsenwerte: Grundlage, darüber die eigenen Eingaben des Druckers. */
export function nozzleSet(printer, base, size) {
  return {...base, ...(printer?.nozzle_sets?.[sizeKey(size)] || {})};
}

/** Eigenen Wert setzen; leer oder gleich dem Herstellerwert entfernt die Eingabe. */
export function setNozzleValue(printer, base, size, key, text) {
  if (!NOZZLE_KEYS.includes(key) || TEMPERATURE_KEYS.includes(key)) return false; // Temperaturen: nur Offset auf das Material
  const value = String(text ?? '').trim().replace(',', '.');
  if (value && !/^\d+(\.\d+)?%?$/.test(value)) return false;
  const all = (printer.nozzle_sets ??= {});
  const own = (all[sizeKey(size)] ??= {});
  if (!value || value === base[key]) delete own[key];
  else own[key] = value;
  if (!Object.keys(own).length) delete all[sizeKey(size)];
  if (!Object.keys(all).length) delete printer.nozzle_sets;
  return true;
}

export function resetNozzle(printer, size) {
  for (const field of ['nozzle_sets', 'nozzle_offsets']) {
    delete printer[field]?.[sizeKey(size)];
    if (printer[field] && !Object.keys(printer[field]).length) delete printer[field];
  }
}

/** Neuen Wert in der Form des vorhandenen setzen (Zahl, Text, Liste je Werkzeug, Wert mit Prozentkennzeichen). */
function replace(old, text) {
  const percent = text.endsWith('%'), n = Number(percent ? text.slice(0, -1) : text);
  if (Array.isArray(old)) return old.map(v => replace(v, text));
  if (old && typeof old === 'object' && 'value' in old) return {...old, value: n, is_percent: percent};
  if (typeof old === 'boolean') return n === 1;
  // Ein Prozentwert darf nie als Zahl in mm oder mm/s weitergegeben werden.
  return typeof old === 'number' && !percent ? n : text;
}

/** Eine Abweichung auf einen Wert rechnen; Form und Prozentkennzeichen bleiben. */
export function shiftValue(old, delta) {
  const round = n => Math.round(n * 1000) / 1000;
  if (Array.isArray(old)) return old.map(v => shiftValue(v, delta));
  if (old && typeof old === 'object' && 'value' in old) return {...old, value: round(Number(old.value) + delta)};
  if (typeof old === 'number') return round(old + delta);
  const text = String(old ?? '').trim().replace(',', '.');
  if (!/^-?\d*\.?\d+%?$/.test(text)) return old;
  return String(round(Number(text.replace('%', '')) + delta)) + (text.endsWith('%') ? '%' : '');
}

// Maße, die die Düse vorgibt: Hier zählt nur eine Eingabe von Hand, eine Auto-Konfiguration kann sie nicht festhalten.
const BOUND = /(extrusion_width|layer_height)$/;

/**
 * Gilt statt des Düsenwerts der Prozesswert? Von Hand immer; ein selbst eingetragener Düsenwert sonst nie; bei Schichthöhen und Linienbreiten
 * nur von Hand; sonst gehen Material und Auto-Konfigurationen vor. Ausnahme bei abgeleiteten Werten: Tempo aus einer Schichthöhen-Konfiguration
 * wird für die Düse umgerechnet.
 */
export function blocked(proc, key, {derived = false, own = false} = {}) {
  const origin = proc?.origins?.[key] || '';
  if (origin === 'Manuell') return true;
  if (own || BOUND.test(key) || !chosenInProcess(proc, key)) return false;
  return !(derived && /_(speed|acceleration)$/.test(key) && /^(Qualität|Schichthöhe): /.test(origin));
}

/** Zuschlag auf eine Temperatur, je Werkzeug; 0 (unbenutzt oder „aus“) bleibt 0. */
function warmer(old, delta) {
  if (Array.isArray(old)) return old.map(v => warmer(v, delta));
  if (typeof old === 'string' && /[;,]/.test(old)) return old.split(/([;,])/).map(v => (/^[;,]$/.test(v) ? v : warmer(v, delta))).join('');
  return Number(old) > 0 ? shiftValue(old, delta) : old;
}

/**
 * Je Parameter: Grundwert des Prozesses, Wert nach der Düse, eigener Offset und Ergebnis. Anzeige und Slicen rechnen hiermit.
 * @returns {{base: object, rows: object, source: object}}
 */
export function explainNozzle(values, proc, printer, defaults, entry, size, original) {
  const found = baseSet(defaults, entry, printer, size, values, original);
  const set = nozzleSet(printer, found.values, size);
  const own = printer?.nozzle_sets?.[sizeKey(size)] || {};
  const offsets = printer?.nozzle_offsets?.[sizeKey(size)] || {};
  const on = !!printer && printer.nozzle_auto !== false; // an, solange nicht abgeschaltet
  const number = v => Number(String([v].flat()[0]?.value ?? [v].flat()[0]).replace(',', '.').replace('%', ''));
  const rows = {};
  for (const key of NOZZLE_KEYS) {
    if (!(key in values) || (MAKER_ONLY.includes(key) && !defaults?.[entry?.id])) continue;
    const base = values[key];
    let target = base, from = '';
    const heat = TEMPERATURE_KEYS.includes(key);
    if (heat) {
      // Gilt auf die Materialtemperatur; nur eine von Hand gesetzte Temperatur bleibt.
      const delta = temperatureOffset(Number(size), original ?? originalNozzle(printer, entry));
      if (on && delta && proc?.origins?.[key] !== 'Manuell') {
        target = warmer(base, delta);
        if (JSON.stringify(target) !== JSON.stringify(base)) from = 'temperatur';
      }
    } else if (on && set[key] !== undefined && !blocked(proc, key, {derived: found.derived, own: own[key] !== undefined})) {
      // Die Schichthöhe bleibt, solange sie zur Düse passt; sonst wäre der Druck nicht möglich.
      const layer = number(base);
      const fits = key === 'layer_height' && own[key] === undefined && layer >= Number(set.min_layer_height ?? 0) - 1e-9 && layer <= Number(set.max_layer_height ?? Infinity) + 1e-9;
      if (!fits) {
        target = replace(base, set[key]);
        from = own[key] !== undefined ? 'eigen' : found.original ? 'original' : found.derived || found.maker?.[key] === undefined ? 'mittel' : 'hersteller';
      }
    }
    const offset = on ? Number(offsets[key]) || 0 : 0;
    rows[key] = {base, target, offset, result: offset ? (heat ? warmer : shiftValue)(target, offset) : target, from, kept: on && !from && proc?.origins?.[key] ? proc.origins[key] : ''};
  }
  return {found, rows};
}

// Einzelwerte, die die Düse nicht ändert, aus alten Importen aber als gleiche Liste je Extruder vorliegen („0%,0%“): die Engine lehnt das ab.
const SINGLE_ONLY = ['elefant_foot_compensation', 'infill_anchor', 'infill_anchor_max', 'gcode_resolution', 'top_solid_layers', 'bottom_solid_layers', 'fill_density',
  'thick_bridges', 'bridge_flow_ratio', 'overhangs', 'overhang_speed_1', 'overhang_speed_2', 'overhang_speed_3', 'over_bridge_speed', 'bridge_speed', 'first_layer_speed',
  'first_layer_infill_speed', 'max_print_speed', 'support_material_interface_speed', 'external_perimeter_acceleration', 'perimeter_acceleration', 'infill_acceleration',
  'solid_infill_acceleration', 'top_solid_infill_acceleration', 'bridge_acceleration', 'first_layer_acceleration', 'travel_acceleration', 'support_material_interface_layers',
  'support_tree_branch_diameter_double_wall', 'support_material_threshold', 'raft_first_layer_density', 'raft_first_layer_expansion', 'brim_separation', 'wipe_tower_bridging',
  'wipe_tower_extra_flow', 'retract_length', 'retract_speed', 'deretract_speed', 'retract_lift', 'retract_before_wipe', 'wipe'];

/**
 * Werte fürs Slicen: Grundwert, Düse, eigener Düsen-Offset. Weitere Offsets (Auto-Konfiguration, Farbe) rechnen danach.
 * Sobald sich eine Linienbreite ändert, ist die automatische Linienbreite aus – außer sie wurde von Hand gewählt.
 */
export function applyNozzleSet(values, proc, printer, defaults, entry, size, original) {
  if (!printer || printer.nozzle_auto === false) return values;
  // Eine Abweichung auf eine Linienbreite zählt auf den angezeigten Wert, bei automatischer Breite also auf diese (nicht auf 0).
  const shifted = autoWidth(values).enabled && Object.entries(printer.nozzle_offsets?.[sizeKey(size)] || {}).some(([key, v]) => isWidth(key) && Number(v));
  const start = shifted ? withAutoWidth(values) : values;
  const {rows} = explainNozzle(start, proc, printer, defaults, entry, size, original);
  const changed = Object.entries(rows).filter(([, row]) => JSON.stringify(row.result) !== JSON.stringify(row.base));
  const single = singleValues(Object.fromEntries(SINGLE_ONLY.filter(k => k in values).map(k => [k, values[k]])));
  if (!changed.length && !Object.keys(single).length) return values;
  const out = {...start, ...single};
  for (const [key, row] of changed) out[key] = row.result;
  // Nach einer Abweichung stehen alle Breiten ausgerechnet da; bliebe die Automatik an, überschriebe sie die Eingabe.
  if (shifted || (changed.some(([key]) => isWidth(key)) && proc?.origins?.['simpliy.auto_width'] !== 'Manuell')) out['simpliy.auto_width'] = false;
  return out;
}

/** Zahl und Einheit (mm/s, % …) des ersten Werts; null bei Text. */
function numberOf(v) {
  const one = [v].flat()[0];
  const text = String(one?.value ?? one ?? '').replace(',', '.').trim();
  const percent = one?.is_percent === true || text.endsWith('%');
  const n = Number(text.replace('%', ''));
  return text !== '' && Number.isFinite(n) && !/[a-z]/i.test(text) ? {n, percent} : null;
}

/** Änderung durch die Düse (Düsenwert minus Grundwert) als Zahl; null, wenn sie sich nicht als Differenz zeigen lässt (Einheit wechselt, Text). */
export function nozzleStepOf(row) {
  const a = numberOf(row?.base), b = numberOf(row?.target);
  return a && b && a.percent === b.percent ? Math.round((b.n - a.n) * 1000) / 1000 : null;
}

/** Eigenen Offset auf die Düsenwerte setzen; 0 oder leer entfernt ihn. */
export function setNozzleOffset(printer, size, key, text, step = 0) {
  if (!NOZZLE_KEYS.includes(key)) return false;
  const value = String(text ?? '').trim().replace(',', '.').replace('−', '-').replace(/^\+/, '');
  if (value && !/^-?\d*\.?\d+$/.test(value)) return false;
  const all = (printer.nozzle_offsets ??= {});
  const own = (all[sizeKey(size)] ??= {});
  // Das Feld zeigt Düsen-Offset plus eigenen Offset; gespeichert wird nur der eigene Anteil.
  const mine = value === '' ? 0 : Math.round((Number(value) - step) * 1000) / 1000;
  if (!mine) delete own[key];
  else own[key] = mine;
  if (!Object.keys(own).length) delete all[sizeKey(size)];
  if (!Object.keys(all).length) delete printer.nozzle_offsets;
  return true;
}
