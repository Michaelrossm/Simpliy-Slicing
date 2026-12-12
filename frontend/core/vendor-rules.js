// Herstellerregeln: die Sonderlogik für Hersteller wie Bambu und Orca als Daten statt als Code.
// Die Originalregeln (ORIGINAL_RULES) sind eingefroren und geschützt. Änderungen des Nutzers liegen getrennt als Differenz (`state.vendor_rules`)
// und gelten nur bei eingeschaltetem Expertenmodus. Es gibt eine kleine, geprüfte Regelsprache; es wird nichts ausgeführt, was hier nicht
// ausdrücklich vorgesehen ist (keine Skripte, keine Dateizugriffe, keine Programmaufrufe).
import {ORCA_FAMILIES, ORCA_COMMON, ORCA_RANGE_HIGH, SCRIPT_KEYS} from './orca-variables.js';

export const RULES_FORMAT = 'SimpliyVendorRules';
export const RULES_VERSION = 1;

const deepFreeze = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
};
const clone = value => JSON.parse(JSON.stringify(value));

/** Originalregeln. Quelle: Bambu Studio (GCode.cpp, ToolOrdering.cpp, PrintConfig.cpp) und Orca-Grundprofile; geschützt, nicht änderbar. */
export const ORIGINAL_RULES = deepFreeze({
  version: RULES_VERSION,
  // Standardwerte, wenn ein Material den Wert nicht trägt (PrintConfig.cpp)
  defaults: {temperature_vitrification: 100, chamber_temperatures: 0, additional_cooling_fan_speed: 0, optional_cooling_fan_speed: 0},
  // Bedeutung der Markierungen @mat:NAME[AUSDRUCK]@ in Skripten
  variables: {
    chamber_temperatures: {kind: 'perTool', key: 'chamber_temperatures', label: 'Kammertemperatur'},
    close_additional_fan_first_x_layers: {kind: 'perTool', key: 'close_additional_fan_first_x_layers', label: 'Zusatzlüfter (erste Schichten aus)'},
    first_x_layer_fan_speed: {kind: 'perTool', key: 'first_x_layer_fan_speed', label: 'Zusatzlüfter (Anlaufgeschwindigkeit)'},
    additional_fan_full_speed_layer: {kind: 'perTool', key: 'additional_fan_full_speed_layer', label: 'Zusatzlüfter (volle Drehzahl ab Schicht)'},
    optional_cooling_fan_speed: {kind: 'perTool', key: 'optional_cooling_fan_speed', label: 'Optionaler Lüfter'},
    // GCode.cpp: Maximum der Kammertemperaturen der verwendeten Filamente
    overall_chamber_temperature: {kind: 'maxUsed', keys: ['chamber_temperatures'], label: 'Kammertemperatur'},
    chamber_temperature: {kind: 'alias', of: 'overall_chamber_temperature'},
    // ToolOrdering.cpp cal_max_additional_fan: Maximum aus additional_cooling_fan_speed und optional_cooling_fan_speed der verwendeten Filamente
    max_additional_fan: {kind: 'maxUsed', keys: ['additional_cooling_fan_speed', 'optional_cooling_fan_speed'], label: 'Zusatzlüfter (Maximum)'},
    // GCode.cpp: Spülvolumenstrom des Filaments, bei 0 der größte Volumenstrom des Filaments
    flush_volumetric_speeds: {kind: 'perTool', key: 'filament_flush_volumetric_speed', zeroFallback: ['setting:filament_max_volumetric_speed', 'var:filament_max_volumetric_speed'], label: 'Spülgeschwindigkeit'},
    // GCode.cpp: Spültemperatur des Filaments, bei 0 die höchste Düsentemperatur des Filaments
    flush_temperatures: {kind: 'perTool', key: 'filament_flush_temp', zeroFallback: ['range_high'], label: 'Spültemperatur'},
    plate_is: {kind: 'plate', label: 'Druckplatte (gleich)'},
    plate_isnot: {kind: 'plate', negate: true, label: 'Druckplatte (ungleich)'},
  },
  // Orca-Grundprofile: Materialfamilien, Standard und höchste Düsentemperatur (für @orca:-Markierungen)
  orca: {families: ORCA_FAMILIES, common: ORCA_COMMON, rangeHigh: ORCA_RANGE_HIGH},
  // Druckplatten: Name -> Schlüssel der Betttemperatur am Material (Schicht 2 ff. und erste Schicht). Quelle: Bambu Studio (PrintConfig.cpp, get_bed_temp_key)
  plates: {
    'Cool Plate': {bed: 'cool_plate_temp', first: 'cool_plate_temp_initial_layer'},
    'Engineering Plate': {bed: 'eng_plate_temp', first: 'eng_plate_temp_initial_layer'},
    'High Temp Plate': {bed: 'hot_plate_temp', first: 'hot_plate_temp_initial_layer'},
    'Textured PEI Plate': {bed: 'textured_plate_temp', first: 'textured_plate_temp_initial_layer'},
    'Supertack Plate': {bed: 'supertack_plate_temp', first: 'supertack_plate_temp_initial_layer'},
  },
  // Eigene Variablenzuordnungen: Name im Skript -> Prusa-Ausdruck (Originalregeln: keine)
  substitutions: {},
  // Zusatzzeilen in Skriptfeldern: laufen in der Engine, nicht als eigenes Programm (Originalregeln: keine)
  additions: [],
});

const ID = /^[a-z][a-z0-9_]{0,60}$/;
const MARK = /^[a-z][a-z_]{0,60}$/;
const TYPE = /^[A-Z0-9][A-Z0-9-]{0,14}$/;
const EXPRESSION = /^[A-Za-z0-9_ .+\-*/()[\]<>=!&|?:,]{1,200}$/;
const CONDITION = /^[A-Za-z0-9_ .+\-*/()[\]<>=!&|?:,@"]{1,200}$/;
const LINE = /^[A-Za-z0-9 .,:;_+\-*/()=<>!&|?[\]{}@"%#'~$^]*$/;
const KINDS = ['perTool', 'maxUsed', 'minUsed', 'plate', 'alias'];
const FALLBACK = /^(?:(?:setting|var):[a-z][a-z0-9_]{0,60}|range_high)$/;
export const ADDITION_SCRIPTS = SCRIPT_KEYS.filter(k => k !== 'between_objects_gcode');
const LIMITS = {nozzle: 350, bed: 130, chamber: 100};

const balanced = text => {
  let depth = 0;
  for (const ch of text) {
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') { depth--; if (depth < 0) return false; }
  }
  return depth === 0;
};
const isNumber = v => typeof v === 'number' && Number.isFinite(v) && v >= -100000 && v <= 100000;

/** Zeilenprüfung für Zusatzzeilen. Gibt Fehlertexte zurück. */
function checkGcodeLine(line, where) {
  const errors = [];
  if (!LINE.test(line)) errors.push(`${where}: unzulässige Zeichen`);
  if (!balanced(line)) errors.push(`${where}: Klammern sind nicht ausgeglichen`);
  if (/post_process|M997|M999|M502|M500|M501|M0 |M112/i.test(line)) errors.push(`${where}: Befehl nicht erlaubt (Nachbearbeitungsskripte, Firmware-Reset, Nothalt und Speichern von Einstellungen sind gesperrt)`);
  const code = line.split(';')[0];
  const number = name => { const m = code.match(new RegExp(`\\b${name}\\s*S(-?\\d+(?:\\.\\d+)?)`)); return m ? Number(m[1]) : null; };
  const check = (cmd, limit, what) => { const v = code.startsWith(cmd + ' ') ? number(cmd) : null; if (v !== null && (v < 0 || v > limit)) errors.push(`${where}: ${what} ${v} liegt außerhalb 0–${limit}`); };
  check('M104', LIMITS.nozzle, 'Düsentemperatur'); check('M109', LIMITS.nozzle, 'Düsentemperatur');
  check('M140', LIMITS.bed, 'Betttemperatur'); check('M190', LIMITS.bed, 'Betttemperatur');
  check('M141', LIMITS.chamber, 'Kammertemperatur'); check('M191', LIMITS.chamber, 'Kammertemperatur');
  return errors;
}

/**
 * Regeln prüfen. `rules` ist ein vollständiger Regelsatz (Original + Änderungen).
 * @returns {string[]} Fehlermeldungen; leer = gültig
 */
export function validateRules(rules) {
  const errors = [];
  if (!rules || typeof rules !== 'object') return ['Die Regeln müssen ein Objekt sein.'];
  const allowed = new Set(['version', 'defaults', 'variables', 'orca', 'plates', 'substitutions', 'additions']);
  for (const key of Object.keys(rules)) if (!allowed.has(key)) errors.push(`Unbekannter Abschnitt „${key}“.`);
  if (rules.version !== RULES_VERSION) errors.push(`Regelversion ${RULES_VERSION} erwartet.`);

  for (const [key, value] of Object.entries(rules.defaults || {})) {
    if (!ID.test(key)) errors.push(`Standardwert „${key}“: ungültiger Name.`);
    if (!isNumber(value)) errors.push(`Standardwert „${key}“: Zahl zwischen −100000 und 100000 erwartet.`);
  }

  const variables = rules.variables || {};
  if (Object.keys(variables).length > 80) errors.push('Höchstens 80 Variablenregeln.');
  for (const [name, rule] of Object.entries(variables)) {
    const at = `Variable „${name}“`;
    if (!MARK.test(name)) { errors.push(`${at}: Name nur aus Kleinbuchstaben und Unterstrich.`); continue; }
    if (!rule || !KINDS.includes(rule.kind)) { errors.push(`${at}: Regelart muss eine von ${KINDS.join(', ')} sein.`); continue; }
    if (rule.label !== undefined && (typeof rule.label !== 'string' || rule.label.length > 80)) errors.push(`${at}: Beschriftung bis 80 Zeichen.`);
    if (rule.kind === 'perTool') {
      if (!ID.test(rule.key || '')) errors.push(`${at}: „key“ fehlt oder ist ungültig.`);
      if (rule.zeroFallback !== undefined && (!Array.isArray(rule.zeroFallback) || rule.zeroFallback.length > 4 || rule.zeroFallback.some(f => !FALLBACK.test(f)))) errors.push(`${at}: „zeroFallback“ erlaubt höchstens 4 Einträge der Form setting:NAME, var:NAME oder range_high.`);
    } else if (rule.kind === 'maxUsed' || rule.kind === 'minUsed') {
      if (!Array.isArray(rule.keys) || !rule.keys.length || rule.keys.length > 6 || rule.keys.some(k => !ID.test(k))) errors.push(`${at}: „keys“ braucht 1 bis 6 gültige Namen.`);
    } else if (rule.kind === 'alias') {
      if (!variables[rule.of]) errors.push(`${at}: Verweis auf unbekannte Variable „${rule.of}“.`);
      else { // Zyklen
        const seen = new Set([name]);
        for (let next = rule.of; variables[next]?.kind === 'alias'; next = variables[next].of) { if (seen.has(next)) { errors.push(`${at}: Verweiszyklus.`); break; } seen.add(next); }
      }
    } else if (rule.kind === 'plate' && rule.negate !== undefined && typeof rule.negate !== 'boolean') errors.push(`${at}: „negate“ muss wahr oder falsch sein.`);
  }

  const orca = rules.orca || {};
  for (const [type, family] of Object.entries(orca.families || {})) {
    if (!TYPE.test(type)) errors.push(`Materialfamilie „${type}“: ungültiger Name (Großbuchstaben, Ziffern, Bindestrich).`);
    for (const [key, value] of Object.entries(family || {})) {
      if (!['vitrification', 'fan'].includes(key)) errors.push(`Materialfamilie „${type}“: unbekannter Wert „${key}“.`);
      else if (!isNumber(value) || value < 0 || value > 400) errors.push(`Materialfamilie „${type}“: „${key}“ muss zwischen 0 und 400 liegen.`);
    }
  }
  for (const key of ['vitrification', 'fan']) if (orca.common && !(isNumber(orca.common[key]) && orca.common[key] >= 0 && orca.common[key] <= 400)) errors.push(`Orca-Standard „${key}“: Zahl zwischen 0 und 400 erwartet.`);
  for (const [type, value] of Object.entries(orca.rangeHigh || {})) {
    if (!TYPE.test(type)) errors.push(`Höchsttemperatur „${type}“: ungültiger Name.`);
    if (!isNumber(value) || value < 100 || value > LIMITS.nozzle) errors.push(`Höchsttemperatur „${type}“: zwischen 100 und ${LIMITS.nozzle} °C erwartet.`);
  }

  for (const [name, plate] of Object.entries(rules.plates || {})) {
    if (!/^[^\u0000-\u001f@\[\]{}]{1,40}$/.test(name)) errors.push(`Druckplatte „${name}“: Name bis 40 Zeichen ohne Steuerzeichen und @ [ ] { }.`);
    if (!plate || !ID.test(plate.bed || '') || !ID.test(plate.first || '')) errors.push(`Druckplatte „${name}“: „bed“ und „first“ müssen gültige Materialwert-Namen sein.`);
  }

  const substitutions = rules.substitutions || {};
  if (Object.keys(substitutions).length > 80) errors.push('Höchstens 80 Variablenzuordnungen.');
  for (const [name, expression] of Object.entries(substitutions)) {
    if (!ID.test(name)) errors.push(`Zuordnung „${name}“: ungültiger Name.`);
    if (typeof expression !== 'string' || !EXPRESSION.test(expression)) errors.push(`Zuordnung „${name}“: Ausdruck bis 200 Zeichen aus Buchstaben, Ziffern und + - * / ( ) [ ] < > = ! & | ? : , erwartet.`);
    else if (!balanced(expression)) errors.push(`Zuordnung „${name}“: Klammern sind nicht ausgeglichen.`);
  }

  const additions = rules.additions || [];
  if (!Array.isArray(additions)) errors.push('„additions“ muss eine Liste sein.');
  else {
    if (additions.length > 20) errors.push('Höchstens 20 Zusatzzeilen-Regeln.');
    const ids = new Set();
    for (const [i, a] of additions.entries()) {
      const at = `Zusatzzeilen ${i + 1}`;
      if (!a || typeof a !== 'object') { errors.push(`${at}: Objekt erwartet.`); continue; }
      if (!ID.test(a.id || '')) errors.push(`${at}: „id“ fehlt oder ist ungültig.`); else if (ids.has(a.id)) errors.push(`${at}: „id“ doppelt.`); else ids.add(a.id);
      if (!ADDITION_SCRIPTS.includes(a.script)) errors.push(`${at}: „script“ muss eines von ${ADDITION_SCRIPTS.join(', ')} sein.`);
      if (!['start', 'end'].includes(a.where)) errors.push(`${at}: „where“ muss start oder end sein.`);
      if (a.condition !== undefined && a.condition !== '' && (typeof a.condition !== 'string' || !CONDITION.test(a.condition) || !balanced(a.condition))) errors.push(`${at}: ungültige Bedingung.`);
      if (typeof a.text !== 'string' || !a.text.trim()) errors.push(`${at}: „text“ fehlt.`);
      else {
        const lines = a.text.split(/\r?\n/);
        if (a.text.length > 4000 || lines.length > 200) errors.push(`${at}: Text höchstens 4000 Zeichen und 200 Zeilen.`);
        lines.forEach((line, n) => errors.push(...checkGcodeLine(line, `${at}, Zeile ${n + 1}`)));
      }
    }
  }
  return errors;
}

/** Ursprungsregeln + Änderungen (Differenz) zu einem vollständigen Regelsatz. Das Original bleibt unverändert. */
export function mergeRules(override, original = ORIGINAL_RULES) {
  const out = clone(original);
  if (!override || typeof override !== 'object') return out;
  Object.assign(out.defaults, override.defaults || {});
  Object.assign(out.variables, override.variables || {});
  if (override.orca) {
    Object.assign(out.orca.families, override.orca.families || {});
    Object.assign(out.orca.common, override.orca.common || {});
    Object.assign(out.orca.rangeHigh, override.orca.rangeHigh || {});
  }
  Object.assign(out.plates, override.plates || {});
  Object.assign(out.substitutions, override.substitutions || {});
  if (Array.isArray(override.additions)) out.additions = clone(override.additions);
  return out;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const delta = (now, base) => Object.fromEntries(Object.entries(now || {}).filter(([k, v]) => !same(v, (base || {})[k])));

/** Differenz zwischen einem vollständigen Regelsatz und dem Original: nur das, was sich unterscheidet (das wird gespeichert). */
export function diffRules(effective, original = ORIGINAL_RULES) {
  const out = {};
  const defaults = delta(effective.defaults, original.defaults); if (Object.keys(defaults).length) out.defaults = defaults;
  const variables = delta(effective.variables, original.variables); if (Object.keys(variables).length) out.variables = variables;
  const orca = {};
  for (const part of ['families', 'common', 'rangeHigh']) { const d = delta(effective.orca?.[part], original.orca[part]); if (Object.keys(d).length) orca[part] = d; }
  if (Object.keys(orca).length) out.orca = orca;
  const plates = delta(effective.plates, original.plates); if (Object.keys(plates).length) out.plates = plates;
  const substitutions = delta(effective.substitutions, original.substitutions); if (Object.keys(substitutions).length) out.substitutions = substitutions;
  if (!same(effective.additions || [], original.additions)) out.additions = clone(effective.additions || []);
  return out;
}

/** Lesbare Liste der Änderungen gegenüber dem Original. */
export function describeChanges(override) {
  const lines = [];
  const entries = (title, obj) => Object.entries(obj || {}).forEach(([k, v]) => lines.push(`${title} „${k}“: ${JSON.stringify(v)}`));
  entries('Standardwert', override?.defaults); entries('Variable', override?.variables);
  entries('Orca-Familie', override?.orca?.families); entries('Orca-Standard', override?.orca?.common); entries('Orca-Höchsttemperatur', override?.orca?.rangeHigh);
  entries('Druckplatte', override?.plates);
  entries('Zuordnung', override?.substitutions);
  (override?.additions || []).forEach(a => lines.push(`Zusatzzeilen „${a.id}“ (${a.script}, ${a.where})`));
  return lines;
}

/** Aktive Regeln: Originalregeln; mit eingeschaltetem Expertenmodus zusätzlich die gespeicherten Änderungen (nur wenn sie gültig sind). */
export function activeRules(state) {
  if (!state?.ui?.expert_rules || !state.vendor_rules || !Object.keys(state.vendor_rules).length) return ORIGINAL_RULES;
  const merged = mergeRules(state.vendor_rules);
  return validateRules(merged).length ? ORIGINAL_RULES : merged; // ungültige Änderungen werden nie angewendet
}

/** Exportdatei. */
export const exportRules = override => ({format: RULES_FORMAT, version: RULES_VERSION, changes: override || {}});

/** Importdatei prüfen. @returns {{changes?: object, errors: string[]}} */
export function importRules(data) {
  if (!data || data.format !== RULES_FORMAT) return {errors: [`Keine ${RULES_FORMAT}-Datei.`]};
  if (data.version !== RULES_VERSION) return {errors: [`Regelversion ${data.version} wird nicht unterstützt (erwartet ${RULES_VERSION}).`]};
  const errors = validateRules(mergeRules(data.changes));
  return errors.length ? {errors} : {changes: data.changes, errors};
}

const IDENT_BEFORE = '(?<![A-Za-z0-9_.@:])';
const IDENT_AFTER = '(?![A-Za-z0-9_])';

/**
 * Variablenzuordnungen und Zusatzzeilen auf die Skripte der Druckereinstellungen anwenden (vor dem Auflösen der Markierungen).
 * Zuordnungen wirken nur innerhalb von { }-Ausdrücken, `[name]` außerhalb wird zu `{ausdruck}`. Die Engine prüft das Ergebnis wie jedes Skript.
 * @returns {string[]} Meldungen
 */
export function applyVendorRules(config, rules) {
  const settings = config?.configuration?.printer_settings;
  const problems = [];
  if (!settings) return problems;
  // Zuerst Zusatzzeilen einfügen, danach Zuordnungen auf alles anwenden (auch auf die Zusatzzeilen)
  for (const add of rules.additions || []) {
    if (add.enabled === false) continue;
    if (!ADDITION_SCRIPTS.includes(add.script)) { problems.push(`Zusatzzeilen „${add.id}“: unbekanntes Skriptfeld.`); continue; }
    const body = add.condition ? `{if ${add.condition}}\n${add.text}\n{endif}` : add.text;
    const current = typeof settings[add.script] === 'string' ? settings[add.script] : '';
    settings[add.script] = add.where === 'start' ? `${body}\n${current}` : `${current}${current && !current.endsWith('\n') ? '\n' : ''}${body}\n`;
  }
  const substitutions = Object.entries(rules.substitutions || {});
  if (substitutions.length) {
    for (const key of SCRIPT_KEYS) {
      if (typeof settings[key] !== 'string') continue;
      let text = settings[key];
      for (const [name, expression] of substitutions) {
        text = text.replace(/\{[^{}]*\}/g, block => block.replace(new RegExp(`${IDENT_BEFORE}${name}${IDENT_AFTER}`, 'g'), `(${expression})`));
        text = text.replace(new RegExp(`\\[${name}\\]`, 'g'), `{${expression}}`);
      }
      settings[key] = text;
    }
  }
  return problems;
}
