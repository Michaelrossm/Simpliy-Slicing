// Praktischer Test in der echten EXE mit der echten Engine: Kollisionsprüfung beim sequentiellen Druck mit den tatsächlich gedruckten Bahnen (Brim, Größenkorrektur). Szenarien: ok, brim, xy.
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

const szenario = arg('--szenario') || 'brim';
// Zwei Würfel 20 mm im Abstand von 25 mm (Footprint-Abstand 25 mm ≥ Räumungsradius 20 mm des Druckers), sequentiell über den Prozesswert.
// brim: 8 mm Brim je Bauteil; xy: Größenkorrektur +3 mm je Seite -> gedruckte Bahnen nur noch 9 bzw. 19 mm auseinander.
const wuerfel = path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl');
const vorlageModell = ws.models[0];
ws.models = [80, 125].map((x, i) => ({...vorlageModell, id: `e2e-m${i + 1}`, name: i ? 'Teil B' : 'Teil A', path: wuerfel, position: [x, 110], scale: [100, 100, 100], process: erstProzess.id}));
for (const m of ws.models) delete m.zone_processes;
erstProzess.values.complete_objects = true;
if (szenario === 'brim') { erstProzess.values.brim_width = 8; erstProzess.values.brim_type = 'outer_only'; } // ohne Brim-Art „außen“ wirkt die Breite nicht
if (szenario === 'xy') erstProzess.values.xy_size_compensation = 3;
fs.writeFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), JSON.stringify(ws));
let kind;
try {
  kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(2000);
  const start = Date.now();
  await page.locator('[data-action=slice-now]').click();
  await page.waitForSelector('.slice-select-dialog', {timeout: 20000});
  await page.locator('[data-action=slice-select-ok]').click();
  let gcode = null; const gesehen = [];
  for (let i = 0; i < 120 && !gcode; i++) {
    await warte(1000);
    gesehen.push((await page.locator('body').innerText()).replace(/\s+/g, ' '));
    if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
    const datei = neuesteGcode(start - 1000);
    if (datei && !(await page.locator('[data-action=cancel-slice]').count())) { await warte(2500); gcode = fs.readFileSync(datei, 'utf8'); }
    else if (/Sequentieller Druck nicht sicher/.test(gesehen.at(-1)) && i > 8) break;
  }
  const alles = gesehen.join(' || ');
  if (szenario === 'ok') {
    pruefe('Ohne Brim und Korrektur: Abstand der gedruckten Bahnen reicht, G-Code wird übernommen', Boolean(gcode) && !/Sequentieller Druck nicht sicher/.test(alles), alles.slice(-300));
    if (gcode) {
      pruefe('Sequentieller Druck (complete_objects in der Engine, ein Z-Rücksprung)', /^; complete_objects = 1/m.test(gcode) && [...gcode.matchAll(/^;Z:([0-9.]+)/gm)].map(m => Number(m[1])).filter((z, i, a) => i && z < a[i - 1]).length === 1);
    }
  } else {
    const meldung = (/Die gedruckten Bahnen von[^.]*\./.exec(alles) || [])[0] || '';
    pruefe(`${szenario === 'brim' ? 'Brim 8 mm' : 'Größenkorrektur +3 mm'}: Kollisionsprüfung erkennt zu geringen Abstand der gedruckten Bahnen, G-Code wird nicht übernommen`, !gcode && /Sequentieller Druck nicht sicher/.test(alles) && /gedruckten Bahnen/.test(meldung), meldung || alles.slice(-300));
    pruefe('Meldung nennt beide Bauteile und den Räumungsradius des Druckers (20 mm)', /„Teil A“/.test(meldung) && /„Teil B“/.test(meldung) && /Räumungsradius des Druckers beträgt 20,0 mm/.test(meldung), meldung);
    const mm = Number((/nur ([0-9,]+) mm voneinander/.exec(meldung) || [])[1]?.replace(',', '.'));
    const erwartet = szenario === 'brim' ? 9 : 19;
    pruefe(`Gemeldeter Abstand passt zur Rechnung (erwartet etwa ${erwartet} mm, abzüglich Linienbreite)`, Math.abs(mm - (erwartet - 0.5)) < 1.5, String(mm));
  }
  const nachher = JSON.parse(fs.readFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), 'utf8'));
  pruefe('Prozesse und Bauteile unverändert (keine stille Änderung)', nachher.models.length === 2 && nachher.models.every(m => m.process === erstProzess.id && m.enabled !== false));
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
