// Echte EXE und Engine: Slicen mehrfach starten und abbrechen, danach vollständig slicen; kein Absturz, Stützen bleiben erhalten.
// Aufruf: node tools/e2e/slice-abbruch.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>] [--modell <STL>]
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
const modell = path.resolve(arg('--modell') || path.join(projekt, 'Sstützen-teststl', 'Stützen.stl'));
const bilder = arg('--bilder');
if (bilder) fs.mkdirSync(bilder, {recursive: true});
const {chromium} = createRequire(path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'x.js'))('playwright');
const warte = ms => new Promise(r => setTimeout(r, ms));
let fehler = 0, gesamt = 0;
const pruefe = (name, ok, detail = '') => { gesamt++; if (!ok) fehler++; console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${!ok && detail ? ` — ${detail}` : ''}`); };

const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
const ws = JSON.parse(fs.readFileSync(testArbeitsbereich(arg('--arbeitsbereich')), 'utf8'));
const prozess = ws.processes.find(p => p.name === 'MK3S RRF Test') || ws.processes.find(p => p.values);
const drucker = ws.printers.find(p => p.id === prozess.printer_id) || ws.printers[0];
prozess.printer_id = drucker.id;
delete prozess.zone;
ws.processes = [prozess]; ws.active_process_id = prozess.id; ws.active_printer_id = drucker.id;
ws.models = [{id: 'e2e-s', name: 'Teil', path: modell, plate: ws.ui.active_plate, process: prozess.id}];
ws.ui.selected_model_id = 'e2e-s'; ws.ui.dock_open = false;
const skala = Number(arg('--skala') || 50);
ws.models[0].scale = [skala, skala, skala];
if (arg('--drehen')) ws.models[0].rotation = [0, 0, Number(arg('--drehen'))];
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
  await page.locator('[data-action=select-tool][data-tool=supports]').first().click();
  await page.waitForSelector('[data-action=support-generate]:not([disabled])', {timeout: 60000});
  await page.locator('[data-action=support-style][data-style=auto]').click(); await warte(700);
  // Knotenblech und Fächer sind voreingestellt aus; --knotenblech schaltet sie ein, --ohne-reparatur schaltet die Reparatur nach dem Slicen ab.
  if (process.argv.includes('--knotenblech') || process.argv.includes('--ohne-reparatur')) {
    await page.locator('[data-action=support-tab][data-group=place][data-tab=rules]').click(); await warte(500);
    if (process.argv.includes('--knotenblech')) for (const [k, v] of [['gussetReach', '12'], ['fanArea', '120']]) { const f = page.locator(`[data-support-setting=${k}]`); await f.fill(v); await f.press('Tab'); await warte(700); }
    if (process.argv.includes('--ohne-reparatur')) { await page.locator('[data-support-setting=repairFloating]').uncheck(); await warte(700); }
  }
  await page.locator('[data-action=support-generate]').click();
  await page.waitForFunction(() => Number(/Stützen\s*(\d+) \(\d+ manuell\)/.exec(document.body.innerText)?.[1] ?? 0) > 0, null, {timeout: 120000});
  await warte(8000);
  const stile = () => {
    const zahl = {};
    const gehe = o => { if (Array.isArray(o)) o.forEach(gehe); else if (o && typeof o === 'object') { if (typeof o.style === 'string' && 'surfaceZ' in o) zahl[o.style] = (zahl[o.style] || 0) + 1; else Object.values(o).forEach(gehe); } };
    gehe(JSON.parse(fs.readFileSync(datei, 'utf8')).models[0]);
    return zahl;
  };
  const vorher = JSON.stringify(stile());
  const idle = async () => { for (let i = 0; i < 120; i++) { if (!await page.locator('[data-action=cancel-slice]').count()) return true; await warte(500); } return false; };
  const starten = async () => { await page.locator('[data-action=slice-now]').click(); for (let i = 0; i < 60; i++) { if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click(); else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click(); if (await page.locator('[data-action=cancel-slice]').count()) return true; await warte(200); } return false; };
  let abbrueche = 0;
  for (const nach of [200, 1500, 4000, 8000, 12000]) {
    if (!await starten()) break;
    await warte(nach);
    if (await page.locator('[data-action=cancel-slice]').count()) await page.locator('[data-action=cancel-slice]').first().click();
    if (await idle()) abbrueche++;
    await warte(1000);
  }
  pruefe('fünfmal gestartet und abgebrochen, die App bleibt bedienbar', abbrueche === 5, String(abbrueche));
  pruefe('Stützen nach den Abbrüchen unverändert', JSON.stringify(stile()) === vorher, JSON.stringify(stile()));
  const start = Date.now();
  const lief = await starten(); await idle();
  let status = '';
  for (let i = 0; i < 300 && !/\d+ von \d+ Stützen erzeugt/.test(status); i++) { await warte(1000); status = (await page.locator('body').innerText()).replace(/\s+/g, ' '); }
  const g = fs.existsSync(vorschau) ? fs.readdirSync(vorschau).map(n => path.join(vorschau, n)).find(n => n.endsWith('.gcode') && fs.statSync(n).mtimeMs > start) : null;
  pruefe('danach slict ein vollständiger Lauf mit Stützkontrolle', lief && !!g && /\d+ von \d+ Stützen erzeugt/.test(status), status.slice(-300));
  pruefe('kein Absturz protokolliert', !fs.existsSync(path.join(path.dirname(datei), 'absturz.log')));
} catch (e) {
  pruefe('Ablauf', false, String(e));
} finally {
  await browser?.close().catch(() => {});
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']);
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
