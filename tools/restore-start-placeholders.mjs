// Skripte in die Drucker übernehmen (dieselbe Logik wie in der Druckerverwaltung: „Skripte aus Prozessen und Materialien in die Drucker übernehmen“).
// Aufruf: node tools/restore-start-placeholders.mjs [Arbeitsbereich.json] [--schreiben]   (ohne --schreiben nur Anzeige; Simpliy muss beendet sein)
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {moveScriptsToPrinters} from '../frontend/core/printer-scripts.js';

const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const file = args[0] || path.join(process.env.APPDATA || '', 'SimpliySlicing', 'workspace.json');
const write = process.argv.includes('--schreiben');
if (write && process.platform === 'win32' && /simpliy-slicing/i.test(spawnSync('tasklist', ['/FI', 'IMAGENAME eq simpliy-slicing.exe'], {encoding: 'utf8'}).stdout || '')) {
  console.error('Simpliy läuft noch. Bitte beenden (es würde die Änderung beim Speichern überschreiben) und erneut starten.');
  process.exit(2);
}
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const catalog = JSON.parse(fs.readFileSync(new URL('../frontend/engine-catalog.json', import.meta.url), 'utf8'));
const boxes = new Map((Array.isArray(catalog) ? catalog : Object.values(catalog)).map(s => [s.key, s.box]));
const report = moveScriptsToPrinters(state, {isPrinterKey: key => boxes.get(key) === 'printer' || key === 'nozzle_diameter'});
for (const line of report.moved) console.log('übernommen:', line);
for (const line of report.conflicts) console.log('abweichend:', line);
for (const printer of state.printers) {
  if (report.moved.some(m => m.startsWith(`${printer.name}: start_gcode`))) console.log(`\n${printer.name}: start_gcode =\n${String(printer.settings.start_gcode).slice(0, 400)}`);
}
console.log(`\n${report.moved.length} Skripte in Drucker, ${report.cleared} Einträge aus Prozessen/Materialien entfernt (${report.materials} Materialien) ${write ? '– geschrieben.' : '– nur Anzeige (mit --schreiben übernehmen).'}`);
if (write && report.moved.length + report.cleared) {
  const backup = `${file}.vor-druckerskripte-${Date.now()}.bak`;
  fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
  fs.renameSync(`${file}.tmp`, file);
  console.log('Sicherung:', backup);
}
