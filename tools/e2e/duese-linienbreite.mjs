// Praktischer Test in der echten EXE mit der echten Engine: automatische Linienbreite (Schalter, Faktor) und Auto-Konfiguration „Düsendurchmesser“.
// Arbeitsbereich: neutral erzeugt (_arbeitsbereich.mjs, Engine über SIMPLIY_TEST_ENGINE) oder --arbeitsbereich <Datei>.
// Aufruf: node tools/e2e/duese-linienbreite.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>]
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
const warte = ms => new Promise(resolve => setTimeout(resolve, ms));
const port = await new Promise(resolve => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => resolve(port)); }); });
const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
const quelle = testArbeitsbereich(arg('--arbeitsbereich'));
const ws = JSON.parse(fs.readFileSync(quelle, 'utf8'));
const datei = path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json');
const drucker = ws.printers.find(p => p.name === 'MK3S-Reprap') || ws.printers[0];
for (const p of ws.processes) if (!ws.printers.some(x => x.id === p.printer_id)) p.printer_id = drucker.id;
delete ws.nozzle_scheme;
drucker.nozzle_auto = false; // Geprüft wird die automatische Linienbreite; die Düsenwerte (eigener Test: duese-werte) würden sie ersetzen.
ws.auto_categories = (ws.auto_categories || []).filter(c => c.id !== 'nozzle');
ws.presets = (ws.presets || []).filter(p => p.kind !== 'nozzle');
fs.mkdirSync(path.dirname(datei), {recursive: true});
fs.writeFileSync(datei, JSON.stringify(ws));
const vorschau = path.join(os.tmpdir(), 'SimpliySlicing', 'preview');
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
const ergebnisse = [];
let browser;
const pruefe = (name, ok, detail = '') => { ergebnisse.push({name, ok: Boolean(ok)}); console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${detail && !ok ? ` — ${detail}` : ''}`); };
const arbeitsbereich = () => JSON.parse(fs.readFileSync(datei, 'utf8'));
const neuesteGcode = vonZeit => {
  try { return fs.readdirSync(vorschau).map(f => path.join(vorschau, f)).filter(f => /\.gcode$/.test(f) && fs.statSync(f).mtimeMs > vonZeit).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null; } catch { return null; }
};
const einstellung = (text, key) => (text.match(new RegExp(`^; ${key} = (.*)$`, 'm')) || [])[1];

async function slicen(page) {
  const start = Date.now();
  if (!(await page.locator('[data-action=slice-now]').count())) { await page.locator('[data-action=model-view]').first().click(); await warte(800); }
  await page.locator('[data-action=slice-now]').click();
  for (let i = 0; i < 240; i++) {
    await warte(1000);
    if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click();
    else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
    const g = neuesteGcode(start - 1000);
    if (g && !(await page.locator('[data-action=cancel-slice]').count())) { await warte(1500); return fs.readFileSync(g, 'utf8'); }
  }
  return null;
}
async function einstellungOeffnen(page, schluessel) {
  await page.locator('[data-action=open-process]').first().click(); await warte(900);
  await page.locator('[data-live=search]').first().fill(schluessel); await warte(500);
  await page.locator(`[data-action=goto-setting][data-key="${schluessel}"]`).first().click(); await warte(600);
}

try {
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  // 1. Auto-Konfiguration „Düsendurchmesser“ wird einmalig angelegt (nach dem Laden der Engine-Basis)
  let w = null;
  for (let i = 0; i < 40; i++) { await warte(1000); w = arbeitsbereich(); if (w.nozzle_scheme >= 1) break; }
  const duesen = (w.presets || []).filter(p => p.kind === 'nozzle');
  pruefe('Auto-Konfiguration „Düsendurchmesser“ angelegt (6 Optionen 0,25 … 1 mm)', w.nozzle_scheme >= 1 && duesen.map(p => p.values.nozzle_diameter).join() === '0.25,0.4,0.5,0.6,0.8,1', JSON.stringify(duesen.map(p => p.name)));
  pruefe('Kategorie steht vor „Material“, nozzle_diameter ist ihr zugewiesen', (w.auto_categories || []).map(c => c.id).join().includes('nozzle,material') && w.auto_keys?.nozzle_diameter === 'nozzle', JSON.stringify(w.auto_categories));
  const vorher = ws.processes.find(p => p.id === ws.active_process_id);
  pruefe('Vorhandene Prozesswerte unverändert (Düse und Schichthöhe)', JSON.stringify([w.processes.find(p => p.id === vorher.id).values.nozzle_diameter, w.processes.find(p => p.id === vorher.id).values.layer_height]) === JSON.stringify([vorher.values.nozzle_diameter, vorher.values.layer_height]));
  // 2. Linienbreite automatisch (Standard): 120 % der Düse
  const duese = Number(String(vorher.values.nozzle_diameter ?? drucker.settings.nozzle_diameter).split(/[;,]/)[0]);
  const an = await slicen(page);
  pruefe('Slicen mit automatischer Linienbreite (Standard)', Boolean(an));
  const breiten = an ? ['perimeter_extrusion_width', 'infill_extrusion_width', 'first_layer_extrusion_width'].map(k => einstellung(an, k)) : [];
  pruefe('Alle Extrusionsbreiten in der Engine = 120 %', breiten.length === 3 && breiten.every(b => b === '120%'), JSON.stringify(breiten));
  const gemessen = an ? [...new Set([...an.matchAll(/^;WIDTH:([\d.]+)/gm)].map(m => Number(m[1])))] : [];
  pruefe(`Gedruckte Bahnbreite ≈ 120 % der Düse (${(duese * 1.2).toFixed(2)} mm) bei Außenwänden/Füllung`, gemessen.some(b => Math.abs(b - duese * 1.2) < 0.03), JSON.stringify(gemessen.slice(0, 12)));
  // 3. Schalter in der Oberfläche
  await einstellungOeffnen(page, 'simpliy.auto_width');
  const schalter = page.locator('[data-setting="simpliy.auto_width"]').first();
  pruefe('Schalter „Linienbreite automatisch“ in der Oberfläche, standardmäßig an', await schalter.isChecked());
  await schalter.uncheck(); await warte(800);
  await page.locator('[data-action=accept-process]').click(); await warte(1500);
  const aus = await slicen(page);
  const einzel = aus ? einstellung(aus, 'perimeter_extrusion_width') : null;
  pruefe('Schalter aus: die eigenen Einzelwerte gelten wieder (nicht 120 %)', aus && einzel !== '120%', String(einzel));
  w = arbeitsbereich();
  pruefe('Schalter im Prozess gespeichert (simpliy.auto_width = false)', w.processes.some(p => p.values?.['simpliy.auto_width'] === false));
  // 4. Faktor ändern
  await einstellungOeffnen(page, 'simpliy.auto_width_percent');
  await page.locator('[data-setting="simpliy.auto_width"]').first().check(); await warte(400);
  const faktor = page.locator('[data-setting="simpliy.auto_width_percent"]').first();
  await faktor.fill('150'); await faktor.blur(); await warte(900);
  await page.locator('[data-action=accept-process]').click(); await warte(1500);
  const f150 = await slicen(page);
  pruefe('Faktor 150 %: Engine bekommt 150 %', f150 && einstellung(f150, 'perimeter_extrusion_width') === '150%', String(f150 && einstellung(f150, 'perimeter_extrusion_width')));
} catch (fehler) {
  pruefe('Ablauf ohne Ausnahme', false, fehler.stack || fehler.message);
} finally {
  try { await browser?.close(); } catch {}
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F'], {stdio: 'ignore'});
  await warte(700);
  try { fs.rmSync(daten, {recursive: true, force: true}); } catch { /* Temp-Ordner noch gesperrt: unkritisch */ }
}
const schlecht = ergebnisse.filter(r => !r.ok);
console.log(`\n${ergebnisse.length - schlecht.length} von ${ergebnisse.length} Prüfungen bestanden.`);
process.exit(schlecht.length ? 2 : 0);
