// Echte EXE: Die Parameterhilfe erscheint beim Überfahren einer Prozesseinstellung und einer Stützen-Stilkarte,
// zeigt Text, aktuellen Wert und Grafik und verschwindet wieder; der Wert der Einstellung bleibt unverändert.
// Aufruf: node tools/e2e/tooltips.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>] [--bilder <Ordner>]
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
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(5000);

  // Prozesseinstellung: Schichthöhe.
  await page.locator('[data-action=open-process]').first().click(); await warte(1000);
  await page.locator('[data-action=tab][data-tab="Schicht"]').first().click().catch(() => {}); await warte(800);
  const feld = page.locator('[data-setting=layer_height]').first();
  const vorher = await feld.inputValue();
  await feld.hover(); await warte(1200);
  const tip = sichtbar(page);
  const text = (await tip.count()) ? await tip.first().innerText() : '';
  pruefe('Schichthöhe: Hilfe erscheint mit Titel und aktuellem Wert', /Schichthöhe/.test(text) && /0,15 mm/.test(text), text.slice(0, 300));
  pruefe('Schichthöhe: Hilfe enthält eine Grafik', (await tip.locator('svg').count()) > 0);
  pruefe('Schichthöhe: Hinweis zum Verhältnis zur Düse', /Verhältnis zur/.test(text), text.slice(0, 300));
  if (bilder) await page.screenshot({path: path.join(bilder, 'tooltip-schichthoehe.png')});
  await page.mouse.move(5, 5); await warte(600);
  pruefe('Hilfe verschwindet beim Verlassen', (await sichtbar(page).count()) === 0);
  pruefe('Wert der Einstellung unverändert', (await feld.inputValue()) === vorher, `${vorher} / ${await feld.inputValue()}`);
  await page.locator('[data-action=cancel-process], [data-action=close-dialog]').first().click().catch(() => page.keyboard.press('Escape'));
  await warte(1000);

  // Stützen: Stilkarte „Fächer“ und Feld „Automatische Optimierung“.
  await page.locator('[data-action=select-tool][data-tool=supports]').first().click();
  await page.waitForSelector('[data-action=support-style][data-style=fan]', {timeout: 60000});
  await page.locator('[data-action=support-style][data-style=fan]').hover(); await warte(1200);
  const stil = (await sichtbar(page).count()) ? await sichtbar(page).first().innerText() : '';
  pruefe('Stilkarte Fächer: Bild des überfahrenen Stils, „Aktuell eingestellt“ bleibt der gewählte', /Stützstil/.test(stil) && /Bild: Fächer/.test(stil) && /Aktuell eingestellt: (Gemischt|Auto)/.test(stil), stil.slice(0, 400));
  pruefe('Stilkarte Fächer: Bildbeschriftung nennt den überfahrenen Stil', (await sichtbar(page).locator('svg text').allTextContents()).some(x => /Fächer/.test(x)));
  if (bilder) await page.screenshot({path: path.join(bilder, 'tooltip-stil-faecher.png')});
  if (await page.locator('[data-action=support-fold][aria-expanded=false]').count()) await page.locator('[data-action=support-fold]').click(); await page.locator('[data-action=support-tab][data-group=shape][data-tab=body]').click(); await warte(600);
  await page.locator('.d-row', {has: page.locator('[data-support-setting=optimizeGoal]')}).locator('label').first().hover(); await warte(1200);
  const ziel = (await sichtbar(page).count()) ? await sichtbar(page).first().innerText() : '';
  pruefe('Automatische Optimierung: Hilfe beschreibt die Ziele', /Automatische Optimierung/.test(ziel) && /Intelligente Automatik/.test(ziel), ziel.slice(0, 300));
  if (bilder) await page.screenshot({path: path.join(bilder, 'tooltip-optimierung.png')});
} catch (e) {
  pruefe('Ablauf', false, String(e));
} finally {
  await browser?.close().catch(() => {});
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']);
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
