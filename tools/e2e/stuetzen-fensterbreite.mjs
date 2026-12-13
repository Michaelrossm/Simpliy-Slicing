// Echte EXE: Die Stützen-Oberfläche ist bei verschiedenen Fensterbreiten vollständig dargestellt: keine abgeschnittenen Beschriftungen
// oder Auswahltexte, keine umgebrochenen Einheiten, kein seitliches Überlaufen, alle Felder liegen im Panel.
// Aufruf: node tools/e2e/stuetzen-fensterbreite.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>] [--bilder <Ordner>]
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
ws.processes = [prozess]; ws.active_process_id = prozess.id; ws.active_printer_id = prozess.printer_id;
ws.models = [{id: 'e2e-b', name: 'Würfel', path: path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl'), plate: ws.ui.active_plate, process: prozess.id}];
ws.ui.selected_model_id = 'e2e-b'; ws.ui.dock_open = false;
const datei = path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json');
fs.mkdirSync(path.dirname(datei), {recursive: true});
fs.writeFileSync(datei, JSON.stringify(ws));

const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => r(port)); }); });
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
let browser;

/** Misst im Stützen-Dock alles, was abgeschnitten, umgebrochen oder außerhalb liegen könnte. */
const messen = () => {
  const dock = document.querySelector('.dock-scroll[data-keep-scroll="dock:supports"]') || document.querySelector('.dock-panel');
  const box = dock.getBoundingClientRect();
  const probleme = [];
  const canvas = document.createElement('canvas').getContext('2d');
  const name = el => (el.closest('.d-row')?.querySelector('label')?.textContent || el.textContent || el.tagName).trim().slice(0, 40);
  if (dock.scrollWidth > dock.clientWidth + 1) probleme.push(`Panel läuft seitlich über (${dock.scrollWidth} > ${dock.clientWidth})`);
  for (const row of dock.querySelectorAll('.d-row')) {
    const r = row.getBoundingClientRect();
    if (!r.width) continue;
    const label = row.querySelector('label');
    if (label && label.scrollWidth > label.clientWidth + 1) probleme.push(`Beschriftung abgeschnitten: ${name(label)}`);
    for (const feld of row.querySelectorAll('input, select')) {
      const f = feld.getBoundingClientRect();
      if (f.right > box.right + 1 || f.left < box.left - 1) probleme.push(`Feld außerhalb: ${name(feld)}`);
      if (feld.tagName === 'SELECT' && feld.selectedOptions[0]) {
        const stil = getComputedStyle(feld);
        canvas.font = `${stil.fontSize} ${stil.fontFamily}`;
        const frei = feld.clientWidth - parseFloat(stil.paddingLeft) - parseFloat(stil.paddingRight) - 22;
        if (canvas.measureText(feld.selectedOptions[0].textContent).width > frei + 1) probleme.push(`Auswahltext abgeschnitten: ${name(feld)} (${feld.selectedOptions[0].textContent})`);
      }
    }
    const einheit = row.querySelector('.unit');
    if (einheit && einheit.textContent.trim() && einheit.getBoundingClientRect().height > 20) probleme.push(`Einheit umgebrochen: ${name(einheit)}`);
    if (row.getBoundingClientRect().height > 40) probleme.push(`Zeile mehrzeilig: ${name(row)}`);
  }
  for (const knopf of dock.querySelectorAll('button')) {
    if (knopf.getBoundingClientRect().width && knopf.scrollWidth > knopf.clientWidth + 1) probleme.push(`Knopftext abgeschnitten: ${name(knopf)}`);
  }
  return {probleme, breite: Math.round(box.width)};
};

try {
  for (let i = 0; i < 100 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(300); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(5000);
  await page.locator('[data-action=select-tool][data-tool=supports]').first().click();
  await page.waitForSelector('[data-action=support-style][data-style=auto]', {timeout: 60000});
  if (await page.locator('[data-action=support-fold][aria-expanded=false]').count()) await page.locator('[data-action=support-fold]').click();
  await page.waitForSelector('[data-action=support-tab]', {timeout: 10000});
  const sitzung = await page.context().newCDPSession(page);
  const {windowId} = await sitzung.send('Browser.getWindowForTarget');
  const reiter = [['place', 'surfaces'], ['place', 'edges'], ['place', 'minima'], ['place', 'rules'], ['shape', 'body'], ['shape', 'tip'], ['shape', 'base'], ['shape', 'pattern'], ['shape', 'contact'], ['shape', 'print']];
  for (const breite of [1000, 1280, 1600, 1920]) {
    await sitzung.send('Browser.setWindowBounds', {windowId, bounds: {windowState: 'normal', width: breite, height: 900}});
    await warte(1200);
    let gemessen = 0;
    const alle = [];
    for (const [gruppe, tab] of reiter) {
      const knopf = page.locator(`[data-action=support-tab][data-group=${gruppe}][data-tab=${tab}]`);
      if (!(await knopf.count())) continue;
      await knopf.click(); await warte(400);
      const m = await page.evaluate(messen);
      gemessen++;
      for (const p of m.probleme) alle.push(`${gruppe}/${tab}: ${p}`);
      if (bilder) await page.screenshot({path: path.join(bilder, `stuetzen-${breite}-${gruppe}-${tab}.png`)});
    }
    pruefe(`Fensterbreite ${breite}: ${gemessen} Reiter vollständig dargestellt`, gemessen >= 6 && alle.length === 0, alle.slice(0, 6).join(' | '));
  }
} catch (e) {
  pruefe('Ablauf', false, String(e));
} finally {
  await browser?.close().catch(() => {});
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']);
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
