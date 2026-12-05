// Zählt zu jedem der 30 Druckerprofile die passenden Druck- und Filamentprofile (PrusaSlicer-2.9-Konsole, Wegwerfordner).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ABLAGE, abfrage, schreibeDatenordner} from './prusa29-profile.mjs';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'p29-'));
schreibeDatenordner(temp);
const modelle = abfrage(temp, '--query-printer-models').printer_models;
const druck = new Set(), filament = new Set(), zeilen = [];
for (const m of modelle) for (const v of m.variants) for (const p of v.printer_profiles) {
  const r = abfrage(temp, '--query-print-filament-profiles', '--printer-profile', p.name);
  const liste = r.print_profiles || [];
  for (const d of liste) { druck.add(d.name); for (const f of d.filament_profiles || []) filament.add(typeof f === 'string' ? f : f.name); }
  zeilen.push({drucker: p.name, duese: v.name, druckprofile: liste.length});
}
const ergebnis = {drucker: modelle.length, druckerprofile: zeilen.length, druckprofile: druck.size, filamentprofile: filament.size, je: zeilen};
fs.writeFileSync(path.join(ABLAGE, 'prusa29-zahlen.json'), JSON.stringify(ergebnis, null, 1));
console.log(JSON.stringify(ergebnis));
fs.rmSync(temp, {recursive: true, force: true});
