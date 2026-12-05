// Kalibrierung: Werte und Start-/Endcode aus dem Drucker (bzw. dem Prozess) holen. Alles ist optional: Die Funktionen liefern nur
// Vorschläge, die der Nutzer übernimmt oder nicht; die Eingabe von Hand bleibt immer möglich. Reine Logik ohne Oberfläche.

const first = value => (Array.isArray(value) ? value[0] : String(value ?? '').split(/[;,]/)[0]);
const number = value => {
  const raw = first(value);
  if (raw && typeof raw === 'object') return raw.is_percent ? null : Number(raw.value);
  const n = Number(String(raw ?? '').trim());
  return String(raw ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
};

/** Außenmaße des Betts aus der Punktliste („XxY, …“ oder Paare). */
export function bedBox(shape) {
  const points = (Array.isArray(shape) ? shape : String(shape || '').split(',').map(p => p.trim().split('x')))
    .map(p => [Number(p[0]), Number(p[1])]).filter(p => p.every(Number.isFinite));
  if (points.length < 3) return null;
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return {minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys)};
}

/**
 * Vorschläge für die Felder des Kalibrierdialogs aus den Werten des Prozesses (enthalten Drucker- und Materialwerte).
 * @returns {{shared: object, pads: object, box: object, taken: string[]}} nur Felder, für die ein brauchbarer Wert da ist
 */
export function printerCalibration(values = {}) {
  const shared = {}, hot = {}, taken = [];
  const put = (target, key, value, label) => { if (value !== null && Number.isFinite(value) && value > 0) { target[key] = value; taken.push(label); } };
  const box = bedBox(values.bed_shape);
  if (box) { put(shared, 'bedW', box.maxX - box.minX, 'Bettbreite'); put(shared, 'bedD', box.maxY - box.minY, 'Betttiefe'); }
  put(shared, 'nozzleDia', number(values.nozzle_diameter), 'Düse');
  put(shared, 'layerH', number(values.layer_height), 'Schichthöhe');
  put(shared, 'printSpeed', number(values.perimeter_speed), 'Druckgeschwindigkeit');
  put(shared, 'firstLayerSpeed', number(values.first_layer_speed), 'Geschwindigkeit der ersten Schicht');
  put(shared, 'travelSpeed', number(values.travel_speed), 'Leerfahrt');
  put(shared, 'fanPct', number(values.max_fan_speed), 'Lüfter');
  put(hot, 'H', number(values.temperature), 'Hotend-Temperatur');
  put(hot, 'B', number(values.bed_temperature), 'Bett-Temperatur');
  return {shared, pads: {...hot}, box: {...hot}, taken};
}

// Prusa-Platzhalter, die sich auf die Platzhalter des Kalibrierdialogs abbilden lassen (Werkzeug 0).
const TOOL0 = '(?:\\[(?:0|initial_extruder|initial_tool|current_extruder)\\])?';
const MAP = [
  [`(?:first_layer_temperature|temperature|nozzle_temperature_initial_layer)${TOOL0}`, '[extruder0_temperature]'],
  [`(?:first_layer_bed_temperature|bed_temperature)${TOOL0}`, '[bed0_temperature]'],
  ['(?:print_bed_min|first_layer_print_min)\\[0\\]', '[build_min_x]'], ['(?:print_bed_min|first_layer_print_min)\\[1\\]', '[build_min_y]'],
  ['(?:print_bed_max|first_layer_print_max)\\[0\\]', '[build_max_x]'], ['(?:print_bed_max|first_layer_print_max)\\[1\\]', '[build_max_y]'],
];
export const KNOWN = new Set(['extruder0_temperature', 'bed0_temperature', 'build_min_x', 'build_min_y', 'build_max_x', 'build_max_y', 'hotendTemp', 'bedTemp', 'minX', 'minY', 'maxX', 'maxY']);

/**
 * Start- oder Endcode des Druckers für die Kalibrierung vorbereiten: einfache Temperatur- und Bettplatzhalter werden auf die des
 * Kalibrierdialogs abgebildet. Was sich nicht berechnen lässt (Bedingungen, Ausdrücke, andere Werte), bleibt stehen und wird gemeldet.
 * @returns {{code: string, unresolved: string[]}}
 */
export function convertPrinterCode(text) {
  let code = String(text ?? '');
  for (const [pattern, replacement] of MAP) code = code.replace(new RegExp(`\\{\\s*${pattern}\\s*\\}|\\[${pattern}\\]`, 'g'), replacement);
  const unresolved = new Set();
  for (const m of code.matchAll(/\{[^{}]*\}/g)) unresolved.add(m[0]);
  for (const m of code.matchAll(/\[([A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?)\]/g)) if (!KNOWN.has(m[1])) unresolved.add(m[0]);
  return {code, unresolved: [...unresolved]};
}
