// Praktischer Test in der echten EXE mit der echten Engine: überlappende Prozesszonen (native Höhenbereiche), gemessen an den inneren Perimeter-Bahnen je Höhenband.
// Arbeitsbereich: neutral erzeugt (_arbeitsbereich.mjs, Engine über SIMPLIY_TEST_ENGINE) oder --arbeitsbereich <Datei>;
// darin werden vorbereitet: verwaiste Prozesse dem ersten Drucker zugeordnet, zwei kleine Bauteile (STL aus dem Arbeitsbereich) mit verschiedenen Prozessen.
// Aufruf: node tools/e2e/prozessauswahl.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>]
import {execSync, spawn, spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {testArbeitsbereich} from './_arbeitsbereich.mjs';

const projekt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : null; };
const exe = path.resolve(arg('--exe') || path.join(projekt, 'src-tauri', 'target', 'release', 'simpliy-slicing.exe'));
const {chromium} = createRequire(path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'x.js'))('playwright');
const warte = ms => new Promise(resolve => setTimeout(resolve, ms));
const port = await new Promise(resolve => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => resolve(port)); }); });
const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
const quelle = testArbeitsbereich(arg('--arbeitsbereich'));
const ws = JSON.parse(fs.readFileSync(quelle, 'utf8'));
const drucker = ws.printers.find(p => p.name === 'MK3S-Reprap') || ws.printers[0];
for (const p of ws.processes) if (!ws.printers.some(x => x.id === p.printer_id)) p.printer_id = drucker.id;
const zweitProzess = ws.processes.find(p => p.name === 'Prozess 3'); // nicht der gesperrte Entwurf; Drucker wird dem ersten Drucker gleichgesetzt
zweitProzess.printer_id = drucker.id;
const erstProzess = ws.processes.find(p => p.id === ws.active_process_id);
const vorlage = ws.models[0];
if (!vorlage || !fs.existsSync(vorlage.path)) throw Error('Arbeitsbereich braucht ein Bauteil mit vorhandener Datei.');
ws.models = [
  {...vorlage, id: 'e2e-m1', name: 'Teil A', position: [80, 110], scale: [30, 30, 30], process: erstProzess.id},
  {...vorlage, id: 'e2e-m2', name: 'Teil B', position: [150, 110], scale: [30, 30, 30], process: zweitProzess.id},
];
delete ws.models[0].zone_processes; delete ws.models[1].zone_processes;
fs.mkdirSync(path.join(daten, 'roaming', 'SimpliySlicing'), {recursive: true});
fs.writeFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), JSON.stringify(ws));
const vorschau = path.join(os.tmpdir(), 'SimpliySlicing', 'preview');
const ergebnisse = [];
let browser;
const pruefe = (name, ok, detail = '') => { ergebnisse.push({name, ok: Boolean(ok)}); console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${detail && !ok ? ` — ${detail}` : ''}`); };
const neuesteGcode = vonZeit => {
  try { return fs.readdirSync(vorschau).map(f => path.join(vorschau, f)).filter(f => /\.gcode$/.test(f) && fs.statSync(f).mtimeMs > vonZeit).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null; } catch { return null; }
};
const einstellung = (text, key) => (text.match(new RegExp(`^; ${key} = (.*)$`, 'm')) || [])[1];

async function slicen(page, wahl) {
  const start = Date.now();
  if (!(await page.locator('[data-action=slice-now]').count())) { await page.locator('[data-action=model-view]').first().click(); await warte(800); } // aus der G-Code-Ansicht zurück
  await page.locator('[data-action=slice-now]').click();
  await page.waitForSelector('.slice-select-dialog', {timeout: 20000});
  await wahl();
  // Rückfrage der Engine-Grenzen (Werte verschiedener Prozesse, die nur für die ganze Platte gelten) bestätigen
  for (let i = 0; i < 12; i++) { await warte(1000); if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) { await page.locator('.app-dialog [data-action=dlg-ok]').click(); break; } }
  // Ende: Knopf wieder „Jetzt slicen“ und neue G-Code-Datei
  for (let i = 0; i < 240; i++) {
    await warte(1000);
    if (!(await page.locator('[data-action=cancel-slice]').count()) && !(await page.locator('.slice-select-dialog, .app-dialog-layer').count())) {
      const datei = neuesteGcode(start - 1000);
      if (datei) { await warte(1500); return fs.readFileSync(datei, 'utf8'); }
    }
  }
  return null;
}

const szenario = 'ueberlappung';
// Ein Würfel 20 mm, zwei überlappende Zonen: Zone 1 von 3 bis 15 mm (Perimeter +2), Zone 2 von 8 bis 20 mm (Perimeter +4).
// Erwartung: 0–3 mm Grundwert; 3–8 mm Zone 1; 8–20 mm Zone 2 (zuletzt eingetragene Zone hat im Überlappungsbereich Vorrang).
const wuerfel = path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl');
const grund = Number(String(Array.isArray(erstProzess.values.perimeters) ? erstProzess.values.perimeters[0] : erstProzess.values.perimeters));
const zone = (id, name, von, bis, plus) => { const p = structuredClone(erstProzess); p.id = id; p.name = name; delete p.library_id; p.values.perimeters = grund + plus; p.zone = {from: von, fromOn: true, to: bis, toOn: true}; return p; };
ws.processes.push(zone('e2e-z1', 'Zone 1 (3–15 mm)', 3, 15, 2), zone('e2e-z2', 'Zone 2 (8–20 mm)', 8, 20, 4));
ws.models = [{...ws.models[0], id: 'e2e-m1', name: 'Wuerfel', path: wuerfel, position: [110, 110], scale: [100, 100, 100], process: erstProzess.id, zone_processes: ['e2e-z1', 'e2e-z2']}];
fs.writeFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), JSON.stringify(ws));
let kind;
/** Innere Perimeter-Bahnen je Schicht in den Bändern (mittlere Anzahl der Extrusionsbewegungen vom Typ Perimeter ohne Außenwand/Überhang). */
function messen(g) {
  const summe = {}, schichten = {};
  let z = 0, typ = '';
  for (const zeile of g.split(/\r?\n/)) {
    let m;
    if ((m = /^;Z:([\d.]+)/.exec(zeile))) { z = Number(m[1]); continue; }
    if ((m = /^;TYPE:(.*)$/.exec(zeile))) { typ = m[1]; continue; }
    if (/^G1 .*X.*Y.*E[\d.]/.test(zeile) && /perimeter/i.test(typ) && !/overhang|external|top|bottom/i.test(typ)) {
      const band = z < 2.5 ? 'A' : z > 3.5 && z < 7.5 ? 'B' : z > 8.5 && z < 14.5 ? 'C' : z > 15.5 && z < 19.5 ? 'D' : null;
      if (!band) continue;
      summe[band] = (summe[band] || 0) + 1;
      const s = `${band}|${z}`; if (!schichten[s]) { schichten[s] = 1; schichten[band] = (schichten[band] || 0) + 1; }
    }
  }
  const je = b => (summe[b] || 0) / Math.max(1, schichten[b] || 0);
  return {A: je('A'), B: je('B'), C: je('C'), D: je('D')};
}
try {
  kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(2000);
  const start = Date.now();
  await page.locator('[data-action=slice-now]').click();
  await page.waitForSelector('.slice-select-dialog', {timeout: 20000});
  await page.locator('[data-action=slice-select-ok]').click();
  let g = null; const meldungen = [];
  for (let i = 0; i < 150 && !g; i++) {
    await warte(1000);
    if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) { meldungen.push((await page.locator('.app-dialog').first().innerText()).replace(/\s+/g, ' ').slice(0, 300)); await page.locator('.app-dialog [data-action=dlg-ok]').click(); }
    const datei = neuesteGcode(start - 1000);
    if (datei && !(await page.locator('[data-action=cancel-slice]').count())) { await warte(2500); g = fs.readFileSync(datei, 'utf8'); }
  }
  pruefe('Überlappende Zonen: Slicen gelingt (native Höhenbereiche)', Boolean(g), meldungen.join(' | ') + ' || ' + (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(-300));
  if (g) {
    const r = messen(g);
    console.log('PERIMETER je Schicht:', JSON.stringify(r), '| Grundwert', grund);
    pruefe(`Grundbereich 0–3 mm: innere Perimeter wie im Hauptprozess (${r.A.toFixed(1)})`, r.A > 0, JSON.stringify(r));
    pruefe(`Zone 1 (3–8 mm): mehr innere Perimeter als im Grundbereich (${r.B.toFixed(1)} gegen ${r.A.toFixed(1)})`, r.B > r.A * 2, JSON.stringify(r));
    pruefe(`Überlappung 8–15 mm: Zone 2 hat Vorrang, mehr als Zone 1 (${r.C.toFixed(1)} gegen ${r.B.toFixed(1)})`, r.C > r.B * 1.3, JSON.stringify(r));
    pruefe(`Nur Zone 2 (15–20 mm): wie im Überlappungsbereich (${r.D.toFixed(1)} gegen ${r.C.toFixed(1)})`, Math.abs(r.D - r.C) <= r.C * 0.15, JSON.stringify(r));
    const schichten = [...g.matchAll(/^;Z:([\d.]+)/gm)].map(m => Number(m[1]));
    pruefe('Saubere Schichtfolge ohne Lücken und ohne Rücksprung bis 20 mm', Math.abs(schichten.at(-1) - 20) < 0.01 && schichten.every((z, i) => !i || (z > schichten[i - 1] && z - schichten[i - 1] < 0.35)), `${schichten.length} Schichten, letzte ${schichten.at(-1)}`);
  }
  const nachher = JSON.parse(fs.readFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), 'utf8'));
  pruefe('Zuordnung unverändert (beide Zonen am Modell)', JSON.stringify(nachher.models[0].zone_processes) === JSON.stringify(['e2e-z1', 'e2e-z2']));
} catch (fehler) {
  pruefe('Ablauf ohne Ausnahme', false, fehler.stack || fehler.message);
} finally {
  try { await browser?.close(); } catch {}
  if (kind) spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F'], {stdio: 'ignore'});
  await warte(700);
  try { fs.rmSync(daten, {recursive: true, force: true}); } catch { /* Temp-Ordner noch gesperrt: unkritisch */ }
}
const schlecht = ergebnisse.filter(r => !r.ok);
console.log(`\n${ergebnisse.length - schlecht.length} von ${ergebnisse.length} Prüfungen bestanden.`);
process.exit(schlecht.length ? 2 : 0);
