// Praktischer Test in der echten EXE mit der echten Engine: Prozesszonen bei mehreren Modellen (native Höhenbereiche): Zone nur an Teil A, gemessen an den Perimeter-Bahnen je Objekt und Höhenband.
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

const szenario = 'zonen';
// Zonen-Prozess: Kopie des ersten Prozesses mit mehr Perimetern ab 5 mm Höhe (gleiches Schichtraster), nur an Teil A
const zonenProzess = structuredClone(erstProzess);
zonenProzess.id = 'e2e-zone'; zonenProzess.name = 'Zone 4 Perimeter ab 5 mm'; delete zonenProzess.library_id;
const perimeterVorher = Number(String(Array.isArray(erstProzess.values.perimeters) ? erstProzess.values.perimeters[0] : erstProzess.values.perimeters));
zonenProzess.values.perimeters = perimeterVorher + 2;
zonenProzess.zone = {from: 5, fromOn: true, to: 0, toOn: false};
ws.processes.push(zonenProzess);
// Würfel 20 mm (tools/e2e/wuerfel-20.stl): einfache, vollständig gefüllte Geometrie, damit die Zonenwirkung eindeutig messbar ist
const wuerfel = path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl');
for (const m of ws.models) { m.process = erstProzess.id; m.path = wuerfel; m.scale = [100, 100, 100]; m.name = m.id === ws.models[0].id ? 'Teil A' : 'Teil B'; }
if (!process.argv.includes('--ohne-zone')) ws.models[0].zone_processes = [zonenProzess.id];
ws.models[0].position = [80, 110]; ws.models[1].position = [170, 110];
fs.writeFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), JSON.stringify(ws));
let kind;
const status = async page => (await page.locator('body').innerText()).replace(/\s+/g, ' ');
/** Perimeter-Bahnen je Objekt und Höhenband: Anzahl der Extrusionsbewegungen vom Typ Perimeter geteilt durch die Schichten des Bandes. */
function messen(g) {
  const namen = new Map([...g.matchAll(/^M486 S(\d+) A"([^"]*)"/gm)].map(m => [m[1], m[2]]));
  const summe = {}; const schichten = {};
  let obj = null, z = 0, typ = '', letzteSchicht = '';
  for (const zeile of g.split(/\r?\n/)) {
    let m;
    if ((m = /^M486 S(-?\d+)/.exec(zeile)) && !/ A"/.test(zeile)) { obj = m[1] === '-1' ? null : namen.get(m[1]); continue; }
    if ((m = /^;Z:([\d.]+)/.exec(zeile))) { z = Number(m[1]); continue; }
    if ((m = /^;TYPE:(.*)$/.exec(zeile))) { typ = m[1]; continue; }
    if (obj && /^G1 .*X.*Y.*E[\d.]/.test(zeile) && /perimeter/i.test(typ) && !/overhang|external|top|bottom/i.test(typ)) {
      const band = z > 5.5 ? 'oben' : z < 4.5 ? 'unten' : null; // Zone beginnt bei 5 mm if (!band) continue;
      const k = `${obj}|${band}`; summe[k] = (summe[k] || 0) + 1;
      const s = `${k}|${z}`; if (!schichten[s]) { schichten[s] = 1; schichten[k] = (schichten[k] || 0) + 1; }
    }
  }
  const je = k => (summe[k] || 0) / Math.max(1, schichten[k] || 0);
  return {A_unten: je('Teil A|unten'), A_oben: je('Teil A|oben'), B_unten: je('Teil B|unten'), B_oben: je('Teil B|oben')};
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
  const gewaehlt = await page.locator('[data-slice-process]:checked').count();
  pruefe('Auswahlfenster: Hauptprozess und Zonenprozess sind vorgewählt', gewaehlt === 2, String(gewaehlt));
  await page.locator('[data-action=slice-select-ok]').click();
  let g = null; const meldungen = new Set();
  for (let i = 0; i < 120 && !g; i++) {
    await warte(1000);
    if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) { meldungen.add((await page.locator('.app-dialog').first().innerText()).replace(/\s+/g, ' ').slice(0, 300)); await page.locator('.app-dialog [data-action=dlg-ok]').click(); }
    const datei = neuesteGcode(start - 1000); if (datei && !(await page.locator('[data-action=cancel-slice]').count())) { await warte(1500); g = fs.readFileSync(datei, 'utf8'); console.log("GELESEN", path.basename(datei), g.length); }
  }
  await warte(4000);
  console.log("DATEIEN", fs.readdirSync(vorschau).map(n => n + ":" + fs.statSync(path.join(vorschau, n)).size).join(" "));
  const text = await status(page);
  pruefe('Zwei Modelle, Zone nur an Teil A: Slicen gelingt (native Höhenbereiche)', Boolean(g), [...meldungen].join(' | ') + ' || ' + text.slice(-400));
  if (g) {
    fs.copyFileSync(neuesteGcode(start - 1000), path.join(os.tmpdir(), "zonen-mehrere-modelle.gcode"));
    const r = messen(g);
    console.log('PERIMETER je Schicht:', JSON.stringify(r), '| Prozess-Perimeter', perimeterVorher, '->', perimeterVorher + 2);
    pruefe(`Teil A: oberhalb der Zone mehr Perimeter-Bahnen je Schicht (${r.A_oben.toFixed(1)} gegen ${r.A_unten.toFixed(1)})`, r.A_unten > 0 && r.A_oben > r.A_unten * 1.3, JSON.stringify(r));
    pruefe(`Teil B ohne Zone: unverändert (${r.B_oben.toFixed(1)} gegen ${r.B_unten.toFixed(1)})`, r.B_unten > 0 && Math.abs(r.B_oben - r.B_unten) <= r.B_unten * 0.15, JSON.stringify(r));
    pruefe('Kein Z-Rücksprung (kontinuierlich, kein sequentieller Druck)', ![...g.matchAll(/^;Z:([\d.]+)/gm)].map(m => Number(m[1])).some((z, i, a) => i && z < a[i - 1]));
  }
  const nachher = JSON.parse(fs.readFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), 'utf8'));
  pruefe('Zuordnung unverändert (Zone nur an Teil A, Prozesse der Bauteile gleich)', nachher.models[0].zone_processes?.[0] === 'e2e-zone' && !nachher.models[1].zone_processes && nachher.models.every(m => m.process === erstProzess.id && m.enabled !== false));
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
