// Echte EXE und Engine: Stützen automatisch erzeugen, von Hand ergänzen, zwischen den Reitern wechseln, Teile entfernen, erneut erzeugen und slicen.
// Aufruf: node tools/e2e/stuetzen-manuell-auto.mjs [--exe <Pfad>] [--bilder <Ordner>]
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
if (arg('--schicht')) prozess.values.layer_height = Number(arg('--schicht'));
if (arg('--duese')) { const d = Number(arg('--duese')); drucker.nozzle = d; for (const werte of [drucker.settings, prozess.values]) if (werte && 'nozzle_diameter' in werte) werte.nozzle_diameter = d; }
ws.processes = [prozess]; ws.active_process_id = prozess.id; ws.active_printer_id = drucker.id;
ws.models = [{id: 'e2e-s', name: 'Teil', path: modell, plate: ws.ui.active_plate, process: prozess.id}];
ws.ui.selected_model_id = 'e2e-s'; ws.ui.dock_open = false;
const skala = Number(arg('--skala') || 100);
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
  if (!browser) throw Error('Keine Verbindung zur App (Prozess beendet: ' + kind.exitCode + ', Signal ' + kind.signalCode + ', Daten ' + daten + ').');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(6000);
  const bild = n => (bilder ? page.screenshot({path: path.join(bilder, 'manuell-auto-' + n + '.png')}) : null);
  const zaehl = async () => { const t = await page.locator('body').innerText(); const m = /Stützen\s*(\d+) \((\d+) manuell\)/.exec(t); return m ? [Number(m[1]), Number(m[2])] : null; };
  await page.locator('[data-action=select-tool][data-tool=supports]').first().click();
  await page.waitForSelector('[data-action=support-generate]:not([disabled])', {timeout: 60000});
  console.log('Vorauswahl aktiv:', await page.locator('.style-card.active').innerText());
  await page.locator('[data-action=support-generate]').click();
  await page.waitForFunction(() => /Stützen\s*[1-9]\d* \(\d+ manuell\)/.test(document.body.innerText), null, {timeout: 300000});
  await warte(3000);
  const a1 = await zaehl(); pruefe('automatisch erzeugt', a1 && a1[0] > 0 && a1[1] === 0, JSON.stringify(a1)); await bild('1-auto');
  await page.locator('[data-action=support-tab][data-group=view][data-tab=manual]').click(); await warte(600);
  pruefe('Manuell: kein Erzeugen-Knopf, Werkzeuge da', (await page.locator('[data-action=support-generate]').count()) === 0 && (await page.locator('[data-action=support-mode]').count()) >= 7);
  pruefe('Stützen nach Wechsel erhalten', JSON.stringify(await zaehl()) === JSON.stringify(a1), JSON.stringify(await zaehl()));
  await bild('2-manuell');
  // Stütze setzen: Raster über die 3D-Fläche abklopfen
  await page.locator('[data-action=support-mode][data-mode=add]').click(); await warte(400);
  const box = await page.locator('canvas').first().boundingBox();
  let gesetzt = null;
  for (const fy of [0.55, 0.65, 0.75, 0.85, 0.45]) { for (const fx of [0.2, 0.35, 0.5, 0.65, 0.8]) {
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy); await warte(900);
    const z = await zaehl(); if (z && z[1] > 0) { gesetzt = [fx, fy, z]; break; } } if (gesetzt) break; }
  pruefe('Stütze von Hand gesetzt', !!gesetzt, JSON.stringify(gesetzt)); await bild('3-gesetzt');
  const nachSetzen = await zaehl();
  // Form im Reiter „Manuell“ ändern: gilt für neue Stützen, die vorhandenen automatischen bleiben unberührt
  await page.locator('[data-action=support-style]:not(.active)').first().click(); await warte(6000);
  const meldung = (await page.locator('#toast:not([hidden])').allInnerTexts()).join(' ');
  pruefe('Formwechsel in „Manuell“ erzeugt nichts neu', !/neu erzeugt/.test(meldung) && JSON.stringify(await zaehl()) === JSON.stringify(nachSetzen), JSON.stringify([nachSetzen, await zaehl(), meldung]));
  // zurück zu Automatisch und neu erzeugen: manuelle muss bleiben
  await page.locator('[data-action=support-tab][data-group=view][data-tab=auto]').click(); await warte(600);
  pruefe('Auto: Erzeugen-Knopf wieder da', (await page.locator('[data-action=support-generate]').count()) === 1);
  await page.locator('[data-action=support-generate]').click(); await warte(12000);
  const a2 = await zaehl(); pruefe('Neu erzeugen behält die manuelle Stütze', a2 && nachSetzen && a2[1] === nachSetzen[1] && a2[1] > 0, JSON.stringify([nachSetzen, a2])); await bild('4-neu');
  // nur automatische entfernen
  await page.locator('[data-action=support-tab][data-group=view][data-tab=manual]').click(); await warte(500);
  await page.locator('[data-action=support-clear-auto]').click(); await warte(1500);
  const a3 = await zaehl(); pruefe('Nur die automatischen entfernt, manuelle bleibt', a3 && a3[0] === a3[1] && a3[1] > 0, JSON.stringify(a3)); await bild('5-nurmanuell');
  // alle entfernen (Automatisch-Reiter)
  await page.locator('[data-action=support-tab][data-group=view][data-tab=auto]').click(); await warte(500);
  await page.locator('[data-action=support-clear-all]').click(); await warte(1500);
  const txt = await page.locator('body').innerText(); const a4 = await zaehl();
  pruefe('Alle entfernt', !a4 || a4[0] === 0, JSON.stringify(a4) + ' ' + txt.slice(-200)); await bild('6-leer');
  // Slicen ohne Stützen, danach wieder automatisch + slicen
  await page.locator('[data-action=support-generate]').click(); await warte(12000);
  await page.locator('[data-action=slice-now]').click();
  await page.waitForFunction(() => /Vorschau bereit|von \d+ Stützen|Fehler/.test(document.body.innerText), null, {timeout: 400000}).catch(() => {});
  console.log('STATUS', (await page.locator('#job-status').innerText().catch(() => '')).slice(0, 200)); await bild('7-slice');
} catch (e) { console.log('ABBRUCH', String(e).slice(0, 400)); fehler++; }
finally { await browser?.close().catch(() => {}); try { execSync(`taskkill /PID ${kind.pid} /F`, {stdio: 'ignore'}); } catch {} }
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
try { fs.rmSync(daten, {recursive: true, force: true}); } catch {}
process.exit(fehler ? 1 : 0);
