// Erzeugt frontend/printer-catalog.json (Drucker) und frontend/cr3d-materials.json (CR-3D-Materialien).
// Quellen: Prusa 3.0 (Engine-Abfrage, tools/catalog-sources/prusa-3.0-printers.json); optional Prusa 2.9.4 (PrusaResearch.ini)
// und CR-3D (SliCR-3D_Profiles, PrusaSlicer-Ordner) aus dem Ordner CATALOG_SOURCES. Es werden nur Werte übernommen.
// Aufruf: node tools/build-printer-catalog.mjs
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
// Rohdateien (Prusa 2.9, CR-3D) liegen nicht im Projekt: Ordner über CATALOG_SOURCES angeben. Fehlen sie, bleiben die
// schon erzeugten Werte in frontend/*.json erhalten, es wird nichts verworfen.
const sourceDir = process.env.CATALOG_SOURCES ? new URL(`file:///${process.env.CATALOG_SOURCES.replace(/\\/g, '/').replace(/\/?$/, '/')}`) : new URL('tools/catalog-sources/', root);
const has = name => fs.existsSync(new URL(name, sourceDir));
const read = name => fs.readFileSync(new URL(name, sourceDir), 'utf8');
const existing = name => { try { return JSON.parse(fs.readFileSync(new URL(`frontend/${name}`, root), 'utf8')); } catch { return []; } };

/** INI im PrusaSlicer-Format: Abschnitt-Typ:Name -> Werte, Kommentare und Leerzeilen entfallen. */
export function parseIni(text) {
  const sections = new Map();
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const head = line.match(/^\[(.+)\]$/);
    if (head) {
      current = {};
      sections.set(head[1], current);
      continue;
    }
    const eq = line.indexOf('=');
    if (current && eq > 0) current[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return sections;
}

/** Werte eines Abschnitts mit allen geerbten Werten (Eltern zuerst). */
export function resolve(sections, name, seen = new Set()) {
  const own = sections.get(name);
  if (!own || seen.has(name)) return {};
  seen.add(name);
  const parents = (own.inherits || '').split(';').map(s => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
  const kind = name.split(':')[0];
  const merged = {};
  for (const parent of parents) Object.assign(merged, resolve(sections, parent.startsWith(`${kind}:`) ? parent : `${kind}:${parent}`, seen));
  return Object.assign(merged, own);
}

/** "0x0,250x0,250x210,0x210" -> Grenzen. */
export function bedBounds(shape) {
  const points = String(shape || '').split(',').map(p => p.trim().split('x').map(Number)).filter(p => p.length === 2 && p.every(Number.isFinite));
  if (points.length < 3) return null;
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return {minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys)};
}

const clean = text => String(text).replace(/&&/g, '&').trim();
const slug = text => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const nozzles = value => String(value || '').split(',').map(Number).filter(n => n > 0);

function entry({id, maker, model, source, values, tools, fw, host}) {
  const bounds = bedBounds(values.bed_shape);
  if (!bounds) return null;
  const x = +(bounds.maxX - bounds.minX).toFixed(1), y = +(bounds.maxY - bounds.minY).toFixed(1), z = Number(values.max_print_height);
  if (!(x > 0 && y > 0 && z > 0)) return null;
  const out = {id, maker, model, source, x, y, z, nozzle: nozzles(values.nozzle_diameter)[0] || 0.4, tools, fw, host};
  if (bounds.minX !== 0 || bounds.minY !== 0) out.shape = values.bed_shape;
  return out;
}

/** Prusa 2.9: je Modell das Profil der ersten Düsenvariante ohne MMU. */
function prusaCatalog() {
  if (!has('PrusaResearch-2.9.4.ini')) return existing('printer-catalog.json').filter(p => p.maker === 'Prusa Research');
  const sections = parseIni(read('PrusaResearch-2.9.4.ini'));
  const printers = [];
  for (const [name, model] of sections) {
    if (!name.startsWith('printer_model:') || (model.technology && model.technology !== 'FFF')) continue;
    const id = name.slice('printer_model:'.length);
    const variants = String(model.variants || '').split(';').map(s => s.trim()).filter(Boolean);
    const candidates = [...sections.keys()].filter(k => k.startsWith('printer:') && !k.includes('*') && sections.get(k).printer_model === id);
    const withVariant = variant => candidates.find(k => sections.get(k).printer_variant === variant && !/MMU|MULTI/i.test(k));
    const pick = variants.map(withVariant).find(Boolean) || candidates.find(k => !/MMU|MULTI/i.test(k)) || candidates[0];
    if (!pick) continue;
    const values = resolve(sections, pick);
    const tools = Math.max(1, nozzles(values.nozzle_diameter).length);
    if (/MMU|Input Shaper|\d+T$|- \dT/i.test(model.name)) continue; // Varianten desselben Druckers
    const made = entry({id: `prusa29-${slug(id)}`, maker: 'Prusa Research', model: clean(model.name), source: 'Prusa 2.9', values, tools, fw: 'prusa', host: 'prusalink'});
    if (made) printers.push({...made, nozzles: [...new Set(variants.map(v => Number(v.replace(/^HF/, ''))).filter(n => n > 0))]});
  }
  return printers;
}

/** Prusa 3.0: Abfrage der Engine. Jede Ausführung (MMU3, 2T, INDX …) ist ein eigener Eintrag; Düsen werden je Ausführung gesammelt. */
function prusa30Catalog() {
  const data = JSON.parse(fs.readFileSync(new URL('tools/catalog-sources/prusa-3.0-printers.json', root), 'utf8'));
  const found = new Map();
  for (const model of data.printer_models || []) {
    if (model.technology && model.technology !== 'FFF') continue;
    for (const variant of model.variants || []) {
      const profile = (variant.printer_profiles || [])[0];
      if (!profile?.bed) continue;
      const {width, height, max_print_height: z} = profile.bed;
      if (!(width > 0 && height > 0 && z > 0)) continue;
      const label = clean(variant.name.replace(/\s+(?:HF\s*)?\d\.\d+(?:\s*HF)?(?:,.*)?$/, ''));
      const nozzle = Number((variant.name.match(/(\d\.\d+)(?!.*\d\.\d)/) || [])[1]) || 0.4;
      const known = found.get(label);
      if (known) known.nozzles.add(nozzle);
      else found.set(label, {id: `prusa30-${slug(label)}`, maker: 'Prusa Research', model: label, source: 'Prusa 3.0', x: width, y: height, z,
        nozzles: new Set([nozzle]), tools: Math.max(1, profile.extruders_cnt || 1), fw: 'prusa', host: 'prusalink'});
    }
  }
  return [...found.values()].map(p => {
    const nozzles = [...p.nozzles].sort((a, b) => a - b);
    return {...p, nozzles, nozzle: nozzles.includes(0.4) ? 0.4 : nozzles[0]};
  });
}

/** CR-3D: Industriedrucker aus dem SliCR-3D-Profilpaket (Klipper, Repetier-Server als Gegenstelle). */
function cr3dCatalog(ctx) {
  if (!has('CR-3D+.ini')) return existing('printer-catalog.json').filter(p => p.maker === 'CR-3D');
  const sections = parseIni(read('CR-3D+.ini'));
  const printers = [];
  for (const name of sections.keys()) {
    if (!name.startsWith('printer:') || name.includes('*')) continue;
    const values = resolve(sections, name);
    const model = name.slice('printer:'.length).replace(/^CR-3D\+\s*/, '').replace(/\s*-\s*ToolHead.*$/, '');
    const made = entry({id: `cr3d-${slug(model)}`, maker: 'CR-3D', model, source: 'CR-3D', values, tools: Math.max(1, nozzles(values.nozzle_diameter).length), fw: 'klipper', host: 'moonraker'});
    if (made) printers.push(ctx?.byKey ? attachIni(made, iniPrinterData(sections, name, ctx.byKey)) : made);
  }
  return printers;
}

// ---------- Hersteller-Profile im Orca-Format (Creality, Anycubic, Elegoo, Snapmaker) ----------

export const ORCA_VENDORS = ['Creality', 'Anycubic', 'Elegoo', 'Snapmaker'];
const num = v => { const n = Number(String(v).trim()); return Number.isFinite(n) ? n : null; };
const nums = list => (Array.isArray(list) ? list : [list]).map(num);

/** Orca-Name der Maschinengrenze -> Simpliy/Prusa-Feld. Beide führen je [Normal, Leise]. */
const ORCA_LIMITS = {
  machine_max_acceleration_x: 'machine_max_acceleration_x', machine_max_acceleration_y: 'machine_max_acceleration_y', machine_max_acceleration_z: 'machine_max_acceleration_z',
  machine_max_acceleration_e: 'machine_max_acceleration_e', machine_max_acceleration_extruding: 'machine_max_acceleration_extruding',
  machine_max_acceleration_retracting: 'machine_max_acceleration_retracting', machine_max_acceleration_travel: 'machine_max_acceleration_travel',
  machine_max_speed_x: 'machine_max_feedrate_x', machine_max_speed_y: 'machine_max_feedrate_y', machine_max_speed_z: 'machine_max_feedrate_z', machine_max_speed_e: 'machine_max_feedrate_e',
  machine_max_jerk_x: 'machine_max_jerk_x', machine_max_jerk_y: 'machine_max_jerk_y', machine_max_jerk_z: 'machine_max_jerk_z', machine_max_jerk_e: 'machine_max_jerk_e',
  machine_min_extruding_rate: 'machine_min_extruding_rate', machine_min_travel_rate: 'machine_min_travel_rate',
};

/** Alle Maschinendateien eines Herstellers über den Index (<Hersteller>.json, `sub_path`) in eine Karte Name -> Inhalt. */
function orcaFiles(dir, vendor) {
  const index = JSON.parse(fs.readFileSync(new URL(`${vendor}.json`, dir), 'utf8'));
  const files = new Map();
  for (const entry of [...(index.machine_model_list || []), ...(index.machine_list || [])]) {
    try { files.set(entry.name, JSON.parse(fs.readFileSync(new URL(`${vendor}/${entry.sub_path}`, dir), 'utf8'))); } catch { /* Datei fehlt: überspringen */ }
  }
  return files;
}

/** Werte einer Orca-Maschine einschließlich aller geerbten Werte. */
function orcaResolve(files, name, seen = new Set()) {
  const own = files.get(name);
  if (!own || seen.has(name)) return {};
  seen.add(name);
  return {...(own.inherits ? orcaResolve(files, own.inherits, seen) : {}), ...own};
}

/** Originalwerte eines Orca-Maschinenprofils auf Simpliys Druckerfelder (nur Felder, die der Engine-Katalog im Druckerkasten kennt). */
export function orcaPrinterValues(values) {
  const out = {};
  const area = (Array.isArray(values.printable_area) ? values.printable_area : String(values.printable_area || '').split(',')).map(v => String(v).trim()).join(',');
  if (bedBounds(area)) out.bed_shape = area.replace(/\s+/g, '');
  const height = num(values.printable_height);
  if (height > 0) out.max_print_height = height;
  const nozzle = nums(values.nozzle_diameter).filter(n => n > 0);
  if (nozzle.length) out.nozzle_diameter = nozzle[0];
  if (values.gcode_flavor) out.gcode_flavor = String(values.gcode_flavor);
  for (const [from, to] of Object.entries(ORCA_LIMITS)) {
    const list = nums(values[from]);
    if (list.length && list.every(n => n !== null)) out[to] = list.length === 1 ? [list[0], list[0]] : list.slice(0, 2);
  }
  const offsets = (Array.isArray(values.extruder_offset) ? values.extruder_offset : String(values.extruder_offset || '').split(',').filter(Boolean)).map(v => String(v).trim().split('x').map(num));
  if (offsets.length && offsets.every(o => o.length === 2 && o.every(n => n !== null))) out.extruder_offset = offsets;
  return out;
}

// ---------- G-Code-Skripte der Hersteller (Orca-Schreibweise -> PrusaSlicer 3.0) ----------

/** Orca-Skriptfeld -> Skriptfeld der Prusa-Engine. */
export const ORCA_SCRIPTS = {
  machine_start_gcode: 'start_gcode', machine_end_gcode: 'end_gcode', before_layer_change_gcode: 'before_layer_gcode',
  layer_change_gcode: 'layer_gcode', change_filament_gcode: 'toolchange_gcode', machine_pause_gcode: 'pause_print_gcode',
  template_custom_gcode: 'template_custom_gcode',
};

/** Orca-Variable -> Ausdruck der Prusa-Engine (gleiche Bedeutung). Ausdrücke mit [] stehen in der { }-Schreibweise. */
export const ORCA_VARIABLES = {
  nozzle_temperature_initial_layer: 'first_layer_temperature', nozzle_temperature: 'temperature',
  bed_temperature_initial_layer_single: 'first_layer_bed_temperature', bed_temperature_initial_layer: 'first_layer_bed_temperature',
  hot_plate_temp_initial_layer: 'first_layer_bed_temperature', hot_plate_temp: 'bed_temperature',
  initial_no_support_extruder: 'initial_extruder', printable_height: 'max_print_height',
  retraction_length: 'retract_length', retraction_speed: 'retract_speed', deretraction_speed: 'deretract_speed',
  new_retract_length_toolchange: 'retract_length_toolchange[next_extruder]',
  plate_name: 'input_filename_base', pressure_advance: 'pressure_advance_value[initial_extruder]',
  fan_max_speed: 'max_fan_speed', fan_min_speed: 'min_fan_speed', close_fan_the_first_x_layers: 'disable_fan_first_layers',
  machine_max_speed_x: 'machine_max_feedrate_x', machine_max_speed_y: 'machine_max_feedrate_y', machine_max_speed_z: 'machine_max_feedrate_z', machine_max_speed_e: 'machine_max_feedrate_e',
  outer_wall_acceleration: 'external_perimeter_acceleration', outer_wall_speed: 'external_perimeter_speed', inner_wall_speed: 'perimeter_speed',
  enable_prime_tower: 'wipe_tower', new_retract_length: 'retract_length[next_extruder]', toolchange_count: '(toolchange_count + 1)',
  first_layer_print_min_0: 'first_layer_print_min[0]', first_layer_print_min_1: 'first_layer_print_min[1]',
  first_layer_print_max_0: 'first_layer_print_max[0]', first_layer_print_max_1: 'first_layer_print_max[1]',
};

const AREA = i => `(3.14159265 * filament_diameter[${i}] * filament_diameter[${i}] / 4)`;
// Orca (GCode.cpp): Vorschub in mm/min = (int)(60 * max. Volumenstrom / Filamentquerschnitt), 0 -> 100; ohne vorheriges Filament 200
const FEED = i => `(int(60 * filament_max_volumetric_speed[${i}] / ${AREA(i)}) == 0 ? 100 : int(60 * filament_max_volumetric_speed[${i}] / ${AREA(i)}))`;
// Orca: Spülvolumen = 0, wenn die Matrix 0 gibt, sonst mindestens 100 mm³ (g_min_purge_volume); Länge = Volumen / Querschnitt des neuen Filaments.
// Die Spülmatrix ist bei Prusa eine Projekteinstellung, die die Auftragsdatei nicht trägt; die Engine nimmt im Standard (keine eigene Matrix)
// je Paar „Spülvolumen des Druckers × Spülfaktor des neuen Filaments“ (multimaterial_purging × filament_purge_multiplier). Dasselbe Volumen
// gilt hier, damit Skript und Reinigungsturm übereinstimmen.
const WIPE = '(previous_extruder == next_extruder ? 0 : multimaterial_purging * filament_purge_multiplier[next_extruder])';
const PURGE = `(${WIPE} < 0.001 ? 0 : max(${WIPE}, 100))`;
// Orca teilt die Spülung in höchstens 4 Teile zu je ca. 135 mm³ (g_purge_volume_one_time, g_max_flush_count)
const FLUSH_COUNT = `min(4, round(${PURGE} / 135))`;
/** Werteliste je Werkzeug als Ausdruck nach dem Index (ein Wert: der Wert selbst). */
const perToolExpr = (index, values) => (values.length === 1 ? String(values[0]) : values.slice(0, -1).reduceRight((rest, v, i) => `(${index} == ${i} ? ${v} : ${rest})`, String(values.at(-1))));

/** Orca-Wechselgrößen als Ausdrücke der Prusa-Engine (previous_extruder ist -1 vor dem ersten Wechsel). */
export const TOOLCHANGE_EXPRESSIONS = {
  flush_length: `${PURGE} / ${AREA('next_extruder')}`,
  ...Object.fromEntries([1, 2, 3, 4].map(i => [`flush_length_${i}`, `${FLUSH_COUNT} >= ${i} ? ${PURGE} / ${AREA('next_extruder')} / ${FLUSH_COUNT} : 0`])),
  new_filament_e_feedrate: FEED('next_extruder'),
  old_filament_e_feedrate: `previous_extruder < 0 ? 200 : ${FEED('previous_extruder')}`,
  new_filament_temp: 'layer_num <= 0 ? first_layer_temperature[next_extruder] : temperature[next_extruder]',
  // Orca (GCode.cpp, Pfad ohne Reinigungsturm): Position der Düse zu Beginn des Wechsels; die Engine kennt sie als „position“
  x_after_toolchange: 'position[0]', y_after_toolchange: 'position[1]', z_after_toolchange: 'position[2]',
  // ohne vorheriges Werkzeug ist der alte Rückzug bei Orca 0 (ein Index -1 ließe die Engine scheitern)
  old_retract_length: 'previous_extruder < 0 ? 0 : retract_length[previous_extruder]',
  old_retract_length_toolchange: 'previous_extruder < 0 ? 0 : retract_length_toolchange[previous_extruder]',
  old_filament_temp: 'previous_extruder < 0 ? 210 : (layer_num <= 0 ? first_layer_temperature[previous_extruder] : temperature[previous_extruder])',
};

/** Orca-Vorgaben für Rückzug und Hub (je Werkzeug) -> Prozessfeld der Prusa-Engine. */
export const ORCA_PROCESS = {
  retraction_length: 'retract_length', retraction_speed: 'retract_speed', deretraction_speed: 'deretract_speed', z_hop: 'retract_lift',
  retraction_minimum_travel: 'retract_before_travel', retract_before_wipe: 'retract_before_wipe', wipe: 'wipe',
  retract_when_changing_layer: 'retract_layer_change', retract_restart_extra: 'retract_restart_extra',
  retract_length_toolchange: 'retract_length_toolchange', retract_restart_extra_toolchange: 'retract_restart_extra_toolchange',
};

/**
 * Orca-Variablen im Skript durch die der Prusa-Engine ersetzen. Ersetzt wird nur innerhalb von [ ] und { }, nie im übrigen
 * Text (Makros, Kommentare). Rückgabe: Skript und die danach noch unbekannten Namen (siehe `known`).
 */
export function translateOrcaScript(text, known = null, ctx = {}) {
  const swap = name => ORCA_VARIABLES[name];
  const word = /(?<![A-Za-z0-9_.])[A-Za-z_][A-Za-z0-9_]*(?![A-Za-z0-9_])/g;
  let out = String(text ?? '');
  // IDEX-Betriebsarten (Duplikat/Spiegel/Sicherung) schaltet das Herstellerskript über den Dateinamen ein (z. B. „IDEXMirr“ im Namen).
  // Simpliy kann diese Betriebsarten nicht (es dupliziert/spiegelt keine Modelle): der Zweig wird entfernt, damit ein Dateiname sie
  // nicht versehentlich einschaltet; der Drucker druckt dann immer im normalen Zweibetrieb.
  const removed = [];
  out = out.replace(/\{if (?:plate_name|input_filename_base) =~[^}]*\}[\s\S]*?\{endif\}[ \t]*\r?\n?/g, chain => {
    if (!/M605\s+S[234]/.test(chain)) return chain;
    removed.push(...[...chain.matchAll(/M605\s+S([234])/g)].map(m => ({2: 'IDEX-Duplikat', 3: 'IDEX-Spiegel', 4: 'IDEX-Sicherung'})[m[1]]));
    return '';
  });
  const inBlocks = fn => { out = out.replace(/\{[^{}]*\}/g, block => fn(block)); };

  // Inhalt einer Klammer ab `open` (Index des öffnenden Zeichens) bis zur passenden schließenden
  const balanced = (str, open) => {
    const pairs = {'[': ']', '(': ')'};
    const closing = pairs[str[open]];
    let depth = 0;
    for (let i = open; i < str.length; i++) {
      if (str[i] === str[open]) depth++;
      else if (str[i] === closing && --depth === 0) return i;
    }
    return -1;
  };
  /** Ersetzt `name[ausdruck]` durch `make(ausdruck)`; Klammern im Ausdruck dürfen verschachtelt sein. */
  const rewriteIndexed = (str, name, make) => {
    let res = '', i = 0;
    const re = new RegExp(`(?<![A-Za-z0-9_])${name}\\[`, 'g');
    for (let m; (m = re.exec(str)); ) {
      const open = m.index + name.length;
      const end = balanced(str, open);
      if (end < 0) break;
      res += str.slice(i, m.index) + make(str.slice(open + 1, end));
      i = end + 1;
      re.lastIndex = i;
    }
    return res + str.slice(i);
  };

  // Orca-Werte, die von Material und Prozess abhängen, gibt es in der Prusa-Engine nicht. Statt zu raten, setzt der Katalog eine
  // Markierung, die beim Erzeugen des Auftrags aus den tatsächlichen Daten berechnet wird (frontend/core/orca-variables.js).
  inBlocks(block => {
    let b = rewriteIndexed(block, 'temperature_vitrification', index => `@orca:temperature_vitrification[${index}]@`);
    b = b.replace(/(?<![A-Za-z0-9_])min_vitrification_temperature(?![A-Za-z0-9_])/g, '@orca:min_vitrification_temperature@');
    return b;
  });

  // Druckvorsteuerung: Orca `pressure_advance[i]` ist der Wert K, `enable_pressure_advance[i]` der Schalter. Prusa 3.0: Auswahl
  // `pressure_advance` (disabled/enabled/automatic_calibration) und Wert `pressure_advance_value`. Erst den Wert umbenennen,
  // danach den Schalter ausdrücken (sonst würde auch der Schalter umbenannt).
  inBlocks(block => {
    let b = block.replace(/(?<![A-Za-z0-9_.])pressure_advance\[/g, 'pressure_advance_value[');
    b = rewriteIndexed(b, 'enable_pressure_advance', index => `(pressure_advance[${index}] != "disabled" ? "true" : "false")`);
    b = rewriteIndexed(b, 'additional_cooling_fan_speed', index => `@orca:additional_cooling_fan_speed[${index}]@`);
    return b.replace(/(?<![A-Za-z0-9_])parallel_printheads_count(?![A-Za-z0-9_])/g, String(ctx.parallelHeads ?? 1));
  });

  // Adaptives Bettnetz: Orca rechnet es aus der ersten Schicht, dem Netzbereich des Druckers, Rand und Messabstand (GCode.cpp).
  const mesh = ctx.mesh;
  if (mesh) {
    const [minX, minY] = mesh.min, [maxX, maxY] = mesh.max, [dx, dy] = mesh.distance, margin = mesh.margin, base = mesh.klipper ? 4 : 3;
    const lo = i => `max(${[minX, minY][i]}, first_layer_print_min[${i}] - ${margin})`;
    const hi = i => `min(${[maxX, maxY][i]}, first_layer_print_max[${i}] + ${margin})`;
    const count = i => `max(${base}, ceil((${hi(i)} - ${lo(i)}) / ${[dx, dy][i]}) + 1)`;
    inBlocks(block => block
      .replace(/adaptive_bed_mesh_min\[(\d)\]/g, (m, i) => lo(Number(i)))
      .replace(/adaptive_bed_mesh_max\[(\d)\]/g, (m, i) => hi(Number(i)))
      .replace(/bed_mesh_probe_count\[(\d)\]/g, (m, i) => count(Number(i))));
    out = out.replace(/\[bed_mesh_algo\]/g, 'bicubic');
  }

  // Bettart (Orca-spezifisch): die Standardplatte des Druckers gilt als eingelegt
  const plate = ctx.plate || '';
  inBlocks(block => block
    .replace(/curr_bed_type\s*==\s*"([^"]*)"/g, (m, name) => (name === plate ? '1==1' : '0==1'))
    .replace(/curr_bed_type\s*!=\s*"([^"]*)"/g, (m, name) => (name === plate ? '0==1' : '1==1'))
    .replace(/(?<![A-Za-z0-9_])curr_bed_type(?![A-Za-z0-9_])/g, `"${plate}"`));
  out = out.replace(/\[curr_bed_type\]/g, plate);

  // Düsen-Durchflussart (nur Bambu/Orca-Mehrfachdüsen): Standarddüsen
  out = out.replace(/\(\s*nozzle_volume_type\[[^\]]*\[\d+\]\s*-\s*1\]\s*==\s*1\s*\?\s*"high_flow"\s*:\s*"standard"\s*\)/g, '"standard"');

  // Druckreihenfolge
  out = out.replace(/\[print_sequence\]/g, '{complete_objects ? "by object" : "by layer"}');
  inBlocks(block => block
    .replace(/print_sequence\s*==\s*"by object"/g, 'complete_objects').replace(/print_sequence\s*!=\s*"by object"/g, 'not complete_objects')
    .replace(/print_sequence\s*==\s*"by layer"/g, 'not complete_objects'));

  // Voreinstellungsnamen kennt die Engine hier nicht (Simpliy übergibt keine Voreinstellungen): Klartext
  const names = {printer_preset: ctx.printerName || '', print_preset: 'Simpliy', filament_preset: 'Simpliy'};
  out = out.replace(/\[(printer_preset|print_preset|filament_preset)\]/g, (m, name) => names[name]);
  inBlocks(block => block.replace(/(?<![A-Za-z0-9_.])(printer_preset|print_preset)(?![A-Za-z0-9_])/g, (m, name) => `"${names[name]}"`));

  // Außenwand-Volumenstrom (nur Orca): wird beim Auftrag aus Wandgeschwindigkeit, Linienbreite, Schichthöhe und Material berechnet
  inBlocks(block => block.replace(/(?<![A-Za-z0-9_])outer_wall_volumetric_speed(?![A-Za-z0-9_])/g, '@orca:outer_wall_volumetric_speed@'));

  // Werkzeugwechsel-Größen von Orca, aus den Daten der Engine berechnet (Formeln wie in Orca; Spülvolumen wie beim Reinigungsturm der Engine)
  out = out.replace(/\[nozzle_temperature_range_high\[([^\]]*)\]\]/g, '{nozzle_temperature_range_high[$1]}');
  out = out.replace(/\[(x_after_toolchange|y_after_toolchange|z_after_toolchange|old_retract_length_toolchange|old_retract_length|flush_length_[1-4]|flush_length|new_filament_e_feedrate|old_filament_e_feedrate|new_filament_temp|old_filament_temp|nozzle_temperature_range_high)\]/g, '{$1}');
  inBlocks(block => {
    let b = block;
    for (const [name, expr] of Object.entries(TOOLCHANGE_EXPRESSIONS)) // „local x = (…)“ liest die Engine als Liste und scheitert; nach einer Zuweisung deshalb „0 + (…)“
      b = b.replace(new RegExp(`(?<![A-Za-z0-9_.])${name}(?![A-Za-z0-9_\[])`, 'g'), (m, at, whole) => (/=\s*$/.test(whole.slice(0, at)) ? `0 + (${expr})` : `(${expr})`));
    // Rückzug beim Schneiden: Werte des Herstellerprofils (Maschinenwerte je Extruder), nicht der Materialien
    if (ctx.cut) b = b.replace(/(long_retractions_when_cut|retraction_distances_when_cut)\s*\[([^\]]*)\]/g, (m, name, index) => perToolExpr(index, ctx.cut[name]));
    b = rewriteIndexed(b, 'nozzle_temperature_range_high', index => `@orca:nozzle_temperature_range_high[${index}]@`);
    return b.replace(/(?<![A-Za-z0-9_@:])nozzle_temperature_range_high(?![A-Za-z0-9_\[])/g, '@orca:nozzle_temperature_range_high[next_extruder]@');
  });

  // Regulärer Ausdruck braucht ein Leerzeichen nach =~
  inBlocks(block => block.replace(/=~\/(?!\s)/g, '=~ /'));

  // [name] (alte Schreibweise)
  out = out.replace(/\[([A-Za-z_][A-Za-z0-9_]*)\]/g, (m, name) => {
    const to = swap(name);
    if (!to) return m;
    return to.includes('[') || to.startsWith('(') ? `{${to}}` : `[${to}]`;
  });
  // { ausdruck }: jede Variable darin ersetzen (Zeichenketten in "…" bleiben unberührt)
  inBlocks(block => block.split(/("[^"]*")/).map((part, i) => (i % 2 ? part : part.replace(word, (name, at, whole) => (name === 'pressure_advance' && whole[at + name.length] === '[' ? name : (swap(name) || name))))).join(''));
  // In dieser Engine sind viele Werte Listen (je Werkzeug/Material): ohne Index scheitert der Ausdruck (an der Engine ausprobiert).
  // Orca-Skripte schreiben sie ohne Index und meinen das aktuelle/erste Werkzeug.
  inBlocks(block => block.replace(new RegExp(`(?<!size\\(\\s*)(?<![A-Za-z0-9_.])(${[...LIST_FILAMENT, ...LIST_OTHER].join('|')}|machine_max_[a-z_]+|machine_min_[a-z_]+)(?![A-Za-z0-9_])(?!\\s*\\[)`, 'g'),
    (m, name) => `${name}[${LIST_FILAMENT.includes(name) ? 'initial_extruder' : '0'}]`));
  out = out.replace(/\{curr_bed_type\}/g, '');
  const unknown = new Set();
  const stripTokens = t => t.replace(/@orca:[^@]*@/g, '0');
  const locals = new Set([...out.matchAll(/\blocal\s+([A-Za-z_]\w*)/g)].map(m => m[1]));
  for (const m of out.matchAll(/(?:^|[;{\s])([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*=(?!=)/gm)) locals.add(m[1]);
  if (known) {
    const check = name => { if (!known.has(name) && !locals.has(name) && !/^\d/.test(name)) unknown.add(name); };
    for (const m of stripTokens(out).matchAll(/\[([A-Za-z_][A-Za-z0-9_]*)\]/g)) check(m[1]);
    for (const block of stripTokens(out).matchAll(/\{[^{}]*\}/g)) {
      for (const part of block[0].replace(/=~\s*\/[^/]*\//g, '=~ 0').split(/("[^"]*")/).filter((_, i) => i % 2 === 0)) {
        for (const m of part.matchAll(word)) if (!LANGUAGE.has(m[0]) && !/^(true|false)$/.test(m[0])) check(m[0]);
      }
    }
  }
  return {text: out, unknown: [...unknown].sort(), removed};
}

/** Werte der Prusa-Engine, die in Skripten Listen sind: je Material (Index: Werkzeug) und sonstige (Index 0). */
export const LIST_FILAMENT = ['first_layer_bed_temperature', 'bed_temperature', 'first_layer_temperature', 'temperature', 'filament_type', 'max_fan_speed', 'min_fan_speed', 'disable_fan_first_layers',
  'chamber_temperature', 'filament_max_volumetric_speed', 'bridge_fan_speed', 'fan_below_layer_time', 'pressure_advance', 'pressure_advance_value', 'filament_diameter'];
export const LIST_OTHER = ['retract_length', 'retract_speed', 'retract_length_toolchange', 'deretract_speed', 'retract_lift', 'external_perimeter_acceleration', 'external_perimeter_speed', 'perimeter_speed',
  'default_acceleration', 'bridge_acceleration', 'first_layer_acceleration', 'perimeter_acceleration', 'infill_acceleration', 'nozzle_diameter', 'extruder_offset'];

/** Wörter der Skriptsprache (keine Variablen). */
export const LANGUAGE = new Set(['if', 'elsif', 'else', 'endif', 'then', 'and', 'or', 'not', 'min', 'max', 'int', 'round', 'abs', 'local', 'size', 'one_of', 'floor', 'ceil', 'digits', 'zdigits', 'interpolate_table', 'random', 'is_nil', 'in', 'while', 'endwhile', 'for', 'endfor', 'true', 'false', 'by', 'object']);

/** Erlaubte Namen der Prusa-Engine: alle Einstellungen des Katalogs plus die Sondervariablen für Skripte. */
export function prusaScriptNames(catalogKeys) {
  return new Set([...catalogKeys, 'layer_num', 'layer_z', 'max_layer_z', 'total_layer_count', 'current_extruder', 'previous_extruder', 'next_extruder', 'initial_extruder', 'initial_tool',
    'is_extruder_used', 'first_layer_print_min', 'first_layer_print_max', 'first_layer_print_size', 'print_bed_min', 'print_bed_max', 'print_bed_size', 'toolchange_z', 'position', 'e_position',
    'e_retracted', 'e_restart_extra', 'extruded_volume', 'extruded_weight', 'extruded_volume_total', 'extruded_weight_total', 'total_toolchanges', 'num_instances', 'num_objects', 'input_filename',
    'input_filename_base', 'version', 'year', 'month', 'day', 'hour', 'minute', 'second', 'timestamp', 'zhop', 'current_object_idx', 'has_wipe_tower', 'has_single_extruder_multi_material_priming',
    'wipe_tower_x', 'wipe_tower_y', 'wipe_tower_rotation_angle', 'print_preset', 'printer_preset', 'filament_preset', 'physical_printer_preset', 'printer_model', 'printer_vendor', 'total_weight',
    'total_cost', 'total_wipe_tower_cost', 'total_wipe_tower_filament', 'filament_extruder_id', 'extruder_id', 'temperature_vitrification', 'travel_speed', 'z_offset', 'max_print_height',
    'first_layer_height', 'nozzle_diameter', 'filament_type', 'filament_max_volumetric_speed', 'idle_temperature', 'chamber_temperature', 'multimaterial_purging', 'filament_purge_multiplier', 'toolchange_count', 'previous_extruder', 'layer_num', 'x_after_toolchange', 'y_after_toolchange', 'z_after_toolchange']);
}

/** Originalwerte für Rückzug und Hub (Prozessfelder): erster Eintrag je Werkzeugliste, typisiert nach Katalog. */
export function orcaProcessValues(values, catalogByKey) {
  const out = {};
  for (const [from, to] of Object.entries(ORCA_PROCESS)) {
    const spec = catalogByKey.get(to);
    if (!spec || values[from] === undefined) continue;
    const raw = Array.isArray(values[from]) ? values[from][0] : values[from];
    const text = String(raw).trim();
    if (spec.type === 'Bool') out[to] = text === '1' || text === 'true';
    else if (['Float', 'Int', 'OptFloat', 'OptInt'].includes(spec.type)) { const n = num(text); if (n !== null) out[to] = n; }
    else if (spec.type === 'Percentage' || spec.type === 'FloatOrPercentage') out[to] = text.endsWith('%') ? text : (num(text) ?? text);
  }
  return out;
}

// ---------- Skripte und Maschinenwerte aus Profilen im Prusa-Format (Prusa 2.9, CR-3D) ----------
// Diese Skripte sind schon in der Schreibweise der Prusa-Engine; es wird nichts übersetzt, nur typisiert und übernommen.

const INI_SCRIPT_KEYS = ['start_gcode', 'end_gcode', 'before_layer_gcode', 'layer_gcode', 'toolchange_gcode', 'pause_print_gcode', 'color_change_gcode', 'template_custom_gcode', 'between_objects_gcode'];
const INI_SKIP = new Set([...INI_SCRIPT_KEYS, 'bed_shape', 'max_print_height', 'nozzle_diameter', 'gcode_flavor', 'inherits',
  'printer_technology', 'default_print_profile', 'default_filament_profile', 'bed_model', 'bed_texture', 'bed_custom_model', 'bed_custom_texture', 'host_type', 'print_host', 'printhost_apikey', 'printhost_cafile',
  'printhost_authorization_type', 'printhost_user', 'printhost_password', 'printhost_port', 'printhost_ssl_ignore_revoke', 'binary_gcode', 'wipe_tower_x', 'wipe_tower_y']);
const iniText = raw => String(raw ?? '').trim().replace(/^"(.*)"$/s, '$1').replace(/\\n/g, '\n').replace(/\\"/g, '"');

/** Wert aus der INI nach dem Typ des Engine-Katalogs. */
/**
 * Prozent-Parameter stehen in den Quellprofilen je Extruder als Liste ("0%,0%"), die Engine 3.0 kennt hier einen Einzelwert.
 * Sind alle Werte gleich, gilt dieser Wert; unterschiedliche Werte bleiben unverändert stehen (Simpliy meldet sie dann als ungültig, nichts wird geraten).
 */
export function percentOnce(text) {
  const parts = String(text).split(/[;,]/).map(v => v.trim()).filter(Boolean);
  return parts.length > 1 && parts.every(v => v === parts[0]) ? parts[0] : String(text).trim();
}

export function iniValue(raw, spec) {
  const text = String(raw ?? '').trim();
  if (spec.type === 'Bool') return text === '1' || text === 'true';
  if (['Percentage', 'FloatOrPercentage'].includes(spec.type)) return percentOnce(text);
  if (['Int', 'OptInt', 'Float', 'OptFloat'].includes(spec.type)) return num(text.split(/[;,]/)[0]);
  if (spec.type === 'Array') {
    const items = text.split(/[;,]/).map(v => v.trim()).filter(Boolean);
    if (items.length && items.every(v => /^-?[\d.]+x-?[\d.]+$/.test(v))) return items.map(v => v.split('x').map(Number));
    const numbers = items.map(num);
    return numbers.length && numbers.every(n => n !== null) ? numbers : text;
  }
  return iniText(text);
}

/** Druckerwerte, Skripte und Rückzug (Prozessfelder) eines Druckerprofils im Prusa-Format. */
export function iniPrinterData(sections, name, byKey) {
  const values = resolve(sections, name);
  const params = {}, scripts = {}, process = {};
  for (const key of INI_SCRIPT_KEYS) if (values[key] !== undefined) scripts[key] = iniText(values[key]);
  for (const [key, raw] of Object.entries(values)) {
    const spec = byKey.get(key);
    if (!spec || INI_SKIP.has(key)) continue;
    if (spec.box === 'printer') params[key] = iniValue(raw, spec);
    else if (spec.box === 'print' && Object.values(ORCA_PROCESS).includes(key)) process[key] = iniValue(raw, spec);
  }
  return {params, scripts, process, flavor: values.gcode_flavor};
}

/** Skripte und Werte an einen Katalogeintrag hängen und die Eignung benennen. */
function attachIni(entry, data, notes = []) {
  if (!data) return entry;
  Object.assign(entry, {params: {...(entry.params || {}), ...data.params}});
  if (Object.keys(data.scripts).length) entry.scripts = data.scripts;
  if (Object.keys(data.process).length) entry.process = data.process;
  entry.compat = {level: notes.length ? 'eingeschraenkt' : 'voll', notes};
  if (data.flavor) entry.flavor = String(data.flavor); // G-Code-Dialekt des Originalprofils (z. B. prusabuddy)
  return entry;
}

/** Modellnamen vergleichbar machen (3.0 und 2.9 benennen anders). */
const normName = name => String(name).toLowerCase().split(/[&(]/)[0].replace(/original|prusa|research|i3(?= )|[^a-z0-9]/g, '');

function attachPrusaIni(prusa30, sections, byKey) {
  const index = new Map();
  for (const [name, values] of sections) {
    if (!name.startsWith('printer:') || name.includes('*')) continue;
    const resolved = resolve(sections, name);
    const model = sections.get(`printer_model:${resolved.printer_model}`);
    if (!model || (model.technology && model.technology !== 'FFF')) continue;
    const key = normName(model.name);
    if (!index.has(key)) index.set(key, []);
    index.get(key).push({name, variant: String(resolved.printer_variant || '')});
  }
  for (const entry of prusa30) {
    const found = index.get(normName(entry.model));
    const pick = found && (found.find(f => f.variant === '0.4') || found.find(f => f.variant === 'HF0.4') || found[0]);
    if (pick) attachIni(entry, iniPrinterData(sections, pick.name, byKey));
  }
}

// ---------- Prusa 3.0: mitgelieferte Druckerprofile der Engine (YAML, als JSON umgesetzt) ----------
// Die Engine 3.0 bringt ihre Prusa-Druckerprofile selbst mit (resources/presets/prusa-research-fff). Sie sind die Quelle der Wahl;
// hier dienen sie für Modelle ohne Eintrag in den 2.9-Profilen (CORE One INDX, MK3.9, Signature Oak).

/** Dateikennung der 3.0-Profilfamilie zu einem Modellnamen der Engine. */
export function prusa3Family(label) {
  const n = String(label).toLowerCase();
  if (/core one indx/.test(n)) return 'coreone-indx';
  if (/signature oak/.test(n)) return 'coreone-oak';
  if (/core one l/.test(n)) return 'coreonel';
  if (/core one/.test(n)) return 'coreone';
  if (/mini/.test(n)) return 'mini';
  if (/mk3\.5/.test(n)) return 'mk35';
  if (/mk4|mk3\.9/.test(n)) return 'mk4';
  if (/xl\+/.test(n)) return 'xlp';
  if (/\bxl\b/.test(n)) return 'xl';
  if (/mk3/.test(n)) return 'mk3';
  if (/mk2/.test(n)) return 'mk2';
  return null;
}

/** Werte des Profils der Familie: die Variante mit Modellbedingung (nicht die Düsenvorlagen). */
export function prusa3Values(docs) {
  for (const doc of docs || []) {
    for (const variant of doc?.variants || []) {
      if (/printer\.(model|base_model)/.test(String(variant.condition || '')) && variant.values && Object.keys(variant.values).length > 5) return variant.values;
    }
  }
  return null;
}

/** YAML-Wert nach dem Typ des Engine-Katalogs (YAML liefert schon Zahlen und Wahrheitswerte). */
export function yamlValue(value, spec) {
  if (spec.type === 'Bool') return value === true || value === 1 || value === '1' || value === 'true';
  if (['Percentage', 'FloatOrPercentage'].includes(spec.type)) return percentOnce(Array.isArray(value) ? value.join(',') : String(value));
  if (spec.type === 'Array') {
    const list = Array.isArray(value) ? value : String(value).split(/[;,]/);
    if (list.length && list.every(v => /^-?[\d.]+x-?[\d.]+$/.test(String(v).trim()))) return list.map(v => String(v).trim().split('x').map(Number));
    return list.map(v => (typeof v === 'number' ? v : num(v) ?? v));
  }
  if (['Int', 'OptInt', 'Float', 'OptFloat'].includes(spec.type)) return typeof value === 'number' ? value : num(String(value).split(/[;,]/)[0]);
  return typeof value === 'string' ? value : String(value);
}

function attachPrusa3(prusa30, dir, byKey) {
  const cache = new Map();
  for (const entry of prusa30) {
    if (entry.scripts) continue;
    const family = prusa3Family(entry.model);
    if (!family) continue;
    if (!cache.has(family)) {
      const file = new URL(`prusa3/preset-printer-${family}.json`, sourceDir);
      cache.set(family, fs.existsSync(file) ? prusa3Values(JSON.parse(fs.readFileSync(file, 'utf8'))) : null);
    }
    const values = cache.get(family);
    if (!values) continue;
    const params = {}, scripts = {}, process = {};
    for (const key of INI_SCRIPT_KEYS) if (values[key] !== undefined) scripts[key] = String(values[key]).replace(/\n+$/, '');
    for (const [key, raw] of Object.entries(values)) {
      const spec = byKey.get(key);
      if (!spec || INI_SKIP.has(key)) continue;
      if (spec.box === 'printer') params[key] = yamlValue(raw, spec);
      else if (spec.box === 'print' && Object.values(ORCA_PROCESS).includes(key)) process[key] = yamlValue(raw, spec);
    }
    attachIni(entry, {params, scripts, process, flavor: values.gcode_flavor}, []);
    entry.sourceNote = 'Druckerprofil aus der mitgelieferten Prusa-3.0-Engine';
  }
}

/** Je Maschinenmodell des Herstellers: das Profil mit 0,4-mm-Düse (sonst das erste) liefert die Originalwerte. */
export function orcaCatalog(dir, vendor, ctx = {}) {
  const files = orcaFiles(dir, vendor);
  const printers = [];
  for (const [name, model] of files) {
    if (model.type !== 'machine_model') continue;
    const variants = [...files.values()].filter(m => m.type === 'machine' && m.instantiation !== 'false' && m.printer_model === name);
    const pick = variants.find(m => String(m.printer_variant) === '0.4') || variants[0];
    if (!pick) continue;
    const values = orcaResolve(files, pick.name);
    const params = orcaPrinterValues(values);
    const bounds = bedBounds(params.bed_shape);
    if (!bounds || !(params.max_print_height > 0)) continue;
    const x = +(bounds.maxX - bounds.minX).toFixed(1), y = +(bounds.maxY - bounds.minY).toFixed(1);
    const sizes = [...new Set(String(model.nozzle_diameter || '').split(';').map(num).filter(n => n > 0))].sort((a, b) => a - b);
    const tools = Math.max(1, nums(values.nozzle_diameter).length);
    const flavor = params.gcode_flavor;
    const fw = flavor === 'klipper' ? 'klipper' : flavor === 'reprapfirmware' ? 'reprapfirmware' : 'marlin2';
    const host = fw === 'klipper' ? 'moonraker' : fw === 'reprapfirmware' ? 'duet' : 'octoprint';
    const entry = {id: `${slug(vendor)}-${slug(name.replace(new RegExp(`^${vendor}\\s*`, 'i'), ''))}`, maker: vendor, model: name.replace(new RegExp(`^${vendor}\\s*`, 'i'), '').trim() || name,
      source: `${vendor} (Originalprofil)`, x, y, z: params.max_print_height, nozzle: num(pick.printer_variant) || params.nozzle_diameter || 0.4, nozzles: sizes.length ? sizes : undefined, tools, fw, host};
    if (bounds.minX !== 0 || bounds.minY !== 0) entry.shape = params.bed_shape;
    if (flavor === 'marlin') entry.note = 'Originalprofil nennt Marlin (alt); als Marlin 2 geführt.';
    const {bed_shape, max_print_height, nozzle_diameter, gcode_flavor, ...rest} = params;
    // Weitere Druckerwerte des Herstellers, die das Verhalten bestimmen (relative E-Achse, Firmware-Rückzug, Vorschaubilder)
    // Die Liste der Extruder-Versätze muss so lang sein wie die Werkzeugzahl (Düsenliste); manche Herstellerprofile widersprechen sich
    if (Array.isArray(rest.extruder_offset) && rest.extruder_offset.length !== tools) {
      entry.notes = [...(entry.notes || []), `Hersteller-Profil führt ${rest.extruder_offset.length} Extruder-Versätze bei ${tools} Düse(n); auf ${tools} angepasst.`];
      rest.extruder_offset = Array.from({length: tools}, (_, i) => rest.extruder_offset[Math.min(i, rest.extruder_offset.length - 1)]);
    }
    // Orca: relative E-Achse ist Standard (die Skripte setzen G92 E0 voraus); Prusas Standard ist absolut.
    rest.use_relative_e_distances = values.use_relative_e_distances === undefined ? true : String(values.use_relative_e_distances) === '1';
    if (values.use_firmware_retraction !== undefined) rest.use_firmware_retraction = String(values.use_firmware_retraction) === '1';
    const thumbs = (Array.isArray(values.thumbnails) ? values.thumbnails : String(values.thumbnails || '').split(',')).map(t => String(t).trim()).filter(Boolean)
      .map(t => { const [size, format = 'PNG'] = t.split('/'); return [size, format]; }).filter(([, format]) => ['PNG', 'JPG', 'QOI'].includes(format)).map(([size, format]) => `${size}/${format}`);
    if (thumbs.length) rest.thumbnails = thumbs.join(', ');
    // Orca heizt bei Klipper nie selbst (das Makro bekommt die Temperaturen); Prusa heizt sonst automatisch vor dem Startcode
    if (flavor === 'klipper') rest.autoemit_temperature_commands = false;
    // Maschinengrenzen in den G-Code schreiben, wenn das Herstellerprofil das tut (nicht bei Klipper: dort gelten die Grenzen der Firmware)
    rest.machine_limits_usage = String(values.emit_machine_limits_to_gcode) === '1' && flavor !== 'klipper' ? 'emit_to_gcode' : 'time_estimate_only';
    if (values.single_extruder_multi_material !== undefined) rest.single_extruder_multi_material = String(values.single_extruder_multi_material) === '1';
    const toolNozzles = nums(values.nozzle_diameter).filter(n => n > 0);
    if (toolNozzles.length > 1 && new Set(toolNozzles).size > 1) entry.toolNozzles = toolNozzles;
    if (Object.keys(rest).length) entry.params = rest;
    // Start-/Endcode und weitere Skripte in der Schreibweise der Prusa-Engine
    const pair = (raw, fallback) => { const v = (Array.isArray(raw) ? raw : String(raw ?? '').split(',')).map(num); return v.length >= 2 && v.every(n => n !== null) ? v.slice(0, 2) : fallback; };
    const scriptCtx = {parallelHeads: num(values.parallel_printheads_count) ?? 1, printerName: entry.model.startsWith(vendor) ? entry.model : `${vendor} ${entry.model}`, cut: {long_retractions_when_cut: (values.long_retractions_when_cut !== undefined ? String(values.long_retractions_when_cut).split(',') : ['0']).map(v => (v.trim() === '1' ? '(1 == 1)' : '(1 == 0)')),
      retraction_distances_when_cut: (values.retraction_distances_when_cut !== undefined ? String(values.retraction_distances_when_cut).split(',') : ['18']).map(v => num(v) ?? 18)}, plate: String(values.default_bed_type || ''), mesh: {min: pair(values.bed_mesh_min, [-99999, -99999]), max: pair(values.bed_mesh_max, [99999, 99999]),
      distance: pair(values.bed_mesh_probe_distance, [50, 50]), margin: num(values.adaptive_bed_mesh_margin) ?? 0, klipper: flavor === 'klipper'}};
    const scripts = {}, issues = {}, disabled = [];
    for (const [from, to] of Object.entries(ORCA_SCRIPTS)) {
      const raw = values[from];
      // Nicht gesetzte Skripte sind bei Orca leer; ohne ausdrückliches Leeren bliebe der Standard der Engine (z. B. „G92 E0“ je Schicht).
      if (!raw || !String(raw).trim()) { scripts[to] = ''; continue; }
      const translated = translateOrcaScript(raw, ctx.known, scriptCtx);
      for (const mode of translated.removed) if (!disabled.includes(mode)) disabled.push(mode);
      if (translated.unknown.length) {
        // Orca-eigene Abläufe ohne Gegenstück in der Prusa-Engine: Das Skript lässt sich nicht übernehmen. Es wird nicht stillschweigend
        // geleert und als passend gemeldet, sondern der Eintrag gilt als eingeschränkt; das Original bleibt zur Ansicht erhalten.
        scripts[to] = '';
        issues[to] = translated.unknown;
        (entry.originalScripts ??= {})[to] = String(raw);
      } else scripts[to] = translated.text;
    }
    const code = text => String(text || '').split('\n').map(l => l.split(';')[0]).join('\n');
    // Die Prusa-Engine akzeptiert „G92 E0“ im before_layer_gcode oder im layer_gcode (gemessen mit tools/bambu-slice-matrix.mjs, Engine 3.0.0-alpha14 und -alpha15)
    if (rest.use_relative_e_distances && !/G92\s+E0/i.test(`${code(scripts.before_layer_gcode)}\n${code(scripts.layer_gcode)}`)) {
      // Orca setzt die E-Position bei relativer Extrusion in jeder Schicht selbst zurück; die Prusa-Engine verlangt das im Skript.
      scripts.layer_gcode = `${scripts.layer_gcode ? `${scripts.layer_gcode}\n` : ''}G92 E0`;
    }
    if (Object.keys(scripts).length) entry.scripts = scripts;
    // Eine Düse, mehrere Materialplätze (z. B. Mehrfarbsystem): die Plätze sind für Simpliy Werkzeuge; ihre Anzahl nennt das Profil nicht
    if (tools === 1 && rest.single_extruder_multi_material && /next_extruder/.test(scripts.toolchange_gcode || '')) entry.multiSlot = true;
    if (Object.keys(issues).length) entry.scriptIssues = issues;
    // Eignung: voll = alle Skripte des Herstellers übernommen; eingeschränkt = Skript(e) oder Betriebsarten fehlen (ausdrücklich benannt)
    const notes = [];
    const labels = {start_gcode: 'Startcode', end_gcode: 'Endcode', toolchange_gcode: 'Werkzeugwechsel', layer_gcode: 'Schichtwechsel', before_layer_gcode: 'Vor Schichtwechsel', pause_print_gcode: 'Pause', template_custom_gcode: 'Eigener Code'};
    for (const [key, names] of Object.entries(issues)) notes.push(`${labels[key] || key} des Herstellers nicht übernommen (Orca-Vorgänge ohne Gegenstück: ${names.join(', ')}).`);
    const all = Object.values(scripts).join('\n');
    if (num(values.parallel_printheads_count) > 1) notes.push('Mehrere parallele Druckköpfe werden nicht unterstützt.');
    entry.compat = {level: notes.length ? 'eingeschraenkt' : 'voll', notes};
    if (disabled.length) entry.compat.disabled = disabled; // nicht unterstützte Betriebsarten, im Skript abgeschaltet
    if (ctx.byKey) { const process = orcaProcessValues(values, ctx.byKey); if (Object.keys(process).length) entry.process = process; }
    printers.push(entry);
  }
  return printers;
}

/** Zusammenführen: Prusa 3.0 hat Vorrang. Prusa 2.9 ergänzt Modelle, die 3.0 nicht hat, und die Düsengrößen (Vergleich über den Kernnamen). */
export function mergeCatalog(prusa30, prusa29, cr3d, others = []) {
  const norm = normName;
  const by29 = new Map(prusa29.map(p => [norm(p.model), p]));
  const have = new Set(prusa30.map(p => norm(p.model)));
  const enriched = prusa30.map(p => {
    const old = by29.get(norm(p.model));
    const nozzles = [...new Set([...(p.nozzles || []), ...(old?.nozzles || [])])].sort((a, b) => a - b);
    return {...p, nozzles};
  });
  const extra = prusa29.filter(p => !have.has(norm(p.model)));
  if (process.env.DBG) console.log([...have].join(','), '#', prusa29.map(p => norm(p.model)).join(','));
  const seen = new Set();
  return [...enriched, ...extra, ...cr3d, ...others].filter(p => !seen.has(p.id) && seen.add(p.id))
    .sort((a, b) => a.maker.localeCompare(b.maker) || a.model.localeCompare(b.model, 'de', {numeric: true}));
}

// ---------- CR-3D-Materialien ----------

/** SuperSlicer-Druckdruck-Vorgabe "0:4:0:0.3x0.05:0.4x0.05 …" -> Wert für die gegebene Düse (Zahl oder null). */
export function pressureAdvanceFor(rule, nozzle = 0.4) {
  const text = String(rule || '').trim();
  if (/^[\d.]+$/.test(text)) return Number(text);
  const pair = text.split(':').map(s => s.match(/^([\d.]+)x([\d.]+)$/)).filter(Boolean).find(m => Math.abs(Number(m[1]) - nozzle) < 1e-6);
  return pair ? Number(pair[2]) : null;
}

/** Nur Werte, die Simpliys Filamentbox kennt. Alles Übrige (Bezeichner, Bedingungen, SuperSlicer-Eigenheiten) entfällt. */
const DROP = new Set(['inherits', 'compatible_printers', 'compatible_printers_condition', 'compatible_prints', 'compatible_prints_condition', 'filament_settings_id', 'renamed_from', 'start_filament_gcode', 'end_filament_gcode']);

/** Wert nach Typ des Engine-Katalogs: Zahlen als Zahl, Schalter als true/false, "!"-Präfix (SuperSlicer) entfällt. */
export function typed(raw, type) {
  const text = String(raw).trim().replace(/^!/, '');
  if (type === 'Bool') return text === '1' || text === 'true';
  if (['Int', 'OptInt', 'Float', 'OptFloat'].includes(type) && /^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return text;
}

export function cr3dMaterials(catalogFilament) {
  const sections = parseIni(read('CR-3D-filaments.ini'));
  const known = new Map(catalogFilament.map(e => [e.key, e.type]));
  const materials = [];
  const dropped = new Map();
  for (const name of sections.keys()) {
    if (!name.startsWith('filament:') || name.includes('*')) continue;
    const values = resolve(sections, name);
    const settings = {};
    let pressure = null;
    for (const [key, raw] of Object.entries(values)) {
      if (DROP.has(key)) continue;
      if (key === 'filament_pressure_advance') { // SuperSlicer: Regel je Düse -> Simpliy: Wert je Düse, beim Laden gewählt
        pressure = Object.fromEntries(String(raw).split(':').map(s => s.match(/^([\d.]+)x([\d.]+)$/)).filter(Boolean).map(m => [m[1], Number(m[2])]));
        continue;
      }
      if (key === 'enable_pressure_advance') continue;
      if (!known.has(key)) { dropped.set(key, (dropped.get(key) || 0) + 1); continue; }
      settings[key] = typed(raw, known.get(key));
    }
    const display = name.slice('filament:'.length);
    const material = {id: `cr3d-${slug(display)}`, name: display, manufacturer: 'CR-3D', type: String(values.filament_type || '').split(/\s+/)[0] || '', colour: values.filament_colour || '', settings};
    if (values.enable_pressure_advance === '1' && pressure && Object.keys(pressure).length) material.pressureByNozzle = pressure;
    materials.push(material);
  }
  return {materials, dropped: Object.fromEntries(dropped)};
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('build-printer-catalog.mjs')) {
  const catalog = JSON.parse(fs.readFileSync(new URL('frontend/engine-catalog.json', root), 'utf8'));
  const filamentKeys = catalog.filter(e => e.box === 'filament');
  const orcaDir = new URL('orca/', sourceDir);
  const orcaKept = existing('printer-catalog.json').filter(p => ORCA_VENDORS.includes(p.maker));
  const ctx = {byKey: new Map(catalog.map(e => [e.key, e])), known: prusaScriptNames(catalog.map(e => e.key))};
  const others = fs.existsSync(orcaDir) ? ORCA_VENDORS.flatMap(vendor => orcaCatalog(orcaDir, vendor, ctx)) : orcaKept;
  // Prusa: Skripte und Maschinenwerte der Originalprofile (2.9) den Modellen der Engine 3.0 zuordnen
  const prusa30 = prusa30Catalog();
  if (has('PrusaResearch-2.9.4.ini')) attachPrusaIni(prusa30, parseIni(read('PrusaResearch-2.9.4.ini')), ctx.byKey);
  else for (const p of prusa30) { const old = existing('printer-catalog.json').find(e => e.id === p.id); if (old) Object.assign(p, {scripts: old.scripts, process: old.process, compat: old.compat, params: old.params}); }
  if (has('prusa3')) attachPrusa3(prusa30, sourceDir, ctx.byKey);
  const printers = mergeCatalog(prusa30, prusaCatalog(), cr3dCatalog(ctx), others);
  for (const p of printers) {
    // Profile ohne Herstellerskripte werden nicht als vollständig gemeldet
    if (!p.compat) p.compat = {level: 'eingeschraenkt', notes: ['Start- und Endcode des Herstellers sind für dieses Profil nicht übernommen (Standard der Engine).']};
  }
  fs.writeFileSync(new URL('frontend/printer-catalog.json', root), `${JSON.stringify(printers)}\n`);
  const {materials, dropped} = has('CR-3D-filaments.ini') ? cr3dMaterials(filamentKeys) : {materials: existing('cr3d-materials.json'), dropped: {}};
  fs.writeFileSync(new URL('frontend/cr3d-materials.json', root), `${JSON.stringify(materials)}\n`);
  const per = printers.reduce((m, p) => m.set(p.source, (m.get(p.source) || 0) + 1), new Map());
  console.log(`Drucker: ${printers.length}`, Object.fromEntries(per));
  console.log(`CR-3D-Materialien: ${materials.length}; verworfene Schlüssel:`, dropped);
}
