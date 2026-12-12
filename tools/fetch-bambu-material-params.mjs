// Ergänzt die Bambu-Materialien in frontend/cr3d-materials.json um Originalparameter, die Bambus Start-/Schicht-/Endcode braucht
// (Verglasungstemperatur, Kammertemperatur, Zusatzlüfter, Spülwerte, Filament-Kennung) samt druckerspezifischen Abweichungen.
// Quelle: offizielle Bambu-Studio-Profile (festgelegter Stand), Vererbung (inherits) und Vorlagen (include) vollständig aufgelöst.
// Es wird nichts geraten: fehlt ein Wert im Original, bleibt das Feld leer. Aufruf: node tools/fetch-bambu-material-params.mjs [--schreiben]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHA = '23a33758933e712c6041e1f8f135f7d6b50004aa';
const base = `https://raw.githubusercontent.com/bambulab/BambuStudio/${SHA}/resources/profiles/`;
const KEYS = ['temperature_vitrification', 'chamber_temperatures', 'additional_cooling_fan_speed', 'optional_cooling_fan_speed', 'additional_fan_full_speed_layer',
  'close_additional_fan_first_x_layers', 'first_x_layer_fan_speed', 'nozzle_temperature_range_high', 'nozzle_temperature_range_low', 'filament_flush_temp',
  'filament_flush_volumetric_speed', 'filament_max_volumetric_speed', 'activate_air_filtration', 'during_print_exhaust_fan_speed', 'complete_print_exhaust_fan_speed', 'filament_cooling_before_tower',
  'cool_plate_temp', 'cool_plate_temp_initial_layer', 'eng_plate_temp', 'eng_plate_temp_initial_layer', 'hot_plate_temp', 'hot_plate_temp_initial_layer',
  'textured_plate_temp', 'textured_plate_temp_initial_layer', 'supertack_plate_temp', 'supertack_plate_temp_initial_layer'];

const cache = new Map();
async function get(rel) {
  if (!cache.has(rel)) cache.set(rel, (async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await fetch(base + rel.split('/').map(encodeURIComponent).join('/'));
      if (r.ok) return r.json();
      if (r.status === 404) throw Error(`404: ${rel}`);
      await new Promise(ok => setTimeout(ok, 500 * (attempt + 1)));
    }
    throw Error(`Abruf fehlgeschlagen: ${rel}`);
  })());
  return cache.get(rel);
}
const index = await get('BBL.json');
const listed = new Map(index.filament_list.map(f => [f.name, f.sub_path]));
async function resolve(name, seen = new Set()) {
  if (seen.has(name)) throw Error('Zyklische Vererbung: ' + name);
  if (!listed.has(name)) throw Error('Fehlender Originaleintrag: ' + name);
  const own = await get('BBL/' + listed.get(name));
  const next = new Set([...seen, name]);
  let result = own.inherits ? await resolve(own.inherits, next) : {};
  for (const inc of own.include || []) result = {...result, ...await resolve(inc, next)};
  return {...result, ...own};
}
const first = v => (Array.isArray(v) ? v[0] : v);
const num = v => { const n = Number(String(first(v)).replace('%', '')); return Number.isFinite(n) ? n : undefined; };
const pick = values => Object.fromEntries(KEYS.filter(k => values[k] !== undefined).map(k => [k, num(values[k])]).filter(([, v]) => v !== undefined));

const file = path.join(root, 'frontend/cr3d-materials.json');
const materials = JSON.parse(fs.readFileSync(file, 'utf8'));
const report = [];
const jobs = materials.filter(m => String(m.id).startsWith('bambu-'));
let next = 0;
async function worker() {
  for (let m; (m = jobs[next++]);) {
    const baseName = `${m.name.replace(/^Bambu /, 'Bambu ')} @base`;
    try {
      const values = await resolve(baseName);
      const entry = {source: `${baseName} (${SHA.slice(0, 7)})`, filament_id: values.filament_id ?? values.setting_id ?? null, values: pick(values), byPrinter: {}};
      // Druckerspezifische Profile „<Name> @BBL <Modell>“ (0,4-mm-Düse): nur abweichende Werte speichern
      const variants = [...listed.keys()].filter(n => n.startsWith(`${m.name} @BBL `));
      for (const name of variants) {
        try {
          const resolved = await resolve(name);
          const printer = first(resolved.compatible_printers || []);
          const found = String(printer || '').match(/^Bambu Lab (.+?) (0\.\d) nozzle$/);
          if (!found) continue;
          const model = found[2] === '0.4' ? found[1] : `${found[1]} ${found[2]}`; // 0,4 mm: nur der Modellname, andere Düsen: „Modell 0.2“
          const diff = Object.fromEntries(Object.entries(pick(resolved)).filter(([k, v]) => entry.values[k] !== v));
          if (Object.keys(diff).length) entry.byPrinter[model] = diff;
        } catch (e) { report.push(`${name}: ${e.message}`); }
      }
      m.vendor = entry;
    } catch (e) { report.push(`${m.name}: ${e.message}`); }
  }
}
await Promise.all(Array.from({length: 6}, worker));
const done = jobs.filter(m => m.vendor).length;
console.log(`${done}/${jobs.length} Bambu-Materialien mit Originalparametern; Probleme: ${report.length}`);
for (const line of report.slice(0, 20)) console.log(' -', line);
if (process.argv.includes('--schreiben')) {
  const backup = file + '.bambu-parameter-' + Date.now() + '.bak';
  fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(file + '.tmp', JSON.stringify(materials) + '\n');
  fs.renameSync(file + '.tmp', file);
  console.log('Geschrieben. Sicherung:', backup);
}
