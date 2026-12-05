// Überträgt Start-/End-/Schicht-G-Code der Bambu-Lab-Herstellerprofile (Audit-Ergebnis von audit-originals.mjs) in den Druckerkatalog.
// Die Firmwarebefehle (M620, M621, M622, M1002, G29.x, M970 ...) laufen am Drucker und gehen unverändert durch; die Slicer-Variablen werden
// auf Prusa-Entsprechungen abgebildet. Nur Ein-Düsen-/Ein-Werkzeug-Betrieb. Ein Skript wird nur übernommen, wenn danach keine Variable
// übrig bleibt, die die Engine nicht kennt. Aufruf: node tools/port-bambu-scripts.mjs AUDIT.json [--schreiben]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {translateOrcaScript, prusaScriptNames} from './build-printer-catalog.mjs';
// Druckplatten der Bambu-Drucker (Namen wie in Bambu Studio); Vorbelegung der Plattenliste im Druckerprofil
const BAMBU_PLATES = ['Cool Plate', 'Engineering Plate', 'High Temp Plate', 'Textured PEI Plate', 'Supertack Plate'];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [auditFile, flag] = process.argv.slice(2);
if (!auditFile) { console.error('Aufruf: node tools/port-bambu-scripts.mjs AUDIT.json [--schreiben]'); process.exit(2); }
const audit = JSON.parse(fs.readFileSync(auditFile, 'utf8'));
const specs = JSON.parse(fs.readFileSync(path.join(root, 'frontend/engine-catalog.json'), 'utf8'));
const known = prusaScriptNames(specs.map(s => s.key));
const catalogFile = path.join(root, 'frontend/printer-catalog.json');
const catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));

// Ein Werkzeug, eine Düse: Variablen der Mehrfach-Hotend-/AMS-Logik bekommen die Einwert-Entsprechung.
const SINGLE = {
  filament_ids: '0', initial_filament_id: '0', initial_nozzle_id: '0', initial_no_support_filament_id: '0', initial_no_support_hotend: '0',
  initial_no_support_nozzle_id: '0', first_non_support_filaments: '0', first_non_support_hotend: '0', first_filaments: '0',
  has_tpu_in_first_layer: '(filament_type[initial_extruder]=="TPU")', max_print_z: 'max_print_height',
  long_retraction_when_ec: '0', retraction_distance_when_ec: '0', hold_chamber_temp_for_flat_print: '(0==1)',
  nozzle_diameter_at_nozzle_id: 'nozzle_diameter[0]', fins_extrude_safe_temp: '0', cooling_filter_enabled: '(0==1)', scan_first_layer: '(0==1)',
  is_all_bbl_filament: '(filament_vendor[initial_extruder]=="Bambu Lab")', spiral_mode: 'spiral_vase', first_layer_center_no_wipe_tower: '(0==1)',
  current_nozzle_id: '0', wipe_tower_center_pos_valid: '(0==1)', wipe_tower_center_pos_x: '0', wipe_tower_center_pos_y: '0', curr_y_acceleration_limit: '0',
};
// Markierungen, die frontend/core/orca-variables.js beim Erzeugen des Auftrags aus Material und Prozess berechnet.
const RESOLVED = new Set(['temperature_vitrification', 'nozzle_temperature_range_high', 'additional_cooling_fan_speed', 'min_vitrification_temperature', 'outer_wall_volumetric_speed']);
// Variablen, die frontend/core/material-variables.js beim Erzeugen des Auftrags aus den einstellbaren Materialwerten berechnet.
const BAMBU_INDEXED = ['flush_volumetric_speeds', 'flush_temperatures', 'chamber_temperatures', 'close_additional_fan_first_x_layers', 'first_x_layer_fan_speed', 'additional_fan_full_speed_layer', 'optional_cooling_fan_speed'];
const BAMBU_PLAIN = ['overall_chamber_temperature', 'chamber_temperature', 'max_additional_fan'];
const BAMBU_NAMES = new Set([...BAMBU_INDEXED, ...BAMBU_PLAIN, 'plate_is', 'plate_isnot']);
function bambuMarkers(text) {
  let out = text.replaceAll('current_filament_id', 'current_extruder');
  for (const name of BAMBU_INDEXED) out = out.replace(new RegExp(`(?<![A-Za-z0-9_.@:])${name}\\[([^\\]]*)\\]`, 'g'), (_, expr) => `@mat:${name}[${expr}]@`);
  // Platzhalter in eckigen Klammern (M141 S[chamber_temperature]) werden zum Wert selbst
  for (const name of BAMBU_PLAIN) out = out.replaceAll(`[${name}]`, `@mat:${name}@`);
  for (const name of BAMBU_PLAIN) out = out.replace(new RegExp(`(?<![A-Za-z0-9_.@:])${name}(?![A-Za-z0-9_\\[@])`, 'g'), `@mat:${name}@`);
  return out;
}
// Platzhalter außerhalb von { }: [name] gibt bei Prusa den Wert aus; unbekannte Namen brechen den Export. Einwert-Entsprechung einsetzen.
const bare = (text, map) => {
  let out = text;
  for (const [name, value] of Object.entries(map)) if (/^\d+$/.test(value)) out = out.replace(new RegExp(`\\[${name}\\]`, 'g'), value);
  return out;
};
const sub = (text, map) => text.replace(/\{[^{}]*\}|[^{}]+|[{}]/g, block => {
  if (!block.startsWith('{') || block.length < 2) return bare(block, map);
  let out = block;
  // Als Index eines Vektors darf kein geklammerter Ausdruck stehen: [(0)] ist ungültig, [0] gültig
  for (const [name, value] of Object.entries(map)) if (/^\d+$/.test(value)) out = out.replace(new RegExp(`\\[${name}\\]`, 'g'), `[${value}]`);
  for (const [name, value] of Object.entries(map)) {
    out = out.replace(new RegExp(`(?<![A-Za-z0-9_.])${name}(\\[[^\\]]*\\])?(?![A-Za-z0-9_])`, 'g'), `(${value})`);
  }
  return out;
});

// Einlaufstreifen: Bambu-Originalzeilen durch eine gewöhnliche Prusa-Linie ersetzen (Länge aus dem Druckbett, Menge aus Düse und Schichthöhe).
const PRIME = [
  ';===== Einlauflinie (Prusa-Art) =====',
  'G90', 'M83',
  'G1 X{print_bed_min[0]+10} Y{print_bed_min[1]+1} Z0.8 F18000 ; Startposition',
  'M109 S[first_layer_temperature] ; Düse auf Drucktemperatur',
  'G92 E0',
  'G1 Z[first_layer_height] F600',
  'G1 E2 F300 ; Druckaufbau',
  'G1 X{print_bed_max[0]-10} E{(print_bed_max[0]-print_bed_min[0]-20)*nozzle_diameter[0]*1.25*first_layer_height/(3.14159265*filament_diameter[0]*filament_diameter[0]/4)} F{min(filament_max_volumetric_speed[initial_extruder],12)/(nozzle_diameter[0]*1.25*first_layer_height)*60}',
  'G1 Y{print_bed_min[1]+3} E0.4 F1000',
  'G1 X{print_bed_min[0]+10} E{(print_bed_max[0]-print_bed_min[0]-20)*nozzle_diameter[0]*1.25*first_layer_height/(3.14159265*filament_diameter[0]*filament_diameter[0]/4)} F{min(filament_max_volumetric_speed[initial_extruder],12)/(nozzle_diameter[0]*1.25*first_layer_height)*60}',
  'G92 E0', 'G1 E-0.8 F1800 ; Rückzug', 'G1 Z2 F600', 'M400',
].join('\n') + '\n';
const LOAD_LINE = /;=+ nozzle load line =+[\s\S]*?(?=;=+ n?oo?zzle load line end|;=+ for Textured PEI Plate|;=+ ?draw extrinsic|;=+ ?turn off light)/i;

// Einzeldüsen-Drucker ohne Hotend-Verwaltung (alle Originalprofile: nozzle_diameter 1, extruder_max_nozzle_count 1, handle_hotend_as_extruder 0).
// P3C/H3C (Hotend-Rack, handle_hotend_as_extruder 1) und H2D/H2D Pro/H2C/X2D (zwei Hotends) sind bewusst ausgenommen.
const SINGLE_NOZZLE = new Set(['x1', 'x1-carbon', 'x1e', 'p1p', 'p1s', 'a1', 'a1-mini', 'a2l', 'p2s', 'h2s'].map(m => `bambu-${m}-04-preview`));
const boxOf = points => { const p = points.map(s => String(s).trim().split('x').map(Number)); return [Math.min(...p.map(v => v[0])), Math.min(...p.map(v => v[1])), Math.max(...p.map(v => v[0])), Math.max(...p.map(v => v[1]))]; };
/** Skripte eines Original-Druckerprofils (eine Düsengröße) in Prusa-Syntax übertragen. @returns {{scripts: object, problems: string[]}} */
function portReport(report, label) {
  const scripts = {}; const problems = [];
  for (const key of ['start_gcode', 'end_gcode', 'layer_gcode', 'pause_print_gcode']) {
    const raw = report.scripts[key]?.original;
    if (raw === undefined) continue;
    // Druckplatten-Vergleiche bleiben Markierungen, die erst beim Auftrag mit der gewählten Platte aufgelöst werden
    const plated = String(raw).replace(/curr_bed_type\s*==\s*"([^"]*)"/g, (_, n) => `@mat:plate_is[${n}]@`).replace(/curr_bed_type\s*!=\s*"([^"]*)"/g, (_, n) => `@mat:plate_isnot[${n}]@`);
    const first = translateOrcaScript(sub(plated, {}), known, {printerName: label});
    let text = sub(bambuMarkers(first.text), SINGLE);
    // layer_num: Bambu/Orca und die Engine zählen je Skriptfeld gleich (0-basiert, in der Engine gemessen, siehe docs/BAMBU.md): keine Umrechnung nötig
    // Beschleunigungen sind bei Prusa Einzelwerte (kein Vektor je Extruder).
    text = text.replace(/\b(default_acceleration|external_perimeter_acceleration|first_layer_acceleration)\[\d+\]/g, '$1');
    // Außenwand-Beschleunigung ist bei Prusa Float-oder-Prozent und lässt sich nicht vergleichen: Grundbeschleunigung verwenden.
    // (Auch default_acceleration lässt sich in der Bedingung nicht vergleichen.) Die Engine setzt die Beschleunigung der ersten Schicht selbst.
    text = text.replace(/[ \t]*\{if default_acceleration > 0\}\s*\{if external_perimeter_acceleration > 0\}\s*M204 S\[external_perimeter_acceleration\]\s*\{else\}\s*M204 S\[default_acceleration\]\s*\{endif\}\s*\{endif\}[ \t]*\r?\n?/g, '');
    text = text.replace(/\{-(retract_length\[[^\]]*\])\}/g, '{0-$1}');
    if (key === 'start_gcode' && LOAD_LINE.test(text)) text = text.replace(LOAD_LINE, PRIME);
    const left = translateOrcaScript(text.replace(/@mat:[^@]*@/g, '0'), known, {printerName: label}).unknown.filter(u => !(u in SINGLE) && !RESOLVED.has(u) && !BAMBU_NAMES.has(u) && u !== 'bambu');
    for (const m of text.matchAll(/@orca:([a-z_]+)/g)) if (!RESOLVED.has(m[1])) left.push('@orca:' + m[1]);
    if (left.length) problems.push(`${key}: ${[...new Set(left)].join(', ')}`);
    scripts[key] = text;
  }
  return {scripts, problems};
}
const NOZZLE_SIZES = ['0.2', '0.6', '0.8'];
const reportFor = (label, size) => audit.reports.find(r => r.name === `Bambu Lab ${label} ${size} nozzle`);
const diffObject = (now, base, skip = []) => Object.fromEntries(Object.entries(now || {}).filter(([k, v]) => !skip.includes(k) && JSON.stringify(v) !== JSON.stringify((base || {})[k])));
const result = [];
for (const entry of catalog.filter(e => SINGLE_NOZZLE.has(e.id))) {
  const label = entry.model.replace(/ \(0\.4.*$/, '');
  const report = reportFor(label, '0.4');
  if (!report || report.error) { result.push({id: entry.id, ok: false, why: 'kein Audit'}); continue; }
  const base = portReport(report, label);
  // Weitere Düsen aus den Originalprofilen: nur Abweichungen vom 0,4-mm-Profil (Skripte, Maschinenwerte, Prozess-Vorgaben)
  const nozzleVariants = {}; const nozzleProblems = [];
  for (const size of NOZZLE_SIZES) {
    const r = reportFor(label, size);
    if (!r || r.error) continue;
    const ported = portReport(r, label);
    if (ported.problems.length) { nozzleProblems.push(`${size}: ${ported.problems.join(' | ')}`); continue; }
    const variant = {};
    const scripts = diffObject(ported.scripts, base.scripts); if (Object.keys(scripts).length) variant.scripts = scripts;
    const params = diffObject(r.printer, report.printer, ['nozzle_diameter']); if (Object.keys(params).length) variant.params = params;
    const process = diffObject(r.process, report.process); if (Object.keys(process).length) variant.process = process;
    nozzleVariants[size] = variant;
  }
  const excluded = report.source.bed_exclude_area?.length ? [boxOf(report.source.bed_exclude_area)] : [];
  result.push({id: entry.id, ok: base.problems.length === 0, why: [...base.problems, ...nozzleProblems].join(' | '), scripts: base.scripts, excluded, bambuModel: label, nozzleVariants});
}
for (const r of result) console.log(r.ok ? 'OK   ' : 'OFFEN', r.id, r.why || '');
if (flag === '--schreiben') {
  const backup = catalogFile + '.bambu-skripte-' + Date.now() + '.bak';
  fs.copyFileSync(catalogFile, backup, fs.constants.COPYFILE_EXCL);
  for (const r of result.filter(x => x.ok)) {
    const e = catalog.find(c => c.id === r.id);
    e.scripts = {...e.scripts, ...r.scripts, template_custom_gcode: e.scripts?.template_custom_gcode ?? ''};
    e.flavor = 'marlin2';
    e.variant = r.bambuModel;
    delete e.bambuModel;
    e.plates = BAMBU_PLATES;
    e.nozzles = [0.2, 0.4, 0.6, 0.8].filter(n => n === 0.4 || r.nozzleVariants[n.toFixed(1)]);
    if (Object.keys(r.nozzleVariants).length) e.nozzleVariants = r.nozzleVariants; else delete e.nozzleVariants;
    if (r.excluded.length) e.exclude = r.excluded; else delete e.exclude;
    e.model = e.model.replace(' – nur Vorschau', ' – G-Code ungetestet');
    e.compat = {level: 'eingeschraenkt', notes: [
      'Start-, End- und Schicht-G-Code aus dem Bambu-Originalprofil übernommen (Firmwarebefehle unverändert, Slicer-Variablen auf Prusa-Werte abgebildet). Nicht an einem echten Drucker getestet.',
      'Nur ein Werkzeug und eine Düse je Drucker. AMS, Mehrfarbdruck und Düsenwechsel sind nicht abgebildet.',
      'Die Düsenreinigung an der Bürste bzw. Wischfläche entspricht dem Original. Die Einlauflinie ist eine gewöhnliche Prusa-Linie.',
      'Bambu-Netzwerk ist nicht angebunden: Datei per SD-Karte oder Bambu-Software übertragen. Den ersten Druck beaufsichtigen.',
      r.excluded.length ? `Sperrfläche des Originalprofils (X ${r.excluded[0][0]}–${r.excluded[0][2]}, Y ${r.excluded[0][1]}–${r.excluded[0][3]} mm), im Druckerprofil änderbar: Modelle dort werden gemeldet und nicht exportiert.` : 'Das Originalprofil hat keine Sperrflächen.',
      'Düsen 0,2 / 0,6 / 0,8 mm: Skripte und Maschinenwerte aus den Originalprofilen, Slicing mit der Engine geprüft. Druckplatte im Druckerprofil wählen; Materialwerte (Kammer, Lüfter, Spülen) stehen in der Materialbibliothek unter Herstellerwerten.']};
  }
  fs.writeFileSync(catalogFile + '.tmp', JSON.stringify(catalog) + '\n'); fs.renameSync(catalogFile + '.tmp', catalogFile);
  console.log('Geschrieben. Sicherung:', backup);
}
