// Echte EXE und Engine: Düsenwerte als feste Liste; für einen eigenen Prusa-Drucker eingeschaltet wirken sie im G-Code (0,6-mm-Düse).
// Aufruf: node tools/e2e/duese-werte.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>] [--bilder <Ordner>]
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
const duese = Number(arg('--duese') || 0.6), schicht = Number(arg('--schicht') || 0.2);
const {NOZZLE_KEYS} = await import('../../frontend/core/nozzle-sets.js');
const soll = JSON.parse(fs.readFileSync(new URL('../../frontend/nozzle-defaults.json', import.meta.url), 'utf8'))['prusa30-prusa-mk3s-mk3s'].sizes[String(duese)];
const komma = v => String(v).replace('.', ',');
const andere = duese === 0.25 ? '0.6' : '0.25';
if (bilder) fs.mkdirSync(bilder, {recursive: true});
const {chromium} = createRequire(path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'x.js'))('playwright');
const warte = ms => new Promise(r => setTimeout(r, ms));
let fehler = 0, gesamt = 0;
const pruefe = (name, ok, detail = '') => { gesamt++; if (!ok) fehler++; console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${!ok && detail ? ` — ${detail}` : ''}`); };

const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
const ws = JSON.parse(fs.readFileSync(testArbeitsbereich(arg('--arbeitsbereich')), 'utf8'));
const prozess = ws.processes.find(p => p.name === 'MK3S RRF Test') || ws.processes.find(p => p.values);
const drucker = ws.printers.find(p => p.id === prozess.printer_id) || ws.printers[0];
Object.assign(drucker, {name: 'MK3S-Reprap', manufacturer: 'Prusa', model: 'MK3', nozzle_auto: false});
delete drucker.nozzle_sets; delete drucker.catalog_id;
prozess.printer_id = drucker.id;
Object.assign(prozess.values, {nozzle_diameter: duese, layer_height: schicht});
delete prozess.nozzle_id; delete prozess.zone;
for (const k of Object.keys(prozess.origins || {})) if (NOZZLE_KEYS.includes(k) || /layer_height|auto_width/.test(k)) delete prozess.origins[k];
ws.processes = [prozess]; ws.active_process_id = prozess.id; ws.active_printer_id = drucker.id; // Eine Offset-Regel, die weit unter die Mindesttemperatur und unter 0 rechnen würde
prozess.e2egrenze_id = 'tief'; // eigene Auto-Konfiguration, damit der Düsenreiter selbst ohne Regeln bleibt
ws.auto_offsets = [{cat: 'e2egrenze', option: 'tief', items: [{key: 'temperature', delta: -150, mode: 'delta', enabled: true}, {key: 'first_layer_temperature', delta: -400, mode: 'delta', enabled: true}]}];
delete ws.ui.min_auto_temp;
for (const k of ['temperature', 'first_layer_temperature']) { prozess.values[k] = Array.isArray(prozess.values[k]) ? prozess.values[k].map(() => 230) : 230; if (prozess.origins) delete prozess.origins[k]; }
ws.models = [{id: 'e2e-w', name: 'Würfel', path: path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl'), plate: ws.ui.active_plate, process: prozess.id}];
const datei = path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json');
fs.mkdirSync(path.dirname(datei), {recursive: true});
fs.writeFileSync(datei, JSON.stringify(ws));
const gespeichert = () => JSON.parse(fs.readFileSync(datei, 'utf8')).printers.find(p => p.id === drucker.id);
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
  async function slicen() {
    const start = Date.now();
    if (!(await page.locator('[data-action=slice-now]').count())) { await page.locator('[data-action=model-view]').first().click(); await warte(800); }
    await page.locator('[data-action=slice-now]').click();
    for (let i = 0; i < 120; i++) {
      await warte(1000);
      if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click();
      else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
      if (await page.locator('[data-action=cancel-slice]').count()) continue;
      const f = fs.existsSync(vorschau) ? fs.readdirSync(vorschau).map(n => path.join(vorschau, n)).find(n => n.endsWith('.gcode') && fs.statSync(n).mtimeMs > start) : null;
      if (f) { await warte(1500); return fs.readFileSync(f, 'utf8'); }
    }
    return '';
  }
  /** Von der Engine im G-Code genannte Außenwandbreite. */
  const breite = g => Number(/^; external perimeters extrusion width = ([\d.]+)mm/m.exec(g)?.[1]);
  const ohne = breite(await slicen());
  if (!(await page.locator('[data-action=open-process]').count())) { await page.locator('[data-action=model-view]').first().click(); await warte(800); }
  await page.locator('[data-action=open-process]').first().click(); await warte(1000);
  await page.locator('[data-action=tab][data-tab="Düse"]').click(); await warte(800);
  const feld = k => page.locator(`[data-nozzle-key=${k}]`);
  const ergebnis = k => page.locator(`[data-nozzle-result=${k}]`).getAttribute('data-value');
  pruefe(`feste Liste: je Wert ein Offset-Feld mit 0, ohne Parameterauswahl`, await page.locator('[data-nozzle-result]').count() === NOZZLE_KEYS.length && await feld('external_perimeter_speed').inputValue() === '0' && await page.locator('[data-field=offset-add-param]').isVisible() === false);
  pruefe('abgeschaltet bleibt abgeschaltet', !(await page.locator('[data-nozzle-auto]').isChecked()));
  await page.locator('[data-nozzle-auto]').check(); await warte(800);
  const chip = await page.locator('[data-nozzle-result=external_perimeter_speed]').innerText();
  pruefe(`Düsen-Offset wird automatisch gerechnet und farbig gezeigt (${chip.replace(/\s+/g, ' ')})`, await ergebnis('external_perimeter_speed') === komma(soll.external_perimeter_speed) && await page.locator('[data-nozzle-result=external_perimeter_speed] .nozzle-offset').count() === 1, chip);
  await feld('perimeter_speed').fill('-4'); await feld('perimeter_speed').dispatchEvent('change'); await warte(800);
  const mitOffset = await ergebnis('perimeter_speed');
  pruefe(`eigener Offset rechnet auf den Düsenwert (${soll.perimeter_speed} − 4 = ${mitOffset})`, Number(mitOffset) === Number(soll.perimeter_speed) - 4, mitOffset);
  if (bilder) await page.screenshot({path: path.join(bilder, 'duese-reiter.png')});
  await page.locator('[data-field=nozzle-size]').selectOption(andere); await warte(700);
  pruefe('andere Düse ansehen zeigt deren Werte', await ergebnis('external_perimeter_extrusion_width') === (andere === '0.6' ? '0,65' : '0,25'));
  await page.locator('[data-field=nozzle-size]').selectOption(String(duese)); await warte(700);
  await page.locator('[data-action=tab][data-tab="Geschwindigkeiten"]').click(); await warte(800);
  pruefe('andere Reiter markieren von der Düse veränderte Werte in Düsenfarbe', await page.locator('.process-dialog .nozzle-note .nozzle-offset').count() > 0 && await page.locator('.process-dialog .s-row .src.nozzle').count() > 0);
  if (bilder) await page.screenshot({path: path.join(bilder, 'geschwindigkeiten.png')});
  await page.locator('[data-action=accept-process]').click(); await warte(1500);
  const letzter = await slicen();
  const mit = breite(letzter);
  pruefe(`Engine druckt die Außenwand mit dem Herstellerwert (${ohne} → ${mit} mm)`, Math.abs(mit - Number(soll.external_perimeter_extrusion_width)) < 0.011 && Math.abs(ohne - Number(soll.external_perimeter_extrusion_width)) > 0.015, `${ohne} ${mit}`);
  const tempo = /^; external_perimeter_speed = (.+)$/m.exec(letzter)?.[1];
  pruefe(`Engine erhält die Herstellergeschwindigkeit der Außenwand (${tempo} mm/s)`, tempo === soll.external_perimeter_speed, String(tempo));
  const warm = [...letzter.matchAll(/^(?:M104|M109|M568|G10) (?:[TP]\d+ )?S(\d+)/gm)].map(m => Number(m[1])).filter(n => n > 0);
  pruefe(`Offsets senken die Düsentemperatur nicht unter 185 °C (kleinste im G-Code: ${Math.min(...warm)})`, warm.length > 0 && Math.min(...warm) === 185, JSON.stringify([...new Set(warm)]));
  pruefe(`eigener Offset kommt in der Engine an (Innenwände ${/^; perimeter_speed = (.+)$/m.exec(letzter)?.[1]} mm/s)`, Number(/^; perimeter_speed = (.+)$/m.exec(letzter)?.[1]) === Number(soll.perimeter_speed) - 4);
  pruefe('Einstellung im Drucker gespeichert', gespeichert().nozzle_auto === true);
} catch (e) {
  pruefe('Ablauf', false, String(e));
} finally {
  await browser?.close().catch(() => {});
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']);
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
