// Messung in der echten EXE mit der echten Engine: Warum entstehen mit der Kugel-Datei lückenhafte Schichten? (hohle Schale mit ca. 0,39 mm Wand; Szenarien echt = 136 %, klein = 30 %, duenn = 30 % mit thin_walls)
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
import {kugelschale, testArbeitsbereich} from './_arbeitsbereich.mjs';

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

const szenario = arg('--szenario') || 'echt';
// Die Kugel-Datei ist eine hohle Schale mit ca. 0,39 mm Wandstärke bei 100 % (Netzanalyse). Maßstab in Prozent:
//   echt  = 136 % (Maßstab in Ihrem Arbeitsbereich): Wand ca. 0,53 mm
//   klein = 30 % (frühere Tests): Wand ca. 0,12 mm, viel dünner als die 0,5-mm-Düse
//   duenn = 30 % mit „dünne Wände erkennen“ (thin_walls)
const skala = szenario === 'echt' ? 136 : 30;
ws.models = [{...ws.models[0], id: 'e2e-m1', name: 'Kugel', path: arg('--modell') || kugelschale(), position: [110, 110], scale: [skala, skala, skala], process: erstProzess.id}];
delete ws.models[0].zone_processes;
if (szenario === 'duenn') erstProzess.values.thin_walls = true;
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
  let g = null; const gesehen = [];
  for (let i = 0; i < 180 && !g; i++) {
    await warte(1000);
    gesehen.push((await page.evaluate(() => document.body.textContent)).replace(/\s+/g, ' '));
    if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
    const datei = neuesteGcode(start - 1000);
    if (datei && !(await page.locator('[data-action=cancel-slice]').count())) { await warte(2500); g = fs.readFileSync(datei, 'utf8'); }
  }
  for (let i = 0; i < 6; i++) { await warte(700); gesehen.push((await page.evaluate(() => document.body.textContent)).replace(/\s+/g, ' ')); }
  const hinweis = /Schichten ohne druckbaren Inhalt ausgelassen/.test(gesehen.join(' || '));
  const dauerhaft = /Hinweis: Schichten ohne druckbaren Inhalt ausgelassen/.test(gesehen.at(-1));
  if (g) fs.writeFileSync(path.join(os.tmpdir(), 'kugel-' + szenario + '.gcode'), g);
  await page.locator('[data-action=preview-view]').click().catch(() => {}); await warte(1500); gesehen.push((await page.evaluate(() => document.body.textContent)).replace(/\s+/g, ' '));
  pruefe('G-Code entstanden', Boolean(g));
  if (szenario === 'klein') pruefe('Simpliy meldet die ausgelassenen Schichten mit Ursache und Abhilfe (Meldung) und zeigt den Hinweis dauerhaft neben dem Dateinamen', hinweis && /thin_walls/.test(gesehen.join(' || ')) && dauerhaft, gesehen.at(-1).slice(-300));
  if (szenario === 'echt') pruefe('Bei vollständigen Schichten erscheint keine solche Meldung', !hinweis && !dauerhaft);
  if (g) {
    const zs = [...g.matchAll(/^;Z:([0-9.]+)/gm)].map(m => Number(m[1]));
    const luecken = zs.slice(1).map((z, i) => z - zs[i]);
    const hoehen = [...g.matchAll(/^;HEIGHT:([0-9.]+)/gm)].map(m => Number(m[1]));
    const hoehe = zs.at(-1) - 0;
    const lagen = Number(einstellung(g, 'layer_height'));
    const erwartet = Math.round(hoehe / lagen);
    const maxLuecke = Math.max(...luecken);
    const extrusionen = [...g.matchAll(/^G1 X[^\n]* E[0-9.]/gm)].length;
    console.log(`MESSUNG ${szenario}: Maßstab ${skala} %, ${zs.length} gedruckte Schichten bei Höhe ${hoehe.toFixed(1)} mm (bei ${lagen} mm Schichthöhe wären es ${erwartet}), größte Lücke ${maxLuecke.toFixed(2)} mm, Extrusionsbewegungen ${extrusionen}, thin_walls=${einstellung(g, 'thin_walls')}, nozzle=${einstellung(g, 'nozzle_diameter')}`);
    const dicht = zs.length >= erwartet * 0.9 && maxLuecke <= lagen * 2.5;
    if (szenario === 'echt') pruefe('136 % (Wand ≈ 0,53 mm, breiter als die Düsenlinie): Schichten vollständig, keine Lücken', dicht, `${zs.length} von ${erwartet}, größte Lücke ${maxLuecke.toFixed(2)}`);
    if (szenario === 'klein') pruefe('30 % (Wand ≈ 0,12 mm, dünner als jede Extrusionslinie): die Engine lässt Schichten ohne druckbaren Inhalt aus (Lücken)', !dicht && maxLuecke > lagen * 2.5, `${zs.length} von ${erwartet}, größte Lücke ${maxLuecke.toFixed(2)}`);
    if (szenario === 'duenn') pruefe('30 % mit thin_walls: deutlich mehr gedruckte Schichten als ohne (dünne Wände werden als Einzellinie gedruckt)', zs.length > 40, `${zs.length} von ${erwartet}, größte Lücke ${maxLuecke.toFixed(2)}`);
  }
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
