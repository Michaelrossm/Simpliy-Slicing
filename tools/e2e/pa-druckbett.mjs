// Echte EXE: PA-Test erzeugt G-Code; ein Prusa-Drucker mit falschem Bett wird erkannt und auf Wunsch auf die Herstellermaße gesetzt.
// Aufruf: node tools/e2e/pa-druckbett.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>] [--bilder <Ordner>]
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
const quelle = testArbeitsbereich(arg('--arbeitsbereich'));
const ws = JSON.parse(fs.readFileSync(quelle, 'utf8'));
const vorlage = ws.printers.find(p => p.manufacturer === 'Prusa' && p.settings) || ws.printers.find(p => p.settings);
const drucker = {...structuredClone(vorlage), id: 'e2e-mk3s', name: 'MK3S-Reprap', manufacturer: 'Prusa', model: 'MK3', catalog_id: undefined, bed_x: 220, bed_y: 220, bed_z: 250};
drucker.settings.bed_shape = '0x0, 220x0, 220x220, 0x220';
drucker.settings.max_print_height = 250;
ws.printers.push(drucker);
const prozess = ws.processes.find(p => p.id === ws.active_process_id) || ws.processes[0];
prozess.printer_id = drucker.id;
ws.processes = [prozess];
ws.active_process_id = prozess.id;
ws.active_printer_id = drucker.id;
ws.models = [];
const datei = path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json');
fs.mkdirSync(path.dirname(datei), {recursive: true});
fs.writeFileSync(datei, JSON.stringify(ws));
const gespeichert = () => JSON.parse(fs.readFileSync(datei, 'utf8')).printers.find(p => p.id === drucker.id);

const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => r(port)); }); });
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
let browser;
try {
  for (let i = 0; i < 100 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(300); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=adopt-bed]', {timeout: 60000});
  await warte(4000);
  const bild = async name => { if (bilder) await page.screenshot({path: path.join(bilder, name)}); };
  pruefe('falsches Bett wird gemeldet, ohne es zu ändern', /220×220.*250×210/.test(await page.locator('[data-action=adopt-bed]').innerText()) && gespeichert().settings.bed_shape.includes('220x220'));
  await bild('bett-vorher.png');
  await page.locator('[data-action=adopt-bed]').click(); await warte(700);
  await page.locator('.app-dialog [data-action=dlg-ok]').click(); await warte(5000);
  const nach = gespeichert();
  pruefe('auf Wunsch: Herstellermaße 250 × 210 × 210', nach.settings.bed_shape === '0x0, 250x0, 250x210, 0x210' && nach.settings.max_print_height === 210 && nach.bed_x === 250, JSON.stringify([nach.settings.bed_shape, nach.settings.max_print_height]));
  pruefe('Hinweis verschwindet', await page.locator('[data-action=adopt-bed]').count() === 0);
  pruefe('Platte und Bettmodell des Herstellers sind sichtbar', await page.locator('[data-action=toggle-bed-texture]').count() === 1 && await page.locator('[data-action=toggle-bed-model]').count() === 1);
  await bild('bett-nachher.png');

  await page.locator('[data-action=open-calibration]').click(); await warte(700);
  await page.locator('[data-action=cal-tab][data-tab=pa]').click(); await warte(500);
  await page.locator('#cal-paResult-line').fill('5'); await page.locator('#cal-paResult-line').press('Tab'); await warte(700);
  pruefe('PA-Auswertung nennt den Wert der Linie', /M572 D0 S0\.02\b/.test(await page.locator('body').innerText()));
  await bild('pa-test.png');
  await page.locator('[data-action=cal-save]').click(); await warte(2000);
  const meldung = await page.locator('#cal-message').innerText();
  const pfad = meldung.replace(/^G-Code gespeichert: /, '').trim();
  const g = fs.existsSync(pfad) ? fs.readFileSync(pfad, 'utf8') : '';
  pruefe('PA-Test wird als G-Code gespeichert', /M572 D0 S0\.005/.test(g) && /M572 D0 S0\.12/.test(g), meldung);
} catch (e) {
  pruefe('Ablauf', false, String(e));
} finally {
  await browser?.close().catch(() => {});
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']);
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
