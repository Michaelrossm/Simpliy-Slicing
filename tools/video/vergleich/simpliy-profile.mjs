// Vergleichsprofile für Simpliy: dieselben 10 Drucker über den echten Einrichtungsassistenten in einem frischen Wegwerf-Datenordner.
// Der fertige Arbeitsbereich bleibt im Projekt (videos/vergleich-profile/simpliy-workspace.json); der Datenordner wird gelöscht.
//   node tools/video/vergleich/simpliy-profile.mjs
import {execSync, spawn, spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ABLAGE, DRUCKER} from './prusa29-profile.mjs';

const projekt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const exe = path.join(projekt, 'src-tauri', 'target', 'release', 'simpliy-slicing.exe');
const {chromium} = createRequire(path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'x.js'))('playwright');
const katalog = JSON.parse(fs.readFileSync(path.join(projekt, 'frontend', 'printer-catalog.json'), 'utf8'));
const warte = ms => new Promise(r => setTimeout(r, ms));
const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-'));
const datei = path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json');
const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => r(port)); }); });
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
let browser, page;
try {
  for (let i = 0; i < 100 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(300); } }
  page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('.app-shell', {timeout: 60000});
  await warte(8000);
  const sichtbar = s => page.locator(s).first().isVisible().catch(() => false);
  for (const [, modell] of DRUCKER) {
    if (!(await sichtbar('[data-action=wizard-view][data-view=wizard]'))) { await page.locator('[data-action=wizard-start]').first().click(); await warte(800); }
    await page.locator('[data-action=wizard-view][data-view=wizard]').first().click();
    await page.locator('[data-live=wizard-filter]').fill('');
    await page.locator('[data-live=wizard-filter]').pressSequentially(modell, {delay: 5});
    await warte(800);
    const {id} = katalog.find(e => e.model === modell);
    await page.locator(`[data-action=wizard-pick][data-id="${id}"]`).click();
    await warte(500);
    for (let i = 0; i < 5; i++) { await page.locator('[data-action=wizard-next]').click(); await warte(500); }
    await page.locator('[data-action=wizard-finish]').click();
    await warte(3500);
    if (await sichtbar('.app-dialog [data-action=dlg-ok]')) await page.locator('.app-dialog [data-action=dlg-ok]').click();
    console.log('angelegt:', modell);
  }
  await warte(5000);
  const ws = JSON.parse(fs.readFileSync(datei, 'utf8'));
  fs.mkdirSync(ABLAGE, {recursive: true});
  fs.writeFileSync(path.join(ABLAGE, 'simpliy-workspace.json'), JSON.stringify(ws));
  const zahlen = {drucker: ws.printers.map(p => p.name), prozesse: ws.processes.map(p => p.name), duesen: (ws.presets || []).filter(p => p.kind === 'nozzle').map(p => p.values.nozzle_diameter), engine: ws.engine_path};
  fs.writeFileSync(path.join(ABLAGE, 'simpliy-zahlen.json'), JSON.stringify(zahlen, null, 1));
  console.log(JSON.stringify(zahlen));
} catch (e) {
  console.error('FEHLER', e.message);
  await page?.screenshot({path: path.join(ABLAGE, 'simpliy-fehler.png')}).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F'], {stdio: 'ignore'});
  await warte(1500);
  try { fs.rmSync(daten, {recursive: true, force: true}); } catch { console.log('Temp-Ordner noch gesperrt:', daten); }
}
