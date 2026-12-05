// Korrigiert den Katalog der Orca-Herstellerprofile für die Prusa-Engine 3.0: Bei relativer Extrusion verlangt die Engine „G92 E0“ im layer_gcode
// (Fehler „Relative extruder addressing requires resetting the extruder position at each layer … Add "G92 E0" to layer_gcode“).
// Orca setzt die E-Position selbst zurück oder verlangt es nur im before_layer_gcode; 102 Profile hatten „G92 E0“ nur dort und ließen sich nicht slicen
// (gemessen mit tools/bambu-slice-matrix.mjs --erste-schicht). Hier wird „G92 E0“ am Ende des layer_gcode ergänzt: gleiche Wirkung (die E-Position wird je
// Schicht zurückgesetzt), das Original im before_layer_gcode bleibt. Aufruf: node tools/fix-e-reset.mjs [--schreiben]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'frontend/printer-catalog.json');
const catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
const code = text => String(text || '').split('\n').map(l => l.split(';')[0]).join('\n');
const fromVendor = e => Boolean(e.variant); // nur die Bambu-Ports
let fixed = 0;
for (const entry of catalog) {
  if (!fromVendor(entry) || entry.params?.use_relative_e_distances !== true || !entry.scripts) continue;
  if (/G92\s+E0/i.test(`${code(entry.scripts.before_layer_gcode)}\n${code(entry.scripts.layer_gcode)}`)) continue;
  const layer = String(entry.scripts.layer_gcode || '');
  entry.scripts.layer_gcode = `${layer}${layer && !layer.endsWith('\n') ? '\n' : ''}G92 E0`;
  for (const variant of Object.values(entry.nozzleVariants || {})) if (variant.scripts?.layer_gcode !== undefined && !/G92\s+E0/i.test(code(variant.scripts.layer_gcode))) variant.scripts.layer_gcode += '\nG92 E0';
  fixed++;
}
console.log(`${fixed} Profile korrigiert (relative Extrusion, „G92 E0“ fehlte im layer_gcode)`);
if (process.argv.includes('--schreiben')) {
  const backup = file + '.e-reset-' + Date.now() + '.bak';
  fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(file + '.tmp', JSON.stringify(catalog) + '\n');
  fs.renameSync(file + '.tmp', file);
  console.log('Geschrieben. Sicherung:', backup);
}
