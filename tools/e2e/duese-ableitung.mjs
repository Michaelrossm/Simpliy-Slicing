// Echte EXE und Engine: Ein Drucker ohne Herstellerwerte (CR-3D) hat für jede Düse ausgefüllte, eingeschaltete Werte und lässt sich damit slicen.
// Aufruf: node tools/e2e/duese-ableitung.mjs [--duese 0.25] [--exe <Pfad>] [--arbeitsbereich <Datei>] [--bilder <Ordner>]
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
const bilder = arg('--bilder');
if (bilder) fs.mkdirSync(bilder, {recursive: true});
const duese = Number(arg('--duese') || 0.8);
const {chromium} = createRequire(path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'x.js'))('playwright');
const warte = ms => new Promise(r => setTimeout(r, ms));
let fehler = 0, gesamt = 0;
const pruefe = (name, ok, detail = '') => { gesamt++; if (!ok) fehler++; console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${!ok && detail ? ` — ${detail}` : ''}`); };

const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
const ws = JSON.parse(fs.readFileSync(testArbeitsbereich(arg('--arbeitsbereich')), 'utf8'));
const drucker = ws.printers.find(p => /CR-3D/i.test(p.manufacturer || p.name));
if (!drucker) throw Error('Arbeitsbereich braucht einen CR-3D-Drucker.');
delete drucker.nozzle_auto; delete drucker.nozzle_sets;
const prozess = ws.processes.find(p => p.printer_id === drucker.id);
Object.assign(prozess.values, {nozzle_diameter: duese});
delete prozess.nozzle_id; delete prozess.zone;
for (const k of Object.keys(prozess.origins || {})) if (/layer_height|extrusion_width|auto_width/.test(k)) delete prozess.origins[k];
ws.processes = [prozess]; ws.active_process_id = prozess.id; ws.active_printer_id = drucker.id; ws.auto_offsets = [];
ws.models = [{id: 'e2e-w', name: 'Würfel', path: path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl'), plate: ws.ui.active_plate, process: prozess.id}];
const datei = path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json');
fs.mkdirSync(path.dirname(datei), {recursive: true});
fs.writeFileSync(datei, JSON.stringify(ws));
const vorschau = path.join(os.tmpdir(), 'SimpliySlicing', 'preview');

const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => r(port)); }); });
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
let browser;
try {
  for (let i = 0; i < 100 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(300); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(6000);
  await page.locator('[data-action=open-process]').first().click(); await warte(1000);
  await page.locator('[data-action=tab][data-tab="Düse"]').click(); await warte(800);
  const felder = await page.locator('[data-nozzle-result]').evaluateAll(l => l.map(e => [e.dataset.nozzleResult, e.dataset.value]));
  const gefuellt = felder.filter(([, v]) => v !== '').length;
  const text = await page.locator('.nozzle-panel').innerText();
  pruefe(`eingeschaltet und ausgefüllt (${gefuellt} von ${felder.length} Feldern)`, await page.locator('[data-nozzle-auto]').isChecked() && gefuellt === felder.length && /festen Regeln/.test(text), text.slice(0, 300));
  const original = await page.locator('[data-field=nozzle-original] option').first().textContent();
  pruefe('CR-3D mit nur einer Düse: seine 0,6 mm gelten automatisch als Original', original === 'Automatisch (0,6 mm)', original);
  const breite = Number(felder.find(f => f[0] === 'external_perimeter_extrusion_width')[1].replace(',', '.'));
  if (bilder) await page.screenshot({path: path.join(bilder, 'ableitung.png')});
  await page.locator('[data-action=accept-process]').click(); await warte(1500);
  const start = Date.now();
  await page.locator('[data-action=slice-now]').click();
  let g = '', meldung = '';
  for (let i = 0; i < 120 && !g; i++) {
    await warte(1000);
    if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click();
    else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) { meldung = await page.locator('.app-dialog').first().innerText(); await page.locator('.app-dialog [data-action=dlg-ok]').click(); }
    if (await page.locator('[data-action=cancel-slice]').count()) continue;
    const f = fs.existsSync(vorschau) ? fs.readdirSync(vorschau).map(n => path.join(vorschau, n)).find(n => n.endsWith('.gcode') && fs.statSync(n).mtimeMs > start) : null;
    if (f) { await warte(1500); g = fs.readFileSync(f, 'utf8'); }
  }
  const gedruckt = Number(/^; external perimeters extrusion width = ([\d.]+)mm/m.exec(g)?.[1]);
  pruefe(`Düse ${duese} mm: die echte Engine slict mit den abgeleiteten Werten (Außenwand ${gedruckt} mm, Soll ${breite})`, Math.abs(gedruckt - breite) < 0.011, `${meldung} ${(await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(-500)}`);
} catch (e) {
  pruefe('Ablauf', false, String(e));
} finally {
  await browser?.close().catch(() => {});
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']);
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
