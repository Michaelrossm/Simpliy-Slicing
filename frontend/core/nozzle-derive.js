// Düsenwerte für Drucker (und einzelne Felder), zu denen es keine Herstellerwerte gibt. Das Originalprofil (eigenes oder aus dem Slicer) gilt bei
// seiner Originaldüse (originalNozzle) unverändert. Für andere Düsen gelten feste Regeln: Maße folgen dem Durchmesser, eigenes Tempo wird nur
// gesenkt (kleine Düse: Genauigkeit, große Düse: Volumenstrom). Der Durchschnitt der Prusa-Herstellerprofile füllt nur noch fehlende Werte,
// denn er mischt sehr verschiedene Maschinen und ist deshalb sprunghaft.

import {extruderList} from './engine-config.js';

/** Die übliche Originaldüse. */
export const ORIGINAL_NOZZLE = 0.4;

/**
 * Für welche Düse gilt das Originalprofil eines Druckers? Eine ausdrückliche Wahl zählt zuerst. Gibt es mehrere Profile (mehrere Düsen im
 * Katalog oder Prozesse mit verschiedenen Düsen) und ist 0,4 mm darunter, gilt 0,4 mm. Sonst ist die eine Düse des Druckers das Original.
 * @param entry Katalogeintrag, aus dem der Drucker angelegt wurde (oder null)
 * @param profiles Düsen der Prozesse dieses Druckers
 */
export function originalNozzle(printer, entry = null, profiles = []) {
  const chosen = Number(printer?.original_nozzle);
  if (chosen > 0) return chosen;
  const catalog = entry?.nozzles?.length ? entry.nozzles : entry?.nozzle ? [entry.nozzle] : [];
  const own = new Set(profiles.map(Number).filter(n => n > 0));
  if ((catalog.length > 1 || own.size > 1) && (catalog.includes(ORIGINAL_NOZZLE) || own.has(ORIGINAL_NOZZLE))) return ORIGINAL_NOZZLE;
  if (catalog.length === 1) return catalog[0];
  const set = Number([printer?.settings?.nozzle_diameter].flat()[0]);
  return set > 0 ? set : ORIGINAL_NOZZLE;
}

const averages = new WeakMap();
const middle = list => {
  const numbers = list.map(t => ({percent: String(t).endsWith('%'), n: Number(String(t).replace('%', ''))}));
  if (numbers.some(v => !Number.isFinite(v.n))) return list[0];
  // Gemischte Angaben („80%“ und „50“): die häufigere Einheit zählt.
  const percent = numbers.filter(v => v.percent).length * 2 > numbers.length;
  const used = numbers.filter(v => v.percent === percent).map(v => v.n);
  const whole = used.every(Number.isInteger), flag = whole && used.every(n => n === 0 || n === 1);
  const mean = used.reduce((a, b) => a + b, 0) / used.length;
  const value = flag ? Math.round(mean) : whole && Math.abs(mean) >= 10 ? Math.round(mean) : whole && used.every(n => n < 10) ? Math.round(mean) : Math.round(mean * 100) / 100;
  return String(value) + (percent ? '%' : '');
};

const FAST = 100; // Wände ab 100 mm/s: schnelle Maschinen

/** Durchschnitt der Herstellerprofile: {Düse: {Parameter: Wert}}. kind: false = Direktantrieb, true = Bowden, 'fast' = schnelle Maschinen. */
export function averageSizes(defaults, kind) {
  const wantedKind = kind === true ? 'bowden' : kind === 'fast' ? 'fast' : 'direct';
  let cached = defaults && averages.get(defaults);
  if (!cached) {
    cached = {};
    const seen = new Set();
    const found = {direct: {}, bowden: {}, fast: {}};
    for (const printer of Object.values(defaults || {})) {
      const quick = Number(printer.sizes?.['0.4']?.perimeter_speed) >= FAST;
      for (const [size, set] of Object.entries(printer.sizes || {})) {
        const same = size + JSON.stringify(set);
        if (seen.has(same)) continue; // MMU-Varianten zählen nicht doppelt
        seen.add(same);
        const group = Number(set.retract_length) > 2 ? 'bowden' : quick ? 'fast' : 'direct';
        for (const [key, value] of Object.entries(set)) ((found[group][size] ??= {})[key] ??= []).push(value);
      }
    }
    for (const group of Object.keys(found)) {
      cached[group] = Object.fromEntries(Object.entries(found[group]).map(([size, keys]) => [size, Object.fromEntries(Object.entries(keys).map(([key, list]) => {
        const real = /_(speed|acceleration)$/.test(key) ? list.filter(v => Number.parseFloat(v) > 0) : list;
        return [key, middle(real.length ? real : list)];
      }))]));
    }
    // Fehlt ein Wert bei einer Größe, gilt der der nächstgelegenen.
    for (const sizes of Object.values(cached)) for (const [size, set] of Object.entries(sizes)) {
      for (const other of Object.keys(sizes).sort((a, b) => Math.abs(a - size) - Math.abs(b - size))) for (const [key, value] of Object.entries(sizes[other])) set[key] ??= value;
    }
    // Parameter, die nur eine Gruppe kennt (z. B. Überhangtempo), gelten auch für die anderen.
    for (const [name, sizes] of Object.entries(cached)) for (const [size, set] of Object.entries(sizes)) {
      for (const other of ['direct', 'fast', 'bowden'].filter(n => n !== name)) {
        const from = cached[other];
        for (const near of Object.keys(from).sort((a, b) => Math.abs(a - size) - Math.abs(b - size))) for (const [key, value] of Object.entries(from[near])) set[key] ??= value;
      }
    }
    if (defaults) averages.set(defaults, cached);
  }
  return cached[wantedKind];
}

/** Temperaturzuschlag je Düse gegenüber 0,4 mm: mehr Material je Sekunde braucht etwas mehr Wärme. Richtwerte, mit Probedruck prüfen. */
const TEMPERATURE_STEPS = [[0.25, -5], [0.4, 0], [0.6, 5], [0.8, 10]];
const temperatureAt = size => {
  const high = TEMPERATURE_STEPS.findIndex(([d]) => d >= size);
  if (high === 0) return TEMPERATURE_STEPS[0][1];
  if (high < 0) return TEMPERATURE_STEPS.at(-1)[1];
  const [a, x] = TEMPERATURE_STEPS[high - 1], [b, y] = TEMPERATURE_STEPS[high];
  return x + (y - x) * (size - a) / (b - a);
};
export const temperatureOffset = (size, original = ORIGINAL_NOZZLE) => (size > 0 && original > 0 ? Math.round(temperatureAt(size) - temperatureAt(original)) : 0);

const SPEEDS = ['external_perimeter_speed', 'perimeter_speed', 'small_perimeter_speed', 'infill_speed', 'solid_infill_speed', 'top_solid_infill_speed', 'support_material_speed', 'gap_fill_speed'];
/** Volumenstrom eines üblichen Hotends in mm³/s, wenn das Material keine Grenze nennt. */
const FLOW = 15;
const lineArea = size => 1.125 * size * 0.5 * size;

const number = v => {
  const raw = Array.isArray(v) ? v[0] : v;
  if (raw && typeof raw === 'object') return raw.is_percent ? null : Number(raw.value);
  const text = String(raw ?? '').trim().replace(',', '.');
  return /^-?\d*\.?\d+$/.test(text) ? Number(text) : null;
};
const round = (v, step) => String(Math.round(Math.round(v / step) * step * 1000) / 1000);

// Längen, die mit der Düse wachsen: Für Sondergrößen außerhalb der vorhandenen Düsen werden sie linear mit dem Durchmesser hochgerechnet.
// Anzahlen, Prozentwerte, Tempo und Beschleunigung bleiben dort beim Wert der nächsten vorhandenen Düse.
const PROPORTIONAL = /(extrusion_width|layer_height|solid_min_thickness|contact_distance|interface_spacing|support_material_spacing|tip_diameter|infill_anchor_max)$/;

/** Werte für eine beliebige Düse: zwischen den vorhandenen Größen linear, außerhalb für Längen im Verhältnis zur nächsten. */
export function referenceAt(sizes, size) {
  const known = Object.keys(sizes || {}).map(Number).sort((a, b) => a - b);
  if (!known.length) return {};
  if (known.includes(size)) return sizes[String(size)];
  const low = known.filter(k => k < size).at(-1), high = known.find(k => k > size);
  const near = sizes[String(low ?? high)], other = sizes[String(high ?? low)];
  const out = {};
  for (const [key, text] of Object.entries(near)) {
    const a = number(text), b = number(other[key]);
    if (a === null) { out[key] = text; continue; }
    if (low !== undefined && high !== undefined && b !== null) out[key] = round(a + (b - a) * (size - low) / (high - low), 0.01);
    else out[key] = PROPORTIONAL.test(key) && !String(text).endsWith('%') ? round(a * size / (low ?? high), 0.01) : text;
  }
  return out;
}

const missing = (values, key) => {
  const raw = [values?.[key]].flat()[0];
  return raw === undefined || raw === null || raw === '' || (/_(speed|acceleration)$/.test(key) && number(raw) === 0);
};

/** Ältere Importe tragen bei Einzelwerten eine Liste je Extruder mit gleichen Werten („0%,0%“). Als ein Wert ist das keine Änderung. */
export function singleValues(values) {
  const out = {};
  for (const [key, raw] of Object.entries(values || {})) {
    const list = typeof raw === 'string' ? extruderList(raw) : null;
    if (list && list.every(v => v === list[0])) out[key] = raw.split(/[;,]/)[0].trim();
  }
  return out;
}

/** Maße und Tempo nach festen Regeln; Werte, die die Düse nicht bestimmt, fehlen hier. */
function rules(size, original, values, scale) {
  const out = {};
  const fix = (v, step = 0.01) => round(v, step);
  const layer = 0.5 * size;
  out.layer_height = fix(layer, 0.02);
  out.min_layer_height = fix(Math.max(0.05, 0.2 * size));
  out.max_layer_height = fix(Math.floor(75 * size + 1e-9) / 100);
  out.first_layer_height = fix(Math.min(Math.max(0.2, 0.35 * size), Number(out.max_layer_height)));
  for (const key of ['extrusion_width', 'first_layer_extrusion_width', 'external_perimeter_extrusion_width', 'perimeter_extrusion_width', 'infill_extrusion_width', 'solid_infill_extrusion_width']) out[key] = fix(1.125 * size);
  out.top_infill_extrusion_width = fix(1.05 * size);
  out.support_material_extrusion_width = fix(0.9 * size);
  const own = key => number(values?.[key]);
  const percent = key => String([values?.[key]].flat()[0]?.is_percent ? '%' : [values?.[key]].flat()[0] ?? '').endsWith('%');
  // Deckschichten: nie dünner als bisher, bei dicken Schichten mindestens drei oben und zwei unten.
  if (own('top_solid_min_thickness') > 0) out.top_solid_min_thickness = fix(Math.max(own('top_solid_min_thickness'), 3 * layer));
  if (own('bottom_solid_min_thickness') > 0) out.bottom_solid_min_thickness = fix(Math.max(own('bottom_solid_min_thickness'), 2 * layer));
  // Kleine Düse: so viele Wände, dass die Wand mindestens 0,8 mm dick bleibt.
  if (size < original && own('perimeters') > 0) out.perimeters = String(Math.max(own('perimeters'), Math.ceil(0.8 / (1.125 * size) - 1e-9)));
  // Millimeterangaben bei Stützen; Prozentwerte beziehen sich schon auf die Linienbreite, 0 bleibt 0.
  const lengths = (key, factor) => { if (own(key) > 0 && !percent(key)) out[key] = fix(own(key) * factor); };
  lengths('support_material_contact_distance', Math.sqrt(size / original));
  lengths('raft_contact_distance', Math.sqrt(size / original));
  lengths('support_material_xy_spacing', size / original);
  lengths('support_material_interface_spacing', size / original);
  lengths('support_tree_tip_diameter', size / original);
  if (size < original) lengths('support_material_spacing', size / original);
  if (!scale) return out;
  const speeds = SPEEDS.filter(key => own(key) > 0 && !percent(key));
  const material = own('filament_max_volumetric_speed');
  const limit = material > 0 ? material : Math.max(FLOW, ...speeds.map(key => own(key) * lineArea(original)));
  for (const key of speeds) out[key] = fix(size < original ? own(key) * Math.sqrt(size / original) : Math.min(own(key), Math.floor(limit / lineArea(size))), 1);
  return out;
}

/**
 * @param defaults Herstellerwerte (nozzle-defaults.json), nur für fehlende Werte
 * @param ctx {size: gewählte Düse, original: Düse des Originalprofils, values: Prozesswerte, scale: eigenes Tempo anpassen
 *   (aus bei Druckern mit eigenen Düsenvarianten, die das selbst tun)}
 * @returns alle Parameter, für die ein Wert gesetzt werden soll
 */
export function derivedSet(defaults, {size, original = ORIGINAL_NOZZLE, values, scale = true}) {
  const bowden = number(values?.retract_length) > 2;
  let sizes = averageSizes(defaults, bowden || (number(values?.perimeter_speed) >= FAST ? 'fast' : false));
  if (!Object.keys(sizes || {}).length) sizes = averageSizes(defaults, false);
  if (!(size > 0)) return {};
  const out = singleValues(values);
  for (const [key, value] of Object.entries(referenceAt(sizes, size))) if (missing(values, key)) out[key] = value;
  Object.assign(out, rules(size, original, values, scale));
  return out;
}

/** Nur die Felder, zu denen der Drucker gar keinen Wert hat. */
export function gapSet(defaults, ctx) {
  const all = derivedSet(defaults, ctx);
  return Object.fromEntries(Object.entries(all).filter(([key]) => missing(ctx.values, key)));
}
