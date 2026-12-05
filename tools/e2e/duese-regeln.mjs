// Praktischer Test in der echten EXE mit der echten Engine: Reiter „Düse“ (düsenabhängige Regeln: Faktor, Ersatzwert, Ausnahmen, Düsenwechsel, Zurücksetzen).
// Arbeitsbereich: neutral erzeugt (_arbeitsbereich.mjs, Engine über SIMPLIY_TEST_ENGINE) oder --arbeitsbereich <Datei>.
// Aufruf: node tools/e2e/duese-regeln.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>]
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
async function speichern(page) {
  await page.locator('[data-action=save-process]').first().click(); await warte(900);
  for (let i = 0; i < 3; i++) { if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) { await page.locator('.app-dialog [data-action=dlg-ok]').click(); await warte(900); } }
  await page.locator('[data-action=accept-process]').click(); await warte(1500);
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
  for (let i = 0; i < 40; i++) { await warte(1000); if (arbeitsbereich().nozzle_scheme >= 1) break; }
  const vorher = ws.processes.find(p => p.id === ws.active_process_id);
  const duese = Number(String(vorher.values.nozzle_diameter ?? drucker.settings.nozzle_diameter).split(/[;,]/)[0]);
  const wert = text => Number(String(text).split(',')[0]);
  // Rückzug aus den tatsächlichen Bewegungen (G1 E-…): größte Länge zwischen erstem und letztem Schichtwechsel. Die Zeile „; retract_length“ im G-Code ist nur das Echo der Basiskonfiguration.
  const messe = g => { const t = String(g); const von = t.indexOf(';LAYER_CHANGE'), bis = t.lastIndexOf(';LAYER_CHANGE'); let max = 0; for (const m of t.slice(von, bis).matchAll(/^G1 E-([\d.]+)/gm)) max = Math.max(max, Number(m[1])); return max || NaN; };
  const basis = await slicen(page);
  const original = messe(basis);
  pruefe('Ausgangswert aus der Engine gelesen (Rückzug)', Number.isFinite(original) && original > 0, String(original));

  // 1. Reiter „Düse“
  await page.locator('[data-action=open-process]').first().click(); await warte(900);
  await page.locator('[data-action=tab][data-tab="Düse"]').click(); await warte(700);
  await page.locator('[data-action=nozzle-rules-toggle][aria-expanded=false]').click(); await warte(600);
  const text = await page.locator('.process-dialog').innerText();
  pruefe('Reiter „Düse“ vorhanden mit Düsendurchmesser und Düsenoptionen', /Düsendurchmesser des Prozesses/.test(text) && (await page.locator('[data-field=offset-option] option').count()) >= 6, text.slice(0, 200));
  const optionen = await page.locator('[data-field=offset-option] option').evaluateAll(l => l.map(e => [e.value, e.textContent]));
  const meine = optionen.find(o => o[0] === `nozzle-${Math.round(duese * 100)}`);
  pruefe(`Option der eingestellten Düse (${duese} mm) vorhanden`, Boolean(meine), JSON.stringify(optionen));
  await page.locator('[data-field=offset-option]').selectOption(meine[0]); await warte(500);
  // 2. Standardregel: Faktor 1,5 auf den Rückzug
  await page.locator('[data-field=offset-add-param]').fill('retract_length'); await page.locator('[data-field=offset-add-param]').dispatchEvent('change'); await warte(700);
  await page.locator('[data-offset-mode="retract_length"]').selectOption('factor'); await warte(600);
  const feld = page.locator('[data-offset-delta="retract_length"]'); await feld.fill('1,5'); await feld.dispatchEvent('change'); await warte(700);
  await speichern(page);
  let w = arbeitsbereich();
  const regel = (w.auto_offsets || []).find(r => r.cat === 'nozzle' && r.option === meine[0]);
  pruefe('Regel gespeichert (Düse, Modus Faktor, 1,5)', regel && regel.items.some(i => i.key === 'retract_length' && i.mode === 'factor' && Number(i.delta) === 1.5), JSON.stringify(regel));
  const faktor = await slicen(page);
  pruefe(`Faktor wirkt in der Engine: Rückzug ${original} × 1,5`, faktor && Math.abs(messe(faktor) - original * 1.5) < 1e-3, String(faktor && einstellung(faktor, 'retract_length')));
  w = arbeitsbereich();
  pruefe('Prozesswert selbst unverändert (Regel wirkt nur beim Slicen)', JSON.stringify(w.processes.find(p => p.id === vorher.id).values.retract_length) === JSON.stringify(vorher.values.retract_length));

  // 3. Ausnahme: fester Ersatzwert für diesen Drucker
  await page.locator('[data-action=open-process]').first().click(); await warte(900);
  await page.locator('[data-action=tab][data-tab="Düse"]').click(); await warte(700);
  await page.locator('[data-field=offset-option]').selectOption(meine[0]); await warte(500);
  await page.locator('[data-field=offset-ex-param]').fill('retract_length'); await page.locator('[data-action=offset-ex-add]').click(); await warte(700);
  const exId = await page.locator('[data-ex-field=mode]').first().getAttribute('data-ex-id');
  await page.locator(`[data-ex-id="${exId}"][data-ex-field=mode]`).selectOption('fixed'); await warte(500);
  const exBetrag = page.locator(`[data-ex-id="${exId}"][data-ex-field=delta]`); await exBetrag.fill('2.5'); await exBetrag.dispatchEvent('change'); await warte(500);
  await page.locator(`[data-ex-id="${exId}"][data-ex-field=printer]`).selectOption('demo-printer'); await warte(500); // anderer Drucker: gilt hier nicht
  await speichern(page);
  const fremd = await slicen(page);
  pruefe('Ausnahme für anderen Drucker greift nicht (weiter Faktor 1,5)', fremd && Math.abs(messe(fremd) - original * 1.5) < 1e-3, String(fremd && einstellung(fremd, 'retract_length')));
  await page.locator('[data-action=open-process]').first().click(); await warte(900);
  await page.locator('[data-action=tab][data-tab="Düse"]').click(); await warte(700);
  await page.locator('[data-field=offset-option]').selectOption(meine[0]); await warte(500);
  await page.locator(`[data-ex-id="${exId}"][data-ex-field=printer]`).selectOption(drucker.id); await warte(500);
  await speichern(page);
  const eigen = await slicen(page);
  pruefe('Ausnahme für diesen Drucker ersetzt die Standardregel (fester Wert 2,5, nicht 1,5 und nicht aufsummiert)', eigen && Math.abs(messe(eigen) - 2.5) < 1e-3, String(eigen && einstellung(eigen, 'retract_length')));
  w = arbeitsbereich();
  const rule = (w.auto_offsets || []).find(r => r.cat === 'nozzle' && r.option === meine[0]);
  pruefe('Ausnahme mit Gültigkeitsbereich gespeichert', rule && rule.items.some(i => i.id === exId && i.mode === 'fixed' && i.scope?.printer === drucker.id), JSON.stringify(rule));

  // 4. Düsenwechsel: andere Düse = Regel gilt nicht; zurück = wieder vom Ausgangswert, ohne Aufsummieren
  const aendereDuese = async wertNeu => {
    await page.locator('[data-action=open-process]').first().click(); await warte(900);
    await page.locator('[data-action=tab][data-tab="Düse"]').click(); await warte(700);
    const f = page.locator('[data-setting="nozzle_diameter"]').first(); await f.fill(wertNeu); await f.blur(); await warte(1200);
    await page.locator('[data-action=accept-process]').click(); await warte(1800);
  };
  await aendereDuese('0.6');
  const andere = await slicen(page);
  pruefe('Andere Düse (0,6 mm): Regel der 0,5-mm-Option gilt nicht, Rückzug wie im Prozess', andere && Math.abs(messe(andere) - original) < 1e-6, String(andere && einstellung(andere, 'retract_length')));
  await aendereDuese(String(duese));
  const zurueck = await slicen(page);
  pruefe('Zurück zur Ausgangsdüse: wieder genau 2,5 (kein Aufsummieren nach zwei Düsenwechseln)', zurueck && Math.abs(messe(zurueck) - 2.5) < 1e-3, String(zurueck && einstellung(zurueck, 'retract_length')));

  // 5. Zurücksetzen auf Standard
  await page.locator('[data-action=open-process]').first().click(); await warte(900);
  await page.locator('[data-action=tab][data-tab="Düse"]').click(); await warte(700);
  await page.locator('[data-field=offset-option]').selectOption(meine[0]); await warte(500);
  await page.locator('[data-action=offset-reset-option]').click(); await warte(600);
  await page.locator('.app-dialog [data-action=dlg-ok]').click(); await warte(800);
  await speichern(page);
  const standard = await slicen(page);
  pruefe('Auf Standard zurückgesetzt: Rückzug wieder wie im Prozess', standard && Math.abs(messe(standard) - original) < 1e-6, String(standard && einstellung(standard, 'retract_length')));
  w = arbeitsbereich();
  // 6. Volumenstrom: Die unveränderte Engine begrenzt die Vorschübe selbst, wenn filament_max_volumetric_speed gesetzt ist (Regel: fester Wert 2 mm³/s)
  // Höchster Volumenstrom (mm³/s) der Extrusionsbewegungen aus Weg, Vorschub und Filamentmenge (relative Extrusion, wie die Engine sie schreibt)
  const maxVorschub = g => {
    const t = String(g), d = Number(einstellung(t, 'filament_diameter')) || 1.75, flaeche = Math.PI * d * d / 4;
    const absolut = einstellung(t, 'use_relative_e_distances') === '0';
    let x = 0, y = 0, e0 = 0, fv = 0, max = 0;
    const von = t.indexOf(';LAYER_CHANGE');
    for (const z of t.slice(von).split(/\r?\n/)) {
      const m = /^G[01] (.*)$/.exec(z); if (!m) continue;
      const num = k => { const r = new RegExp(k + '(-?[0-9.]+)').exec(m[1]); return r ? Number(r[1]) : null; };
      const nf = num('F'), nx = num('X'), ny = num('Y'), ne = num('E');
      if (nf !== null) fv = nf;
      if (nx !== null && ny !== null && ne !== null) {
        const laenge = Math.hypot(nx - x, ny - y), menge = absolut ? ne - e0 : ne;
        if (menge > 0 && laenge > 0.5) max = Math.max(max, (menge / laenge) * flaeche * fv / 60);
      }
      if (nx !== null) x = nx; if (ny !== null) y = ny; if (ne !== null) e0 = ne;
    }
    return Math.round(max * 100) / 100;
  };
  const grenzeBasis = maxVorschub(standard);
  await page.locator('[data-action=open-process]').first().click(); await warte(900);
  await page.locator('[data-action=tab][data-tab="Düse"]').click(); await warte(700);
  await page.locator('[data-field=offset-option]').selectOption(meine[0]); await warte(500);
  await page.locator('[data-field=offset-add-param]').fill('filament_max_volumetric_speed'); await page.locator('[data-field=offset-add-param]').dispatchEvent('change'); await warte(700);
  await page.locator('[data-offset-mode="filament_max_volumetric_speed"]').selectOption('fixed'); await warte(500);
  const fm = page.locator('[data-offset-delta="filament_max_volumetric_speed"]'); await fm.fill('2'); await fm.dispatchEvent('change'); await warte(600);
  await speichern(page);
  const begrenzt = await slicen(page);
  const grenzeNeu = maxVorschub(begrenzt);
  pruefe('Volumenstrom-Grenze 2 mm³/s: die Engine begrenzt den Volumenstrom selbst (höchster Wert ≤ 2,05 mm³/s, ohne Grenze mehr als 2,5)', grenzeBasis > 0 && grenzeNeu > 0 && grenzeNeu <= 2.05 && grenzeBasis > 2.5, `Volumenstrom ohne Grenze ${grenzeBasis}, mit Grenze ${grenzeNeu} mm³/s; Echo filament_max_volumetric_speed: ${einstellung(standard, "filament_max_volumetric_speed")} -> ${einstellung(begrenzt, "filament_max_volumetric_speed")}`);
  await page.locator('[data-action=open-process]').first().click(); await warte(900);
  await page.locator('[data-action=tab][data-tab="Düse"]').click(); await warte(700);
  await page.locator('[data-field=offset-option]').selectOption(meine[0]); await warte(500);
  await page.locator('[data-action=offset-reset-option]').click(); await warte(600);
  await page.locator('.app-dialog [data-action=dlg-ok]').click(); await warte(800);
  await speichern(page);
  const zahl = v => Number(String(Array.isArray(v) ? v[0] : v).replace(',', '.'));
  const nachher = w.processes.find(p => p.id === vorher.id).values;
  pruefe('Prozesse und Düse nach allem unverändert (Düse und Wert der Regel, numerisch)', zahl(nachher.nozzle_diameter) === duese && zahl(nachher.retract_length) === zahl(vorher.values.retract_length), JSON.stringify([nachher.nozzle_diameter, nachher.retract_length, vorher.values.nozzle_diameter, vorher.values.retract_length]));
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
