// Echte EXE und Engine: Erststart ohne Arbeitsbereich, Profilwarnung beim Slicen, Beenden über das Fenster.
// Aufruf: node tools/e2e/start-warnungen.mjs [--exe <Pfad>]   (Engine über SIMPLIY_TEST_ENGINE)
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
const warte = ms => new Promise(r => setTimeout(r, ms));
let fehler = 0, gesamt = 0;
const pruefe = (name, ok, detail = '') => { gesamt++; if (!ok) fehler++; console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${!ok && detail ? ` — ${detail}` : ''}`); };

async function lauf(arbeitsbereich, pruefungen) {
  const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
  if (arbeitsbereich) {
    const datei = path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json');
    fs.mkdirSync(path.dirname(datei), {recursive: true});
    fs.writeFileSync(datei, JSON.stringify(arbeitsbereich));
  }
  const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => r(port)); }); });
  const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), LOCALAPPDATA: arbeitsbereich ? process.env.LOCALAPPDATA : path.join(daten, 'local'),
    WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
  let ende = false;
  kind.on('exit', () => { ende = true; });
  let browser;
  try {
    for (let i = 0; i < 100 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(300); } }
    if (!browser) throw Error('Keine Verbindung zur App.');
    const page = browser.contexts()[0].pages()[0];
    await page.waitForSelector('.app-shell', {timeout: 60000});
    await warte(6000);
    await pruefungen(page);
    spawnSync('taskkill', ['/PID', String(kind.pid)]); // wie Schließen des Fensters
    for (let i = 0; i < 40 && !ende; i++) await warte(500);
    return ende;
  } finally {
    await browser?.close().catch(() => {});
    if (!ende) spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']);
  }
}

try {
  const erster = await lauf(null, async page => {
    const text = await page.locator('body').innerText();
    pruefe('Erststart ohne Arbeitsbereich zeigt die Einrichtung', /Drucker[\s\S]*Bauraum[\s\S]*Düse[\s\S]*Material/.test(text), text.slice(-300));
  });
  pruefe('App lässt sich nach dem Erststart beenden', erster);
  const ws = JSON.parse(fs.readFileSync(testArbeitsbereich(arg('--arbeitsbereich')), 'utf8'));
  ws.filaments[0].name = 'Easy ABS-Test';
  const zweiter = await lauf(ws, async page => {
    await page.locator('[data-action=slice-now]').click();
    let text = '';
    for (let i = 0; i < 120 && !/klingt nach ABS/.test(text); i++) {
      await warte(1000);
      if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click();
      else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
      text = await page.locator('body').innerText();
    }
    pruefe('Profilwarnung erscheint beim Slicen und sperrt nicht', /klingt nach ABS, ist aber als PLA/.test(text), text.replace(/\s+/g, ' ').slice(-500));
  });
  pruefe('App lässt sich nach dem Slicen beenden', zweiter);
} catch (e) {
  pruefe('Ablauf', false, String(e).slice(0, 600));
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
