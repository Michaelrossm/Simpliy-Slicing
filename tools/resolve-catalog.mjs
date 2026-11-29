// Für Tests: Orca-Markierungen im Druckerkatalog mit Beispieldaten auflösen (Material PLA, Außenwand 45 mm/s, Schicht 0,2 mm).
// Aufruf: node tools/resolve-catalog.mjs <Ausgabedatei.json>
import fs from 'node:fs';
import {resolveOrcaTokens} from '../frontend/core/orca-variables.js';

const out = process.argv[2];
if (!out) { console.error('Aufruf: node tools/resolve-catalog.mjs <Ausgabedatei.json>'); process.exit(1); }
const catalog = JSON.parse(fs.readFileSync(new URL('../frontend/printer-catalog.json', import.meta.url), 'utf8'));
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
