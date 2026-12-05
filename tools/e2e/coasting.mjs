// Praktischer Test in der echten EXE mit der echten Engine: Coasting (experimentell, aus). Würfel 20 mm, Vergleich desselben Auftrags ohne und mit Coasting.
// Arbeitsbereich: neutral erzeugt (_arbeitsbereich.mjs, Engine über SIMPLIY_TEST_ENGINE) oder --arbeitsbereich <Datei>;
// darin werden vorbereitet: verwaiste Prozesse dem ersten Drucker zugeordnet, zwei kleine Bauteile (STL aus dem Arbeitsbereich) mit verschiedenen Prozessen.
// Aufruf: node tools/e2e/prozessauswahl.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>]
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
const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
const quelle = testArbeitsbereich(arg('--arbeitsbereich'));
const ws = JSON.parse(fs.readFileSync(quelle, 'utf8'));
const drucker = ws.printers.find(p => p.name === 'MK3S-Reprap') || ws.printers[0];
for (const p of ws.processes) if (!ws.printers.some(x => x.id === p.printer_id)) p.printer_id = drucker.id;
const zweitProzess = ws.processes.find(p => p.name === 'Prozess 3'); // nicht der gesperrte Entwurf; Drucker wird dem ersten Drucker gleichgesetzt
zweitProzess.printer_id = drucker.id;
const erstProzess = ws.processes.find(p => p.id === ws.active_process_id);
const vorlage = ws.models[0];
if (!vorlage || !fs.existsSync(vorlage.path)) throw Error('Arbeitsbereich braucht ein Bauteil mit vorhandener Datei.');
ws.models = [
  {...vorlage, id: 'e2e-m1', name: 'Teil A', position: [80, 110], scale: [30, 30, 30], process: erstProzess.id},
  {...vorlage, id: 'e2e-m2', name: 'Teil B', position: [150, 110], scale: [30, 30, 30], process: zweitProzess.id},
];
delete ws.models[0].zone_processes; delete ws.models[1].zone_processes;
fs.mkdirSync(path.join(daten, 'roaming', 'SimpliySlicing'), {recursive: true});
fs.writeFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), JSON.stringify(ws));
const vorschau = path.join(os.tmpdir(), 'SimpliySlicing', 'preview');
const ergebnisse = [];
let browser;
const pruefe = (name, ok, detail = '') => { ergebnisse.push({name, ok: Boolean(ok)}); console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${detail && !ok ? ` — ${detail}` : ''}`); };
const neuesteGcode = vonZeit => {
  try { return fs.readdirSync(vorschau).map(f => path.join(vorschau, f)).filter(f => /\.gcode$/.test(f) && fs.statSync(f).mtimeMs > vonZeit).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null; } catch { return null; }
};
const einstellung = (text, key) => (text.match(new RegExp(`^; ${key} = (.*)$`, 'm')) || [])[1];

async function slicen(page, wahl) {
  const start = Date.now();
  if (!(await page.locator('[data-action=slice-now]').count())) { await page.locator('[data-action=model-view]').first().click(); await warte(800); } // aus der G-Code-Ansicht zurück
  await page.locator('[data-action=slice-now]').click();
  await page.waitForSelector('.slice-select-dialog', {timeout: 20000});
  await wahl();
  // Rückfrage der Engine-Grenzen (Werte verschiedener Prozesse, die nur für die ganze Platte gelten) bestätigen
  for (let i = 0; i < 12; i++) { await warte(1000); if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) { await page.locator('.app-dialog [data-action=dlg-ok]').click(); break; } }
  // Ende: Knopf wieder „Jetzt slicen“ und neue G-Code-Datei
  for (let i = 0; i < 240; i++) {
    await warte(1000);
    if (!(await page.locator('[data-action=cancel-slice]').count()) && !(await page.locator('.slice-select-dialog, .app-dialog-layer').count())) {
      const datei = neuesteGcode(start - 1000);
      if (datei) { await warte(1500); return fs.readFileSync(datei, 'utf8'); }
    }
  }
  return null;
}

const szenario = 'coasting';
const wuerfel = path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl');
ws.models = [{...ws.models[0], id: 'e2e-m1', name: 'Wuerfel', path: wuerfel, position: [110, 110], scale: [100, 100, 100], process: erstProzess.id}];
delete ws.models[0].zone_processes;
fs.writeFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), JSON.stringify(ws));
let kind;
/** Summe aller positiven relativen Extrusionen (mm Filament) und die Endpunkte aller Bewegungen mit X/Y in Reihenfolge. */
function analyse(g) {
  let summe = 0; const punkte = [];
  for (const z of g.split(/\r?\n/)) {
    const m = /^G1 (.*)$/.exec(z); if (!m) continue;
    const x = /X(-?[0-9.]+)/.exec(m[1]), y = /Y(-?[0-9.]+)/.exec(m[1]), e = /E(-?[0-9.]+)/.exec(m[1]);
    if (e && Number(e[1]) > 0) summe += Number(e[1]);
    if (x && y) punkte.push(`${Number(x[1]).toFixed(2)},${Number(y[1]).toFixed(2)}`);
  }
  return {summe, punkte};
}
const verbraucht = g => Number((/^; filament used \[mm\] = ([0-9.]+)/m.exec(g) || [])[1]);
try {
  kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(2000);
  const einmal = async () => {
    const start = Date.now();
    if (!(await page.locator('[data-action=slice-now]').count())) { await page.locator('[data-action=model-view]').first().click(); await warte(800); }
    await page.locator('[data-action=slice-now]').click();
    for (let i = 0; i < 180; i++) {
      await warte(1000);
      if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click();
      else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
      const datei = neuesteGcode(start - 1000);
      if (datei && !(await page.locator('[data-action=cancel-slice]').count())) { await warte(2500); return fs.readFileSync(datei, 'utf8'); }
    }
    return null;
  };
  const basis = await einmal();
  pruefe('Ohne Einstellung: Coasting ist aus (kein Hinweis im G-Code)', basis && !/Coasting \(Simpliy/.test(basis));
  // Einstellungen in der Oberfläche
  await page.locator('[data-action=open-process]').first().click(); await warte(900);
  await page.locator('[data-live=search]').first().fill('simpliy.coasting'); await warte(500);
  await page.locator('[data-action=goto-setting][data-key="simpliy.coasting"]').first().click(); await warte(600);
  const schalter = page.locator('[data-setting="simpliy.coasting"]').first();
  pruefe('Schalter „Coasting verwenden“ vorhanden und standardmäßig aus', !(await schalter.isChecked()));
  await schalter.check(); await warte(500);
  const strecke = page.locator('[data-setting="simpliy.coasting_distance"]').first(); await strecke.fill('0,5'); await strecke.dispatchEvent('change'); await warte(500);
  await page.locator('[data-action=accept-process]').click(); await warte(1500);
  const mit = await einmal();
  pruefe('Mit Coasting: G-Code trägt den Hinweis mit Strecke und Bahnanzahl', mit && /; Coasting \(Simpliy, experimentell\): 0\.5 mm am Bahnende ohne Vorschub, [1-9]\d* Bahnen gekürzt/.test(mit), mit && (/; Coasting[^\n]*/.exec(mit) || [])[0]);
  if (basis && mit) {
    const a = analyse(basis), b = analyse(mit);
    const gemeldet = Number((/([0-9.]+) mm Filament weniger/.exec(mit) || [])[1]);
    pruefe(`Entfernte Extrusion = gemeldete Menge (${(a.summe - b.summe).toFixed(2)} gegen ${gemeldet} mm)`, gemeldet > 0 && Math.abs((a.summe - b.summe) - gemeldet) < 0.05 + gemeldet * 0.02, `${a.summe} ${b.summe}`);
    pruefe('Materialangabe im Fuß um dieselbe Menge verringert', Math.abs((verbraucht(basis) - verbraucht(mit)) - gemeldet) < 0.1, `${verbraucht(basis)} -> ${verbraucht(mit)}`);
    let i = 0; for (const p of b.punkte) if (i < a.punkte.length && p === a.punkte[i]) i++;
    pruefe('Geometrie unverändert: alle ursprünglichen Endpunkte in derselben Reihenfolge enthalten', i === a.punkte.length, `${i} von ${a.punkte.length}`);
    pruefe('Weniger Material, nicht mehr', b.summe < a.summe && b.summe > a.summe * 0.9, `${a.summe.toFixed(1)} -> ${b.summe.toFixed(1)}`);
    const schichten = g => (g.match(/^;LAYER_CHANGE/gm) || []).length;
    pruefe('Schichtzahl gleich', schichten(basis) === schichten(mit), `${schichten(basis)} / ${schichten(mit)}`);
  }
  const nachher = JSON.parse(fs.readFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), 'utf8'));
  pruefe('Schalter im Prozess gespeichert, Modell unverändert', nachher.processes.some(p => String(p.values?.['simpliy.coasting']) === 'true') && nachher.models.length === 1);
} catch (fehler) {
  pruefe('Ablauf ohne Ausnahme', false, fehler.stack || fehler.message);
} finally {
  try { await browser?.close(); } catch {}
  if (kind) spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F'], {stdio: 'ignore'});
  await warte(700);
  try { fs.rmSync(daten, {recursive: true, force: true}); } catch { /* Temp-Ordner noch gesperrt: unkritisch */ }
}
const schlecht = ergebnisse.filter(r => !r.ok);
console.log(`\n${ergebnisse.length - schlecht.length} von ${ergebnisse.length} Prüfungen bestanden.`);
process.exit(schlecht.length ? 2 : 0);
