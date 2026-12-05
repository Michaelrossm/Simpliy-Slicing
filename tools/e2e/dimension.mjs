// Praktischer Test in der echten EXE mit der echten Engine: Dimensionskorrektur über den vorhandenen Engine-Parameter xy_size_compensation (Würfel 20 mm, gemessen an den Objektumrissen im G-Code).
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

const szenario = 'dimension';
const wuerfel = path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl');
ws.models = [{...ws.models[0], id: 'e2e-m1', name: 'Wuerfel', path: wuerfel, position: [110, 110], scale: [100, 100, 100], process: erstProzess.id}];
delete ws.models[0].zone_processes;
fs.writeFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), JSON.stringify(ws));
let kind;
/** Summe aller positiven relativen Extrusionen (mm Filament) und die Endpunkte aller Bewegungen mit X/Y in Reihenfolge. */
function analyse(g) {
  let summe = 0; const punkte = [];
  for (const z of g.split(/\r?\n/)) {
    const m = /^G1 (.*)$/.exec(z); if (!m) continue;
    const x = /X(-?[0-9.]+)/.exec(m[1]), y = /Y(-?[0-9.]+)/.exec(m[1]), e = /E(-?[0-9.]+)/.exec(m[1]);
    if (e && Number(e[1]) > 0) summe += Number(e[1]);
    if (x && y) punkte.push(`${Number(x[1]).toFixed(2)},${Number(y[1]).toFixed(2)}`);
  }
  return {summe, punkte};
}
const verbraucht = g => Number((/^; filament used \[mm\] = ([0-9.]+)/m.exec(g) || [])[1]);
try {
  kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(2000);
  const einmal = async () => {
    const start = Date.now();
    if (!(await page.locator('[data-action=slice-now]').count())) { await page.locator('[data-action=model-view]').first().click(); await warte(800); }
    await page.locator('[data-action=slice-now]').click();
    for (let i = 0; i < 180; i++) {
      await warte(1000);
      if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click();
      else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
      const datei = neuesteGcode(start - 1000);
      if (datei && !(await page.locator('[data-action=cancel-slice]').count())) { await warte(2500); return fs.readFileSync(datei, 'utf8'); }
    }
    return null;
  };
  // Ausdehnung der gedruckten Bahnen (Extrusionsbewegungen ab der dritten Schicht): die Objektumrisse im G-Code zeigen nur das Netz, nicht die Korrektur
  const breite = g => { let schicht = 0, x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (const z of g.split(/\r?\n/)) { if (z.startsWith(';LAYER_CHANGE')) schicht++; if (schicht < 3) continue; const m = /^G1 X(-?[0-9.]+) Y(-?[0-9.]+) E([0-9.]+)/.exec(z); if (!m) continue; const x = Number(m[1]), y = Number(m[2]); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return [x1 - x0, y1 - y0]; };
  const basis = await einmal();
  const b0 = breite(basis);
  pruefe('Ausgangsgröße der gedruckten Bahnen etwa 20 mm (Bahnmitte, abzüglich Linienbreite)', Math.abs(b0[0] - 20) < 1 && Math.abs(b0[1] - 20) < 1, JSON.stringify(b0));
  await page.locator('[data-action=open-process]').first().click(); await warte(900);
  await page.locator('[data-live=search]').first().fill('xy_size_compensation'); await warte(500);
  await page.locator('[data-action=goto-setting][data-key=xy_size_compensation]').first().click(); await warte(600);
  const feld = page.locator('[data-setting=xy_size_compensation]').first(); await feld.fill('0.3'); await feld.dispatchEvent('change'); await warte(600);
  await page.locator('[data-action=accept-process]').click(); await warte(1500);
  const mit = await einmal();
  const b1 = breite(mit);
  pruefe('Horizontale Größenkorrektur +0,3 mm je Seite: Bauteil um etwa 0,6 mm breiter und tiefer', Math.abs((b1[0] - b0[0]) - 0.6) < 0.15 && Math.abs((b1[1] - b0[1]) - 0.6) < 0.15, JSON.stringify([b0, b1]));
  const fuss = g => Number((/^; xy_size_compensation = ([0-9.-]+)/m.exec(g) || [])[1]);
  pruefe('Der Wert kommt unverändert in der Engine an (Konfiguration im G-Code)', fuss(mit) === 0.3 && !(fuss(basis) > 0), String([fuss(basis), fuss(mit)]));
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
