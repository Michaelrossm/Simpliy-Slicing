// Material- und Druckervariablen in Herstellerskripten, die es in der Prusa-Engine nicht gibt, aus den einstellbaren Werten berechnen.
// Das Skript enthält die Markierung `@mat:NAME[AUSDRUCK]@` (oder `@mat:NAME@`); sie wird erst beim Erzeugen des Auftrags ersetzt.
// Was eine Markierung bedeutet, steht in den Herstellerregeln (vendor-rules.js, Abschnitt `variables`): eine kleine, geprüfte Regelsprache
// ohne freie Programmausführung. Die Originalregeln folgen dem Quelltext der Herstellersoftware (Bambu Studio: GCode.cpp, ToolOrdering.cpp,
// PrintConfig.cpp); die Werte stehen am Material (`vars`, in der Materialbibliothek einstellbar). Fehlt eine Angabe, entsteht eine
// verständliche Fehlermeldung und der Export wird verhindert, nie ein geratener Wert.
import {perTool, orcaRangeHigh, SCRIPT_KEYS} from './orca-variables.js';
import {ORIGINAL_RULES} from './vendor-rules.js';

/** Einstellbare Materialwerte (Schlüssel, Beschriftung, Einheit) – in der Materialbibliothek editierbar. */
export const MATERIAL_VARS = [
  ['chamber_temperatures', 'Kammertemperatur', '°C'], ['temperature_vitrification', 'Verglasungstemperatur', '°C'],
  ['additional_cooling_fan_speed', 'Zusatzlüfter', '%'], ['optional_cooling_fan_speed', 'Optionaler Lüfter', '%'],
  ['close_additional_fan_first_x_layers', 'Zusatzlüfter aus für die ersten', 'Schichten'], ['first_x_layer_fan_speed', 'Zusatzlüfter-Anlauf', '%'],
  ['additional_fan_full_speed_layer', 'Zusatzlüfter voll ab Schicht', ''], ['nozzle_temperature_range_high', 'Höchste Düsentemperatur', '°C'],
  ['filament_flush_temp', 'Spültemperatur (0 = höchste Düsentemperatur)', '°C'], ['filament_flush_volumetric_speed', 'Spülgeschwindigkeit (0 = max. Volumenstrom)', 'mm³/s'],
  // Betttemperatur je Druckplatte (Schicht 2 ff. und erste Schicht), siehe Regelabschnitt „plates“
  ['cool_plate_temp', 'Bett Cool Plate', '°C'], ['cool_plate_temp_initial_layer', 'Bett Cool Plate, 1. Schicht', '°C'],
  ['eng_plate_temp', 'Bett Engineering Plate', '°C'], ['eng_plate_temp_initial_layer', 'Bett Engineering Plate, 1. Schicht', '°C'],
  ['hot_plate_temp', 'Bett High Temp Plate', '°C'], ['hot_plate_temp_initial_layer', 'Bett High Temp Plate, 1. Schicht', '°C'],
  ['textured_plate_temp', 'Bett Textured PEI Plate', '°C'], ['textured_plate_temp_initial_layer', 'Bett Textured PEI Plate, 1. Schicht', '°C'],
  ['supertack_plate_temp', 'Bett Supertack Plate', '°C'], ['supertack_plate_temp_initial_layer', 'Bett Supertack Plate, 1. Schicht', '°C'],
];

/** Wert eines Materials: eigener Wert (vars, einstellbar), sonst Standard der Regeln, sonst undefined. */
export function materialValue(material, key, rules = ORIGINAL_RULES) {
  const own = material?.vars?.[key];
  if (own !== '' && own != null && Number.isFinite(Number(own))) return Number(own);
  // früher einzeln gespeicherte Felder der Materialbibliothek
  const legacy = material?.[key];
  if (legacy !== '' && legacy != null && Number.isFinite(Number(legacy))) return Number(legacy);
  return rules.defaults?.[key];
}

const label = (material, i) => material?.name || `Werkzeug ${i + 1}`;

/** Werte aller Werkzeuge für einen Schlüssel. Fehlende Angaben werden als Problem gemeldet. @returns {number[]|null} */
function perToolValues(data, rules, key, problems, what) {
  const materials = data.materials || [];
  if (!materials.length) { problems.push(`${what}: Es ist kein Material zugeordnet.`); return null; }
  const out = [];
  for (const [i, material] of materials.entries()) {
    const value = materialValue(material, key, rules);
    if (value === undefined) {
      problems.push(`${what}: Für „${label(material, i)}“ fehlt der Materialwert „${key}“. Ein Material mit diesem Wert wählen oder das Feld am Material (Herstellerwerte) ausfüllen.`);
      return null;
    }
    out.push(value);
  }
  return out;
}

const closing = (text, open) => {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '[') depth++;
    else if (text[i] === ']' && --depth === 0) return i;
  }
  return -1;
};

/** Größter Wert über die verwendeten Werkzeuge: (is_extruder_used[i] ? wert : 0). */
const maxUsed = values => (values.length === 1 ? String(values[0]) : values.map((v, i) => `(is_extruder_used[${i}] ? ${v} : 0)`).reduce((a, b) => `max(${a}, ${b})`));
/** Kleinster Wert über die verwendeten Werkzeuge. */
const minUsed = values => (values.length === 1 ? String(values[0]) : values.map((v, i) => `(is_extruder_used[${i}] ? ${v} : 9999)`).reduce((a, b) => `min(${a}, ${b})`));

/** Rückfallwert, wenn der Wert 0 ist: Quelle `setting:KEY` (Materialeinstellung), `var:KEY` (Herstellerwert) oder `range_high` (höchste Düsentemperatur). */
function fallbackOf(source, material, rules) {
  const [kind, key] = String(source).split(':');
  if (kind === 'setting') { const v = Number(material?.settings?.[key]); return v > 0 ? v : undefined; }
  if (kind === 'var') return materialValue(material, key, rules);
  if (kind === 'range_high') return materialValue(material, 'nozzle_temperature_range_high', rules) ?? orcaRangeHigh(material, rules.orca);
  return undefined;
}

/** Eine Regel für eine Markierung auswerten. @returns {string|null} Ersatztext oder null (dann stehen Meldungen in problems) */
function evaluate(name, rule, expression, data, rules, problems) {
  const what = rule.label || name;
  switch (rule.kind) {
    case 'alias': return evaluate(name, rules.variables[rule.of], expression, data, rules, problems);
    case 'perTool': {
      if (expression === null) { problems.push(`${what}: Die Markierung braucht ein Werkzeug in eckigen Klammern.`); return null; }
      const values = perToolValues(data, rules, rule.key, problems, what);
      if (!values) return null;
      const fixed = values.map((v, i) => {
        if (v !== 0 || !rule.zeroFallback) return v;
        for (const source of rule.zeroFallback) { const f = fallbackOf(source, data.materials[i], rules); if (f > 0) return f; }
        return 0;
      });
      const bad = rule.zeroFallback ? fixed.findIndex(v => !(v > 0)) : -1;
      if (bad >= 0) { problems.push(`${what}: Für „${label(data.materials[bad], bad)}“ ist kein Rückfallwert bekannt (Wert 0 und keine Ersatzquelle).`); return null; }
      return perTool(expression, fixed);
    }
    case 'maxUsed': case 'minUsed': {
      const lists = rule.keys.map(key => perToolValues(data, rules, key, problems, what));
      if (lists.some(l => !l)) return null;
      const combine = rule.kind === 'maxUsed' ? Math.max : Math.min;
      const merged = lists[0].map((_, i) => combine(...lists.map(l => l[i])));
      return (rule.kind === 'maxUsed' ? maxUsed : minUsed)(merged);
    }
    case 'plate': {
      if (expression === null) { problems.push(`${what}: Die Markierung braucht einen Plattennamen in eckigen Klammern.`); return null; }
      if (!data.plate) { problems.push('Druckplatte: Im Druckerprofil ist keine Druckplatte gewählt. Das Skript verhält sich je nach Platte anders (z. B. Z-Ausgleich für die Textur-Platte).'); return null; }
      return (data.plate === expression) === !rule.negate ? '1==1' : '0==1';
    }
    default: problems.push(`${what}: Unbekannte Regelart „${rule.kind}“.`); return null;
  }
}

/**
 * Markierungen ersetzen. data: {materials: [Material je Werkzeug], plate: gewählte Druckplatte, values: effektive Werte, rules: Herstellerregeln}.
 * @returns {{text: string, problems: string[]}}
 */
export function resolveMaterialTokens(text, data) {
  const rules = data.rules || ORIGINAL_RULES;
  const problems = [];
  let out = '', rest = String(text || '');
  for (let at; (at = rest.indexOf('@mat:')) >= 0; ) {
    out += rest.slice(0, at);
    const nameEnd = rest.slice(at + 5).search(/[^a-z_]/);
    const name = rest.slice(at + 5, at + 5 + nameEnd);
    let cursor = at + 5 + nameEnd, expression = null;
    if (rest[cursor] === '[') {
      const end = closing(rest, cursor);
      expression = rest.slice(cursor + 1, end);
      cursor = end + 1;
    }
    if (rest[cursor] !== '@') { problems.push(`Ungültige Markierung „${name}“.`); rest = rest.slice(cursor); continue; }
    cursor += 1;
    const rule = rules.variables?.[name];
    let value = '';
    if (!rule) { if (!problems.some(p => p.includes(`„${name}“`))) problems.push(`Unbekannte Markierung „${name}“.`); } else value = evaluate(name, rule, expression, data, rules, problems) ?? '';
    out += value;
    rest = rest.slice(cursor);
  }
  return {text: out + rest, problems};
}

/** Markierungen in den Skripten der Druckereinstellungen (config.configuration.printer_settings) ersetzen. Liefert Fehlermeldungen. */
export function resolveMaterialScripts(config, data) {
  const settings = config?.configuration?.printer_settings;
  const problems = [];
  if (!settings) return problems;
  for (const key of SCRIPT_KEYS) {
    if (typeof settings[key] !== 'string' || !settings[key].includes('@mat:')) continue;
    const done = resolveMaterialTokens(settings[key], data);
    settings[key] = done.text;
    for (const problem of done.problems) if (!problems.includes(problem)) problems.push(problem);
  }
  return problems;
}

/**
 * Betttemperatur der gewählten Druckplatte aus den Materialwerten (Regelabschnitt „plates“). Bei mehreren Werkzeugen gilt die höchste
 * (Bambu: bed_temperature_formula = höchste Temperatur). Materialien ohne Wert für diese Platte zählen nicht.
 * @returns {{bed: number, first: number}|null} null, wenn keine Platte gewählt, die Platte unbekannt oder kein Material einen Wert trägt
 */
export function plateBedTemperature(rules, plate, materials) {
  const rule = plate && rules?.plates?.[plate];
  if (!rule) return null;
  const pairs = (materials || []).map(m => [materialValue(m, rule.bed, rules), materialValue(m, rule.first, rules)]).filter(([bed]) => bed !== undefined);
  if (!pairs.length) return null;
  return {bed: Math.max(...pairs.map(p => p[0])), first: Math.max(...pairs.map(p => p[1] ?? p[0]))};
}

/**
 * Werte des Prozesses mit der Betttemperatur der Druckplatte. Eine manuell eingestellte Betttemperatur bleibt unberührt.
 * @returns {object} neue Werte (das Original bleibt unverändert)
 */
export function withPlateBedTemperature(values, origins, {rules, plate, materials}) {
  const found = plateBedTemperature(rules, plate, materials);
  if (!found) return values;
  const out = {...values};
  if (origins?.bed_temperature !== 'Manuell') out.bed_temperature = found.bed;
  if (origins?.first_layer_bed_temperature !== 'Manuell') out.first_layer_bed_temperature = found.first;
  return out;
}
