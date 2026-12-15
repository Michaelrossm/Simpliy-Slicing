// Echte EXE und Engine: „Gemischt“ setzt am Stützen-Testteil Knotenblech/Fächer ein, ohne Stützbahnen in der Luft.
// Aufruf: node tools/e2e/stuetzen-gemischt.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>] [--modell <STL>] [--bilder <Ordner>] [--skala <Prozent>] [--gcode <Datei>]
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
  await page.locator('[data-action=select-tool][data-tool=supports]').first().click();
  await page.waitForSelector('[data-action=support-generate]:not([disabled])', {timeout: 60000});
  await page.locator('[data-action=support-style][data-style=auto]').click(); await warte(700);
  // Knotenblech und Fächer sind voreingestellt an (12 mm / 120 mm²); --knotenblech setzt die Werte ausdrücklich, --ohne-reparatur schaltet die Reparatur nach dem Slicen ab.
  if (process.argv.includes('--knotenblech') || process.argv.includes('--ohne-reparatur') || process.argv.includes('--ohne-knotenblech') || process.argv.includes('--ohne-baum') || process.argv.includes('--bohrung')) {
    if (await page.locator('[data-action=support-fold][aria-expanded=false]').count()) await page.locator('[data-action=support-fold]').click();
    await page.locator('[data-action=support-tab][data-group=place][data-tab=rules]').click(); await warte(500);
    if (process.argv.includes('--knotenblech')) for (const [k, v] of [['gussetReach', '12'], ['fanArea', '120']]) { const f = page.locator(`[data-support-setting=${k}]`); await f.fill(v); await f.press('Tab'); await warte(700); }
    if (process.argv.includes('--ohne-knotenblech')) for (const k of ['gussetReach', 'fanArea']) { const f = page.locator('[data-support-setting=' + k + ']'); await f.fill('0'); await f.press('Tab'); await warte(700); }
    if (process.argv.includes('--bohrung')) { await page.locator('[data-support-setting=allowBoreFan]').check(); await warte(700); }
    if (process.argv.includes('--ohne-baum')) { await page.locator('[data-support-setting=allowTree]').uncheck(); await warte(700); }
    if (process.argv.includes('--ohne-reparatur')) { await page.locator('[data-support-setting=repairFloating]').uncheck(); await warte(700); }
  }
  await page.evaluate(() => { window.__dauer = []; const alt = window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__); window.__TAURI_INTERNALS__.invoke = (n, a, o) => { const t = performance.now(); return alt(n, a, o).finally(() => window.__dauer.push([n, Math.round(performance.now() - t), Math.round(t)])); }; });
  const tStart = Date.now();
  await page.locator('[data-action=support-generate]').click();
  await page.waitForFunction(() => /\d+ von \d+ Stützen erzeugt/.test(document.body.innerText), null, {timeout: 120000}).catch(() => {});
  console.log('INFO Tempo: Meldung "Stützen erzeugt" nach ' + (Date.now() - tStart) + ' ms');
  await page.waitForFunction(() => Number(/Stützen\s*(\d+) \(\d+ manuell\)/.exec(document.body.innerText)?.[1] ?? 0) > 0, null, {timeout: 120000});
  console.log('INFO Tempo: bis die Stützen angezeigt werden ' + (Date.now() - tStart) + ' ms');
  await warte(8000);
  console.log('INFO Aufrufe (Name, Dauer ms, Start ms): ' + JSON.stringify((await page.evaluate(() => window.__dauer)).filter(d => /support/.test(d[0]))));
  const stile = () => {
    const zahl = {};
    const gehe = o => { if (Array.isArray(o)) o.forEach(gehe); else if (o && typeof o === 'object') { if (typeof o.style === 'string' && 'surfaceZ' in o) zahl[o.style] = (zahl[o.style] || 0) + 1; else Object.values(o).forEach(gehe); } };
    gehe(JSON.parse(fs.readFileSync(datei, 'utf8')).models[0]);
    return zahl;
  };
  const zahl = stile();
  const text = (await page.locator('.dock-panel').innerText()).replace(/\s+/g, ' ');
  console.log('INFO Stützarten', JSON.stringify(zahl));
  console.log('INFO Übersicht', text.slice(text.indexOf('Übersicht'), text.indexOf('Übersicht') + 600));
  if (bilder) await page.screenshot({path: path.join(bilder, 'gemischt.png')});
  const erwartet = process.argv.includes('--knotenblech');
  const ohneBaum = process.argv.includes('--ohne-baum');
  if (ohneBaum) pruefe('Baum gesperrt: kein Baum in der Auswahl', !zahl.tree && (zahl.pillar || 0) > 0, JSON.stringify(zahl));
  pruefe(erwartet ? 'eingeschaltet setzt „Gemischt“ Knotenblech oder Fächer ein' : 'voreingestellt erzeugt „Gemischt“ Stützen (Knotenblech und Fächer dürfen vorkommen)', erwartet ? (zahl.gusset || 0) + (zahl.fan || 0) > 0 : Object.keys(zahl).length > 0, JSON.stringify(zahl));
  // Diagnose: den an den Rust-Kern übergebenen Auftrag mitschreiben (zum Nachstellen ohne Oberfläche).
  if (arg('--auftrag')) page.on('request', r => { if (r.url().includes('slice_preview')) fs.writeFileSync(arg('--auftrag'), r.postData() || ''); });
  const start = Date.now();
  await page.locator('[data-action=slice-now]').click();
  let g = '', meldung = '';
  for (let i = 0; i < 420 && !g; i++) {
    await warte(1000);
    if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click();
    else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) { meldung = await page.locator('.app-dialog').first().innerText(); console.log('INFO Rückfrage', meldung.replace(/\s+/g, ' ').slice(0, 400)); await page.locator('.app-dialog [data-action=dlg-ok]').click(); }
    if (await page.locator('[data-action=cancel-slice]').count()) continue;
    const f = fs.existsSync(vorschau) ? fs.readdirSync(vorschau).map(n => path.join(vorschau, n)).find(n => n.endsWith('.gcode') && fs.statSync(n).mtimeMs > start) : null;
    if (f) { await warte(1500); g = fs.readFileSync(f, 'utf8'); }
  }
  // Die Stützkontrolle läuft nach der Vorschau; erst ihre Meldung zählt.
  for (let i = 0; i < 180 && !/\d+ von \d+ Stützen erzeugt/.test(await page.locator('body').innerText()); i++) await warte(1000);
  const status = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  const bekannt = 0;
  const schwebend = Number(/(\d+) schwebende Stellen/.exec(status)?.[1] ?? 0);
  pruefe('Stützkontrolle ist gelaufen', /\d+ von \d+ Stützen erzeugt/.test(status), status.slice(-300));
  pruefe(`keine neuen Stützbahnen in der Luft (${schwebend}, bekannt ${bekannt})`, schwebend <= bekannt && (bekannt || !/in der Luft/.test(status)), /\d+ (Stützbahnen[^…]{0,120}|schwebende Stellen)/.exec(status)?.[0]);
  console.log('INFO Luft-Stellen', /Stützbahnen hängen in der Luft:[^·]{0,260}/.exec(status)?.[0] || 'keine');
  // Verschmolzene Bahnen sind ein Befund, kein Nebengeräusch.
  const verschmolzen = Number(/(\d+) eigene Stützbahnen verschmelzen/.exec(status)?.[1] ?? 0);
  pruefe(`keine unbeabsichtigt verschmolzenen Bahnen (${verschmolzen})`, verschmolzen === 0, /\d+ eigene Stützbahnen verschmelzen[^…]{0,160}/.exec(status)?.[0]);
  pruefe('mit diesen Stützen slict die echte Engine', g.length > 1000, status.slice(-500));
  console.log('INFO Prüfung', /\d+ von \d+ Stützen erzeugt.{0,200}/.exec(status)?.[0] || '', '|', /[^·]{0,80}(Knotenblech(en)?\/Fächer[^·]{0,120}|Fächer\/Knotenbleche[^·]{0,120})/.exec(status)?.[0] || 'keine Ersatz-Meldung');
  console.log('INFO Status', /(Vorschau bereit[^·]{0,160})/.exec(status)?.[1] || '');
  const zeit = /estimated printing time \(normal mode\) = (.+)/.exec(g)?.[1], filament = /filament used \[g\] = (.+)/.exec(g)?.[1];
  if (arg('--gcode')) fs.writeFileSync(arg('--gcode'), g);
  console.log('INFO Druckzeit', zeit, 'Filament g', filament);
  if (bilder) await page.screenshot({path: path.join(bilder, 'gemischt-gcode.png')});
} catch (e) {
  pruefe('Ablauf', false, String(e));
} finally {
  await browser?.close().catch(() => {});
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']);
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
