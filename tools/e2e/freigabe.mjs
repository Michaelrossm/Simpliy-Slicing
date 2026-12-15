// Echte EXE, echte Engine, echte Rust-Befehle: Export, G-Code-Editor, Upload und Druckstart teilen eine Freigabe.
// Aufruf: node tools/e2e/freigabe.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>] [--modell <STL>] (Standard: 50 %, 37° gedreht)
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
ws.processes = [prozess]; ws.active_process_id = prozess.id; ws.active_printer_id = drucker.id;
ws.models = [{id: 'e2e-s', name: 'Teil', path: modell, plate: ws.ui.active_plate, process: prozess.id}];
ws.ui.selected_model_id = 'e2e-s'; ws.ui.dock_open = false;
const skala = 50;
ws.models[0].scale = [skala, skala, skala];
ws.models[0].rotation = [0, 0, 37];
const datei = path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json');
fs.mkdirSync(path.dirname(datei), {recursive: true});
fs.writeFileSync(datei, JSON.stringify(ws));
const vorschau = path.join(os.tmpdir(), 'SimpliySlicing', 'preview');

const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => r(port)); }); });
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
let browser;
try {
  for (let i = 0; i < 100 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(300); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(6000);
  await page.locator('[data-action=select-tool][data-tool=supports]').first().click();
  await page.waitForSelector('[data-action=support-generate]:not([disabled])', {timeout: 60000});
  await page.locator('[data-action=support-style][data-style=auto]').click(); await warte(700);
  // Knotenblech und Fächer sind voreingestellt aus; --knotenblech schaltet sie ein, --ohne-reparatur schaltet die Reparatur nach dem Slicen ab.
  if (process.argv.includes('--knotenblech') || process.argv.includes('--ohne-reparatur')) {
    if (await page.locator('[data-action=support-fold][aria-expanded=false]').count()) await page.locator('[data-action=support-fold]').click(); await page.locator('[data-action=support-tab][data-group=place][data-tab=rules]').click(); await warte(500);
    if (process.argv.includes('--knotenblech')) for (const [k, v] of [['gussetReach', '12'], ['fanArea', '120']]) { const f = page.locator(`[data-support-setting=${k}]`); await f.fill(v); await f.press('Tab'); await warte(700); }
    if (process.argv.includes('--ohne-reparatur')) { await page.locator('[data-support-setting=repairFloating]').uncheck(); await warte(700); }
  }
  await page.locator('[data-action=support-generate]').click();
  await page.waitForFunction(() => Number(/Stützen\s*(\d+) \(\d+ manuell\)/.exec(document.body.innerText)?.[1] ?? 0) > 0, null, {timeout: 120000});
  await warte(8000);
  const ruf = (name, args) => page.evaluate(async ([n, x]) => { try { return {ok: await window.__TAURI__.core.invoke(n, x)}; } catch (e) { return {fehler: String(e)}; } }, [name, args]);
  const slicen = async () => {
    const start = Date.now();
    await page.locator('[data-action=slice-now]').click();
    for (let i = 0; i < 300; i++) {
      await warte(1000);
      if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click();
      else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
      if (await page.locator('[data-action=cancel-slice]').count()) continue;
      if (/\d+ von \d+ Stützen erzeugt/.test(await page.locator('body').innerText())) break;
    }
    await warte(2000);
    return fs.readdirSync(vorschau).map(n => path.join(vorschau, n)).filter(n => n.endsWith('.gcode') && fs.statSync(n).mtimeMs > start).sort((x, y) => fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs)[0];
  };
  const ziel = name => path.join(daten, name);
  const drucker2 = {kind: 'duet', address: 'http://192.0.2.1', secret: ''};
  const versuche = async (datei, text, prefix) => ({
    export: await ruf('export_preview', {source: datei, output: ziel(prefix + '-export.gcode')}),
    editor: await ruf('gcode_save_new', {text, target: ziel(prefix + '-editor.gcode'), source: datei}),
    senden: await ruf('printer_upload', {target: drucker2, path: datei, name: 'teil.gcode', start: false}),
    start: await ruf('printer_upload', {target: drucker2, path: datei, name: 'teil.gcode', start: true}),
  });
  const gesperrt = r => /Nicht freigegeben/.test(r.fehler || '');

  // 1. Ohne Reparatur: schwebende Bahnen, kein Weg gibt die Datei heraus.
  if (await page.locator('[data-action=support-fold][aria-expanded=false]').count()) await page.locator('[data-action=support-fold]').click(); await page.locator('[data-action=support-tab][data-group=place][data-tab=rules]').click(); await warte(500);
  await page.locator('[data-support-setting=repairFloating]').uncheck(); await warte(900);
  let datei = await slicen();
  let text = fs.readFileSync(datei, 'utf8');
  let r = await versuche(datei, '; nur ein Kommentar\n' + text, 'zu');
  for (const [weg, antwort] of Object.entries(r)) pruefe(`gesperrter Stand: ${weg} verweigert`, gesperrt(antwort), JSON.stringify(antwort).slice(0, 200));
  pruefe('gesperrter Stand: keine Datei geschrieben', !fs.existsSync(ziel('zu-export.gcode')) && !fs.existsSync(ziel('zu-editor.gcode')));

  // 2. Mit Reparatur: frei; Änderungen im Editor brauchen eine neue gültige Prüfung.
  // Nach dem Slicen zeigt die Oberfläche die Vorschau: zurück ins Stützenwerkzeug.
  await page.getByRole('button', {name: 'Vorschaumodus verlassen'}).click(); await warte(1500);
  if (!await page.locator('[data-support-setting=repairFloating]').isVisible()) {
    await page.locator('[data-action=select-tool][data-tool=supports]').first().click(); await warte(1200);
    if (!await page.locator('[data-support-setting=repairFloating]').isVisible()) { if (await page.locator('[data-action=support-fold][aria-expanded=false]').count()) await page.locator('[data-action=support-fold]').click(); await page.locator('[data-action=support-tab][data-group=place][data-tab=rules]').click(); await warte(700); }
  }
  await page.locator('[data-support-setting=repairFloating]').check(); await warte(900);
  datei = await slicen();
  text = fs.readFileSync(datei, 'utf8');
  r = await versuche(datei, '; nur ein Kommentar\n' + text, 'frei');
  pruefe('freier Stand: Export und Editor speichern', !r.export.fehler && !r.editor.fehler, JSON.stringify([r.export, r.editor]).slice(0, 300));
  pruefe('freier Stand: Senden scheitert erst an der Verbindung', !gesperrt(r.senden) && !!r.senden.fehler, JSON.stringify(r.senden).slice(0, 200));
  let schicht = 0;
  const loch = text.split('\n').map(z => { if (z.startsWith(';LAYER_CHANGE')) schicht++; return schicht >= 100 && schicht < 110 && /^G1 .* E-?[0-9.]/.test(z) ? '' : z; }).join('\n');
  let a = await ruf('gcode_save_new', {text: loch, target: ziel('loch.gcode'), source: datei});
  pruefe('Editor: entfernte Bahnen werden neu geprüft und abgelehnt', gesperrt(a) && !fs.existsSync(ziel('loch.gcode')), JSON.stringify(a).slice(0, 300));
  a = await ruf('gcode_save_new', {text: text.replace(/^;TYPE:Support material$/m, ';TYPE:Perimeter'), target: ziel('art.gcode'), source: datei});
  pruefe('Editor: geänderte Bahnkennzeichnung wird abgelehnt', gesperrt(a), JSON.stringify(a).slice(0, 200));
  a = await ruf('gcode_save_new', {text, target: ziel('ohne.gcode'), source: null});
  pruefe('Editor: ohne Ausgangsdatei keine übernommene Freigabe', gesperrt(a), JSON.stringify(a).slice(0, 200));
  fs.appendFileSync(ziel('frei-export.gcode'), 'G1 X1 E1\n');
  a = await ruf('printer_upload', {target: drucker2, path: ziel('frei-export.gcode'), name: 'teil.gcode', start: false});
  pruefe('außerhalb veränderte Datei wird nicht gesendet', gesperrt(a), JSON.stringify(a).slice(0, 200));
} catch (e) {
  pruefe('Ablauf', false, String(e));
} finally {
  await browser?.close().catch(() => {});
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']);
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
