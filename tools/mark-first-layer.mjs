// Kennzeichnet im Druckerkatalog die Profile, deren Schichtcode der ersten Schicht nachgebildet werden muss: alle Bambu-/Orca-Originalprofile
// mit Inhalt in before_layer_gcode oder layer_gcode (die Hersteller rufen beide Felder auch für die erste Schicht auf, die Engine erst ab der zweiten).
// Prusa-eigene Profile (Quelle „Prusa …“) bleiben unberührt. Aufruf: node tools/mark-first-layer.mjs [--schreiben]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {FIRST_LAYER_FIELDS} from '../frontend/core/first-layer.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'frontend/printer-catalog.json');
const catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
const fromVendor = e => Boolean(e.variant) || /Originalprofil/.test(e.source || ''); // portierte Bambu-Profile und Orca-Herstellerprofile
const counts = {};
let marked = 0;
for (const entry of catalog) {
  const fields = fromVendor(entry) ? FIRST_LAYER_FIELDS.filter(f => String(entry.scripts?.[f] || '').trim()) : [];
  if (fields.length) { entry.firstLayerScripts = fields; marked++; counts[entry.maker] = (counts[entry.maker] || 0) + 1; } else delete entry.firstLayerScripts;
}
console.log(`${marked} Profile gekennzeichnet:`, counts);
if (process.argv.includes('--schreiben')) {
  const backup = file + '.erste-schicht-' + Date.now() + '.bak';
  fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(file + '.tmp', JSON.stringify(catalog) + '\n');
  fs.renameSync(file + '.tmp', file);
  console.log('Geschrieben. Sicherung:', backup);
}
