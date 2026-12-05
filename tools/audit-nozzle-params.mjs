// Welche Parameter unterscheiden sich im PrusaSlicer-Profilpaket je Düse (0,25 / 0,4 / 0,6 / 0,8) beim selben Drucker – und welche davon
// fehlen noch in der festen Düsenliste? Verglichen werden Druckerprofil der Variante und dessen Standard-Druckprofil.
//   node tools/audit-nozzle-params.mjs [<PrusaResearch.ini>]
import fs from 'node:fs';
import {NOZZLE_KEYS} from '../frontend/core/nozzle-sets.js';

const text = fs.readFileSync(process.argv[2] || 'C:/Program Files/Prusa3D/PrusaSlicer/resources/profiles/PrusaResearch.ini', 'utf8').replace(/\r/g, '');
const S = new Map();
let now;
for (const line of text.split('\n')) {
  let m = /^\[([^\]]+)\]$/.exec(line);
  if (m) { now = {}; S.set(m[1], now); continue; }
  m = /^([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(line);
  if (now && m) now[m[1]] = m[2].trim();
}
const resolve = (kind, name, seen = new Set()) => {
  const own = S.get(`${kind}:${name}`);
  if (!own || seen.has(name)) return {};
  seen.add(name);
  const out = {};
  for (const p of String(own.inherits || '').split(';').map(s => s.trim()).filter(Boolean)) Object.assign(out, resolve(kind, p, new Set(seen)));
  return Object.assign(out, own);
};
const IGNORE = /gcode$|^inherits$|condition|notes|^printer_(model|variant|settings_id)|^default_|^renamed|^compatible|thumbnails|^nozzle_diameter$|^output_filename/;
const printers = [...S.keys()].filter(k => k.startsWith('printer:') && !k.includes('*')).map(k => resolve('printer', k.slice(8)));
const found = new Map();
let models = 0;
for (const model of ['MK3S', 'MK3', 'MK2.5S', 'MINI', 'MK3.5', 'MK3.9S', 'MK4S', 'COREONE', 'COREONEL', 'XL']) {
  const sets = [0.25, 0.4, 0.6, 0.8].map(size => {
    const p = printers.filter(v => v.printer_model === model && Number(v.printer_variant) === size).at(0);
    if (!p) return null;
    const name = String(p.default_print_profile || '');
    return {...resolve('print', S.has(`print:${name}`) ? name : name.replace(/ (?=\d\.\d+ nozzle)/, ' @')), ...p};
  }).filter(Boolean);
  if (sets.length < 2) continue;
  models++;
  for (const key of new Set(sets.flatMap(Object.keys))) {
    if (IGNORE.test(key)) continue;
    const values = sets.map(s => s[key] ?? '');
    if (new Set(values).size > 1) {
      const entry = found.get(key) || {models: 0, example: ''};
      entry.models++;
      entry.example ||= `${model}: ${values.join(' | ')}`;
      found.set(key, entry);
    }
  }
}
console.log(`${models} Modelle verglichen`);
for (const [key, e] of [...found].sort((a, b) => b[1].models - a[1].models)) console.log(`${NOZZLE_KEYS.includes(key) ? 'enthalten' : 'FEHLT    '} ${String(e.models).padStart(2)} ${key.padEnd(44)} ${e.example.slice(0, 110)}`);
