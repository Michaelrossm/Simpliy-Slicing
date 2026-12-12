// Echte EXE: Vorschau zeigt Zeit und Material je Bahntyp (Anteile ergeben 100 %); USB-Fenster zeigt die Steuerung, ohne
// Verbindung gesperrt (kein Port wird geöffnet, kein Drucker angesteuert); Menügruppe „Drucker“ ist sichtbar.
// Aufruf: node tools/e2e/vorschau-usb.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>] [--bilder <Ordner>]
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
const {chromium} = createRequire(path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'x.js'))('playwright');
const warte = ms => new Promise(r => setTimeout(r, ms));
let fehler = 0, gesamt = 0;
const pruefe = (name, ok, detail = '') => { gesamt++; if (!ok) fehler++; console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${!ok && detail ? ` — ${detail}` : ''}`); };

const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
const ws = JSON.parse(fs.readFileSync(testArbeitsbereich(arg('--arbeitsbereich')), 'utf8'));
const prozess = ws.processes.find(p => p.name === 'MK3S RRF Test') || ws.processes.find(p => p.values);
delete prozess.zone;
prozess.values.layer_height = 0.15;
ws.processes = [prozess]; ws.active_process_id = prozess.id; ws.active_printer_id = prozess.printer_id;
ws.models = [{id: 'e2e-t', name: 'Würfel', path: path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl'), plate: ws.ui.active_plate, process: prozess.id}];
ws.ui.selected_model_id = 'e2e-t'; ws.ui.dock_open = false;
const datei = path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json');
fs.mkdirSync(path.dirname(datei), {recursive: true});
fs.writeFileSync(datei, JSON.stringify(ws));

const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => r(port)); }); });
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
let browser;
const sichtbar = page => page.locator('.ss-tooltip:not([hidden])');
try {
  for (let i = 0; i < 100 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(300); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.setViewportSize({width: 1600, height: 900}).catch(() => {});
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(4000);
  // Menügruppe „Drucker“: Kalibrierung, USB-Steuerung und Firmware nebeneinander, nichts abgeschnitten.
  const gruppe = page.locator('.toolbar .toolbar-group');
  pruefe('Menügruppe „Drucker“ mit Kalibrierung, USB-Steuerung, Firmware', (await gruppe.innerText()).replace(/\s+/g, ' ').trim() === 'Kalibrierung USB-Steuerung Firmware', await gruppe.innerText().catch(() => ''));
  const rechts = await page.evaluate(() => { const b = [...document.querySelectorAll('.toolbar button, .toolbar select')]; return Math.max(...b.map(x => x.getBoundingClientRect().right)) <= document.documentElement.clientWidth + 1; });
  pruefe('Menüleiste bei 1600 px vollständig sichtbar', rechts);
  // Slicen und Vorschau.
  await page.locator('[data-action=slice-now]').click();
  for (let i = 0; i < 120; i++) {
    await warte(1000);
    if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click();
    if (await page.locator('.feature-stats').count()) break;
    if (i % 10 === 9 && !(await page.locator('[data-action=cancel-slice]').count())) await page.locator('[data-action=preview-view]').click().catch(() => {});
  }
  const zeilen = await page.locator('.feature-stats tbody tr').allInnerTexts();
  pruefe('Vorschau: Tabelle „Nach Bahntyp“ mit Außenwand und Füllung', zeilen.some(z => /Außenwand/.test(z)) && zeilen.some(z => /Füllung|Massiv/.test(z)), zeilen.join(' | '));
  const anteile = spalte => zeilen.map(z => z.split('\t')[spalte] || '').map(t => Number((/([\d,]+) %/.exec(t) || [, '0'])[1].replace(',', '.')));
  const summe = a => a.reduce((s, v) => s + v, 0);
  pruefe(`Zeitanteile ergeben 100 % (${summe(anteile(1)).toFixed(1)})`, Math.abs(summe(anteile(1)) - 100) < 0.6);
  pruefe(`Materialanteile ergeben 100 % (${summe(anteile(2)).toFixed(1)})`, Math.abs(summe(anteile(2)) - 100) < 0.6);
  pruefe('Zeiten und Gramm angegeben', zeilen.every(z => /(min|s)\b/.test(z) && /g\b/.test(z)), zeilen.join(' | '));
  if (bilder) await page.screenshot({path: path.join(bilder, 'vorschau-bahntypen.png')});
  // USB-Steuerung: nur öffnen, nicht verbinden.
  await page.locator('[data-action=serial-open]').click(); await warte(1500);
  pruefe('USB-Fenster zeigt den Bereich „Steuerung“', (await page.locator('fieldset.serial-control legend').innerText()) === 'Steuerung');
  pruefe('Ohne Verbindung: Steuerung gesperrt, Freigabe nicht wählbar', (await page.locator('fieldset.serial-control').getAttribute('disabled')) !== null && (await page.locator('#serial-control-enable').isDisabled()));
  pruefe('Ohne Verbindung: Referenzfahrt und Not-Aus nicht klickbar', (await page.locator('[data-action=serial-home][data-axis=all]').isDisabled()) && (await page.locator('[data-action=serial-emergency]').isDisabled()));
  if (bilder) await page.screenshot({path: path.join(bilder, 'usb-steuerung.png')});
} catch (e) {
  pruefe('Ablauf', false, String(e));
} finally {
  await browser?.close().catch(() => {});
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']);
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
