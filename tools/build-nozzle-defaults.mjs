// Herstellerwerte je Prusa-Drucker und Düse (Schichten, Breiten, Wände, Brücken, Geschwindigkeiten, Beschleunigung, Stützen, Einzug) aus dem Profilpaket einer installierten PrusaSlicer-2.9-Version.
// Je Düse gelten das Druckerprofil der Variante und dessen Standard-Druckprofil. Ergebnis: frontend/nozzle-defaults.json.
//   node tools/build-nozzle-defaults.mjs [<PrusaResearch.ini>]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {NOZZLE_KEYS, FROM_PRINT_PROFILE} from '../frontend/core/nozzle-sets.js';

const projekt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quelle = process.argv[2] || 'C:/Program Files/Prusa3D/PrusaSlicer/resources/profiles/PrusaResearch.ini';
const text = fs.readFileSync(quelle, 'utf8').replace(/\r/g, '');
const abschnitte = new Map();
let aktuell = null;
for (const zeile of text.split('\n')) {
  const kopf = /^\[([^\]]+)\]$/.exec(zeile);
  if (kopf) { aktuell = {}; abschnitte.set(kopf[1], aktuell); continue; }
  const paar = /^([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(zeile);
  if (aktuell && paar) aktuell[paar[1]] = paar[2].trim();
}
function aufgeloest(art, name, gesehen = new Set()) {
  const eigen = abschnitte.get(`${art}:${name}`);
  if (!eigen || gesehen.has(name)) return {};
  gesehen.add(name);
  const out = {};
  for (const eltern of String(eigen.inherits || '').split(';').map(s => s.trim()).filter(Boolean)) Object.assign(out, aufgeloest(art, eltern, new Set(gesehen)));
  return Object.assign(out, eigen);
}

// Modellnamen, die sich zwischen Katalog (3.0) und Profilpaket (2.9) unterscheiden
const ALIAS = {'Prusa CORE One & One+': 'COREONE', 'Prusa CORE One & One+ MMU3': 'COREONE', 'Prusa CORE One L & L+': 'COREONEL', 'Prusa CORE One L & L+ MMU3': 'COREONEL', 'Prusa XL+': 'XL', 'Prusa XL+ 2T': 'XL', 'Prusa XL+ 5T': 'XL', 'Prusa MK3.9': 'MK3.9'};
const norm = s => String(s).toLowerCase().replace(/&&/g, '&').replace(/^original /, '').replace(/^prusa /, '').replace(/^i3 /, '').replace(/\s+/g, ' ').trim();
const modelle = [...abschnitte].filter(([k]) => k.startsWith('printer_model:')).map(([k, v]) => ({id: k.slice(14), name: norm(v.name)}));
const drucker = [...abschnitte.keys()].filter(k => k.startsWith('printer:') && !k.includes('*')).map(k => ({name: k.slice(8), v: aufgeloest('printer', k.slice(8))}));
const katalog = JSON.parse(fs.readFileSync(path.join(projekt, 'frontend', 'printer-catalog.json'), 'utf8')).filter(e => /prusa/i.test(e.maker));
const schluessel = NOZZLE_KEYS;
const ergebnis = {}, ohne = [];
for (const e of katalog) {
  const modell = modelle.find(m => m.id === ALIAS[e.model]) || modelle.find(m => m.name === norm(e.model)) || modelle.find(m => m.name === norm(e.model.replace(/ MMU\S*$/, '')));
  if (!modell) { ohne.push(e.model); continue; }
  for (const size of [...new Set([...e.nozzles, 0.25, 0.4, 0.5, 0.6, 0.8])].sort()) {
    const kandidaten = drucker.filter(d => d.v.printer_model === modell.id && Number(d.v.printer_variant) === size && !/HF/.test(d.v.printer_variant));
    const d = kandidaten.sort((a, b) => a.name.length - b.name.length)[0];
    if (!d) continue;
    // Alte MK2-Profile nennen ihr Druckprofil ohne „@“
    const name = String(d.v.default_print_profile || '');
    const druck = aufgeloest('print', abschnitte.has(`print:${name}`) ? name : name.replace(/ (?=\d\.\d+ nozzle)/, ' @'));
    const werte = {};
    for (const k of schluessel) {
      const roh = FROM_PRINT_PROFILE.includes(k) ? druck[k] : d.v[k];
      if (roh === undefined || roh === '') continue;
      werte[k] = String(roh).split(',')[0].trim();
    }
    if (Object.keys(werte).length) (ergebnis[e.id] ??= {source: `PrusaSlicer-Profile (${modell.id})`, sizes: {}}).sizes[size] = werte;
  }
  if (!ergebnis[e.id]) ohne.push(e.model);
}
fs.writeFileSync(path.join(projekt, 'frontend', 'nozzle-defaults.json'), JSON.stringify(ergebnis));
console.log(`${Object.keys(ergebnis).length} Drucker mit Düsenwerten; ohne: ${ohne.join(', ') || '–'}`);
