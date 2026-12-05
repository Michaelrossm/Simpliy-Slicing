// Für Tests: Orca-Markierungen im Druckerkatalog mit Beispieldaten auflösen (Material PLA, Außenwand 45 mm/s, Schicht 0,2 mm).
// Aufruf: node tools/resolve-catalog.mjs <Ausgabedatei.json> [--nur-voll]
// --nur-voll: lässt die „eingeschränkten“ Profile (Bambu-Vorschau) weg; sie brauchen den vollständigen Auflösungsweg der App und werden
//             durch tools/bambu-slice-matrix.mjs (Test vendor_scripts_real_engine) geprüft.
import fs from 'node:fs';
import {resolveOrcaTokens} from '../frontend/core/orca-variables.js';

const out = process.argv[2];
if (!out) { console.error('Aufruf: node tools/resolve-catalog.mjs <Ausgabedatei.json>'); process.exit(1); }
let catalog = JSON.parse(fs.readFileSync(new URL('../frontend/printer-catalog.json', import.meta.url), 'utf8'));
if (process.argv.includes('--nur-voll')) catalog = catalog.filter(e => e.compat?.level !== 'eingeschraenkt');
const values = {external_perimeter_speed: 45, layer_height: 0.2, nozzle_diameter: 0.4, filament_max_volumetric_speed: 12};
const problems = [];
for (const entry of catalog) {
  const materials = Array.from({length: entry.tools || 1}, () => ({type: 'PLA'}));
  for (const [key, text] of Object.entries(entry.scripts || {})) {
    const done = resolveOrcaTokens(text, {materials, values});
    entry.scripts[key] = done.text;
    problems.push(...done.problems.map(p => `${entry.id}.${key}: ${p}`));
  }
}
fs.writeFileSync(out, JSON.stringify(catalog));
console.log(`aufgelöst: ${catalog.length} Drucker, ${problems.length} Probleme`);
for (const p of problems) console.log(p);
