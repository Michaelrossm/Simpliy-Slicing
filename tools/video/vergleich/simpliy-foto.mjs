// Bildschirmfotos der Vergleichsprofile in Simpliy (Wegwerfkopie des gespeicherten Arbeitsbereichs).
//   node tools/video/vergleich/simpliy-foto.mjs
import {execSync, spawn, spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ABLAGE} from './prusa29-profile.mjs';

const projekt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const exe = path.join(projekt, 'src-tauri', 'target', 'release', 'simpliy-slicing.exe');
const {chromium} = createRequire(path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'x.js'))('playwright');
const warte = ms => new Promise(r => setTimeout(r, ms));

// Der leere Startdrucker gehört nicht zum Vergleich: Seine Prozesse gehen an den MK3S, er selbst wird entfernt.
const gespeichert = path.join(ABLAGE, 'simpliy-workspace.json');
const ws = JSON.parse(fs.readFileSync(gespeichert, 'utf8'));
const mk3s = ws.printers.find(p => p.name === 'Prusa MK3S & MK3S+');
const leer = ws.printers.find(p => p.name === 'Standarddrucker');
if (leer) {
  for (const p of ws.processes) if (p.printer_id === leer.id) p.printer_id = mk3s.id;
  ws.printers = ws.printers.filter(p => p !== leer);
}
ws.active_printer_id = mk3s.id;
fs.writeFileSync(gespeichert, JSON.stringify(ws));

const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-'));
fs.mkdirSync(path.join(daten, 'roaming', 'SimpliySlicing'), {recursive: true});
fs.writeFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), JSON.stringify(ws));
const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => r(port)); }); });
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
let browser;
try {
  for (let i = 0; i < 100 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(300); } }
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(6000);
  const bild = name => page.screenshot({path: path.join(ABLAGE, 'bilder', name)});
  fs.mkdirSync(path.join(ABLAGE, 'bilder'), {recursive: true});
  await page.locator('[data-action=open-process]').first().click(); await warte(1500);
  await page.locator('[data-action=open-printers]').first().click(); await warte(2000);
  await bild('simpliy-drucker.png');
  // Nur die Druckerliste: alle zehn Einträge auf einen Blick
  const eintrag = page.locator('.process-dialog, .dialog, .overlay').getByText('Meine Drucker', {exact: true}).first().locator('xpath=..');
  await eintrag.screenshot({path: path.join(ABLAGE, 'bilder', 'simpliy-liste.png')});
  console.log('Drucker:', ws.printers.length);
} finally {
  await browser?.close().catch(() => {});
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F'], {stdio: 'ignore'});
  await warte(1500);
  try { fs.rmSync(daten, {recursive: true, force: true}); } catch { /* noch gesperrt */ }
}
