// Orca-Variablen in Hersteller-Skripten, die es in der Prusa-Engine nicht gibt, aus den tatsächlichen Material-, Prozess- und
// Druckerdaten berechnen. Der Katalog enthält statt eines Wertes eine Markierung `@orca:NAME[AUSDRUCK]@`; sie wird erst beim
// Erzeugen des Auftrags ersetzt. Fehlt eine Angabe, entsteht eine Fehlermeldung, nie ein geratener Wert.

/**
 * Materialfamilien der Orca-Grundprofile (OrcaFilamentLibrary/filament/base/fdm_filament_*.json): Verglasungstemperatur in °C und
 * Zusatzlüfter in %. Gilt nur, wenn das Material keinen eigenen Wert trägt. Nicht genannte Familien erben bei Orca von
 * fdm_filament_common (Verglasungstemperatur 100, Zusatzlüfter 0).
 */
export const ORCA_FAMILIES = {
  ABS: {vitrification: 110}, ASA: {vitrification: 110}, BVOH: {vitrification: 45, fan: 70}, COPE: {vitrification: 45, fan: 70}, PA: {vitrification: 108}, PAHT: {vitrification: 45, fan: 0},
  PC: {vitrification: 120}, PCTG: {vitrification: 70}, PE: {vitrification: 45, fan: 70}, PETG: {vitrification: 70}, PET: {vitrification: 70}, PHA: {vitrification: 120, fan: 70},
  PLA: {vitrification: 45, fan: 70}, PP: {vitrification: 110, fan: 70}, 'PPA-CF': {vitrification: 210}, PPS: {vitrification: 125}, PVA: {vitrification: 45, fan: 70},
  SBS: {vitrification: 70, fan: 40}, TPU: {vitrification: 30, fan: 70}, HIPS: {fan: 0},
};
export const ORCA_COMMON = {vitrification: 100, fan: 0};

/** Höchste Düsentemperatur je Materialart (nozzle_temperature_range_high der Orca-Grundprofile fdm_filament_*). Unbekannte Art: kein Wert. */
export const ORCA_RANGE_HIGH = {PLA: 240, ABS: 280, ASA: 280, PA: 300, PC: 290, PET: 260, PETG: 260, PVA: 240, TPU: 250, HIPS: 270, PP: 250, 'PPA-CF': 320, PPA: 320, SBS: 250, PHA: 240, BVOH: 240, COPE: 240, PE: 240};

/** Höchste Düsentemperatur: eigener Wert des Materials, sonst Materialart; sonst undefined (wird gemeldet, nie geraten). */
/** Tabellen der Herstellerregeln (Familien, Standard, Höchsttemperaturen); ohne Angabe die Originaltabellen. */
export const ORCA_TABLES = {families: ORCA_FAMILIES, common: ORCA_COMMON, rangeHigh: ORCA_RANGE_HIGH};

export function orcaRangeHigh(material, tables = ORCA_TABLES) {
  // einstellbarer Herstellerwert (vars) hat Vorrang vor der Materialart
  const raw = material?.vars?.nozzle_temperature_range_high;
  if (raw !== '' && raw != null && Number.isFinite(Number(raw)) && !(material?.nozzle_temperature_range_high > 0)) return Number(raw);
  const own = Number(material?.nozzle_temperature_range_high);
  if (Number.isFinite(own) && material?.nozzle_temperature_range_high !== '' && material?.nozzle_temperature_range_high != null) return own;
  return tables.rangeHigh[String(material?.type || material?.settings?.filament_type || '').trim().toUpperCase().split(/[\s;,]/)[0]];
}

/** Orca-Werte eines Materials: eigener Wert (Feld des Materials), sonst die Familie nach Materialart, sonst Orca-Standard. */
export function orcaMaterialData(material, tables = ORCA_TABLES) {
  const family = tables.families[String(material?.type || material?.settings?.filament_type || '').trim().toUpperCase().split(/[\s;,]/)[0]] || {};
  const own = key => (Number.isFinite(Number(material?.[key])) && material?.[key] !== '' && material?.[key] != null ? Number(material[key]) : undefined);
  // Herstellerwert aus den einstellbaren Materialwerten (vars); ein eigener Wert im Feld der Materialbibliothek hat Vorrang
  const original = key => { const v = material?.vars?.[key]; return v !== '' && v != null && Number.isFinite(Number(v)) ? Number(v) : undefined; };
  return {
    vitrification: own('temperature_vitrification') ?? original('temperature_vitrification') ?? family.vitrification ?? tables.common.vitrification,
    fan: own('additional_cooling_fan_speed') ?? original('additional_cooling_fan_speed') ?? family.fan ?? tables.common.fan,
  };
}

/** Nutzfläche einer Linie wie in der Engine: Rechteck mit abgerundeten Enden. */
export const mm3PerMm = (width, height) => (width - height * (1 - Math.PI / 4)) * height;

/** Linienbreite „automatisch“ (0): PrusaSlicer nimmt 1,125 × Düse für Wände. */
export function wallWidth(values) {
  const nozzle = Number(Array.isArray(values.nozzle_diameter) ? values.nozzle_diameter[0] : String(values.nozzle_diameter ?? '').split(/[;,]/)[0]);
  const raw = values.external_perimeter_extrusion_width;
  const width = raw && typeof raw === 'object' ? (raw.is_percent ? nozzle * Number(raw.value) / 100 : Number(raw.value)) : String(raw ?? '0').endsWith('%') ? nozzle * parseFloat(raw) / 100 : Number(raw ?? 0);
  return width > 0 ? width : nozzle * 1.125;
}

/** Außenwand-Volumenstrom wie bei Orca: Wandgeschwindigkeit × Linienquerschnitt, begrenzt durch den größten Volumenstrom des Materials. */
export function outerWallVolumetricSpeed(values) {
  const first = v => (Array.isArray(v) ? v[0] : v);
  const speed = Number(first(values.external_perimeter_speed));
  const layer = Number(first(values.layer_height));
  if (!(speed > 0) || !(layer > 0)) return null;
  const flow = speed * mm3PerMm(wallWidth(values), layer);
  const limit = Number(first(values.filament_max_volumetric_speed));
  return +(limit > 0 ? Math.min(flow, limit) : flow).toFixed(3);
}

/** Ausdruck der Engine, der je Werkzeug einen Wert liefert: (ausdruck == 0 ? a : (ausdruck == 1 ? b : c)). */
export function perTool(expression, values) {
  if (values.length === 1) return String(values[0]);
  return values.slice(0, -1).reduceRight((rest, value, i) => `(${expression} == ${i} ? ${value} : ${rest})`, String(values.at(-1)));
}

const closing = (text, open) => {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '[') depth++;
    else if (text[i] === ']' && --depth === 0) return i;
  }
  return -1;
};

/**
 * Markierungen ersetzen. data: {materials: [{type, ...}] je Werkzeug, values: effektive Prozess-/Materialwerte}.
 * @returns {{text: string, problems: string[]}}
 */
export function resolveOrcaTokens(text, data) {
  const problems = [];
  const tables = data.rules?.orca || ORCA_TABLES;
  const tools = data.materials?.length ? data.materials.map(m => orcaMaterialData(m, tables)) : [];
  const need = what => { if (!tools.length) { problems.push(`${what}: Es ist kein Material zugeordnet.`); return false; } return true; };
  let out = '', rest = String(text || '');
  for (let at; (at = rest.indexOf('@orca:')) >= 0; ) {
    out += rest.slice(0, at);
    const nameEnd = rest.slice(at + 6).search(/[^a-z_]/);
    const name = rest.slice(at + 6, at + 6 + nameEnd);
    let cursor = at + 6 + nameEnd, expression = null;
    if (rest[cursor] === '[') {
      const end = closing(rest, cursor);
      expression = rest.slice(cursor + 1, end);
      cursor = end + 1;
    }
    if (rest[cursor] !== '@') { problems.push(`Ungültige Orca-Markierung „${name}“.`); rest = rest.slice(cursor); continue; }
    cursor += 1;
    let value = '';
    if (name === 'temperature_vitrification' && expression !== null && need('Verglasungstemperatur')) value = perTool(expression, tools.map(t => t.vitrification));
    else if (name === 'nozzle_temperature_range_high' && expression !== null && need('Höchsttemperatur')) {
      const highs = data.materials.map(m => orcaRangeHigh(m, tables));
      const missing = highs.findIndex(v => v === undefined);
      if (missing >= 0) problems.push(`Höchsttemperatur: Für das Material von Werkzeug ${missing + 1} ist keine Materialart mit bekannter Höchsttemperatur gesetzt. Feld „nozzle_temperature_range_high“ am Material ausfüllen.`);
      else value = perTool(expression, highs);
    } else if (name === 'additional_cooling_fan_speed' && expression !== null && need('Zusatzlüfter')) value = perTool(expression, tools.map(t => t.fan));
    else if (name === 'min_vitrification_temperature' && need('Verglasungstemperatur')) {
      value = tools.length === 1 ? String(tools[0].vitrification) : tools.map((t, i) => `(is_extruder_used[${i}] ? ${t.vitrification} : 9999)`).reduce((a, b) => `min(${a}, ${b})`);
    } else if (name === 'outer_wall_volumetric_speed') {
      const speed = outerWallVolumetricSpeed(data.values || {});
      if (speed === null) problems.push('Außenwand-Volumenstrom: Außenwandgeschwindigkeit und Schichthöhe fehlen im Prozess.');
      else value = String(speed);
    } else if (!problems.length || !problems.at(-1).includes(name)) problems.push(`Unbekannte Orca-Markierung „${name}“.`);
    out += value;
    rest = rest.slice(cursor);
  }
  return {text: out + rest, problems};
}

/** Alle Skriptfelder der Druckereinstellungen eines Auftrags. */
export const SCRIPT_KEYS = ['start_gcode', 'end_gcode', 'before_layer_gcode', 'layer_gcode', 'toolchange_gcode', 'pause_print_gcode', 'template_custom_gcode', 'color_change_gcode', 'between_objects_gcode'];

/** Markierungen in den Skripten der Druckereinstellungen (config.configuration.printer_settings) ersetzen. Liefert Fehlermeldungen. */
export function resolveScripts(config, data) {
  const settings = config?.configuration?.printer_settings;
  const problems = [];
  if (!settings) return problems;
  for (const key of SCRIPT_KEYS) {
    if (typeof settings[key] !== 'string' || !settings[key].includes('@orca:')) continue;
    const done = resolveOrcaTokens(settings[key], data);
    settings[key] = done.text;
    for (const problem of done.problems) if (!problems.includes(`${problem}`)) problems.push(problem);
  }
  return problems;
}
