// Vergleichsprofile für PrusaSlicer 2.9: 10 Drucker mit je 3 Düsen in einem eigenen Datenordner (der echte Prusa-Ordner bleibt unberührt).
// Die Einrichtung bleibt im Projekt (videos/vergleich-profile/prusa29), benutzt wird immer eine Wegwerfkopie im Temp-Ordner.
//   node tools/video/vergleich/prusa29-profile.mjs        erzeugt die Einrichtung und zählt die Profile mit der Konsolenversion
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const projekt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const PRUSA = 'C:/Program Files/Prusa3D/PrusaSlicer';
export const ABLAGE = path.join(projekt, 'videos', 'vergleich-profile');
export const DUESEN = ['0.25', '0.4', '0.6'];
/** [Kennung in PrusaSlicer 2.9, Modell im Simpliy-Katalog]; alle mit den Düsen 0,25 / 0,4 / 0,6 in beiden Programmen */
export const DRUCKER = [['COREONE', 'Prusa CORE One & One+'], ['COREONEL', 'Prusa CORE One L & L+'], ['MK4S', 'Prusa MK4S'], ['MK3.9S', 'Prusa MK3.9S'], ['MK3.5', 'Prusa MK3.5 & MK3.5S'],
  ['MK3S', 'Prusa MK3S & MK3S+'], ['MK3', 'Prusa MK3'], ['MK2.5S', 'Prusa MK2.5S'], ['MK2.5', 'Prusa MK2.5'], ['MINI', 'Prusa MINI & MINI+']];

export function schreibeDatenordner(ziel) {
  fs.mkdirSync(path.join(ziel, 'vendor'), {recursive: true});
  for (const f of ['PrusaResearch.ini', 'PrusaResearch.idx']) fs.copyFileSync(path.join(PRUSA, 'resources', 'profiles', f), path.join(ziel, 'vendor', f));
  const kopf = ['background_processing = 0', 'language = de_DE', 'notify_release = none', 'preset_update = 0', 'show_hints = 0', 'show_splash_screen = 0',
    'single_instance = 0', 'version = 2.9.6', 'version_check = 0', 'view_mode = expert', 'downloader_url_registered = 0', 'dark_color_mode = 1', 'show_incompatible_presets = 0', 'version_system_info_sent = 2.9.6'];
  fs.writeFileSync(path.join(ziel, 'PrusaSlicer.ini'), [...kopf, '', '[vendor:PrusaResearch]', ...DRUCKER.map(([id]) => `model:${id} = ${DUESEN.join(';')}`), '', '[filaments]', 'Generic PLA = 1', 'Prusament PLA = 1', ''].join('\n'));
}

export function abfrage(datadir, schalter, ...weitere) {
  const r = spawnSync(path.join(PRUSA, 'prusa-slicer-console.exe'), ['--datadir', datadir, schalter, ...weitere], {encoding: 'utf8', timeout: 120000, maxBuffer: 64 << 20});
  // Die Konsolenversion 2.9.6 endet auch bei vollständiger Ausgabe mit Code 1; maßgeblich ist das lesbare JSON.
  const start = r.stdout.indexOf('{');
  if (start < 0) throw Error(`PrusaSlicer ${schalter}: ${r.status} ${r.stderr.slice(-600)} ${r.stdout.slice(-600)}`);
  return JSON.parse(r.stdout.slice(start, r.stdout.lastIndexOf('}') + 1));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  schreibeDatenordner(path.join(ABLAGE, 'prusa29'));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'p29-'));
  schreibeDatenordner(temp);
  const modelle = abfrage(temp, '--query-printer-models');
  fs.writeFileSync(path.join(ABLAGE, 'prusa29-drucker.json'), JSON.stringify(modelle, null, 1));
  console.log(JSON.stringify(modelle).slice(0, 2500));
  fs.rmSync(temp, {recursive: true, force: true});
}
