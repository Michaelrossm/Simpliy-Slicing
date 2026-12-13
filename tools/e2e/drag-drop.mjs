// Praktischer Test in der echten EXE: Dateien, die auf das Fenster gezogen werden (Tauri-Ereignis tauri://drag-drop), werden als Modelle importiert.
// Ein echtes Ziehen aus dem Explorer lässt sich nicht skripten; der Test sendet dasselbe Ereignis, das Tauri beim Ablegen auslöst.
// Aufruf: node tools/e2e/drag-drop.mjs [--exe <Pfad>]   (SIMPLIY_TEST_ENGINE muss gesetzt sein)
import {execSync, spawn} from 'node:child_process';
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
const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-'));
fs.mkdirSync(path.join(daten, 'roaming', 'SimpliySlicing'), {recursive: true});
fs.copyFileSync(testArbeitsbereich(null), path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'));
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
const stl = path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl');
const ergebnisse = [];
const pruefe = (name, ok, detail = '') => { ergebnisse.push(Boolean(ok)); console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${detail && !ok ? ` — ${detail}` : ''}`); };
let browser;
try {
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); } }
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action]', {timeout: 30000});
  await warte(1500);
  const anzahl = () => page.evaluate(() => document.querySelectorAll('[data-model-enabled]').length);
  const vorher = await anzahl();
  await page.evaluate(p => window.__TAURI__.event.emit('tauri://drag-drop', {paths: [p], position: {x: 10, y: 10}}), stl);
  await warte(4000);
  const nachher = await anzahl();
  pruefe('abgelegte STL-Datei erscheint als Modell', nachher > vorher, `vorher ${vorher}, nachher ${nachher}`);
  await page.evaluate(() => window.__TAURI__.event.emit('tauri://drag-drop', {paths: ['C:\\x\\notiz.txt'], position: {x: 1, y: 1}}));
  await warte(800);
  const meldung = await page.evaluate(() => document.body.innerText.includes('Kein unterstütztes Modellformat'));
  pruefe('unbekannter Dateityp wird gemeldet, nicht importiert', meldung);
} finally {
  await browser?.close().catch(() => {});
  kind.kill();
}
console.log(`${ergebnisse.filter(Boolean).length} von ${ergebnisse.length} Prüfungen bestanden`);
process.exit(ergebnisse.every(Boolean) ? 0 : 1);
