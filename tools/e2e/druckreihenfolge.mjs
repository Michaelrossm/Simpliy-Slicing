// Messung in der echten EXE mit der echten Engine: In welcher Reihenfolge druckt die unveränderte Engine Bauteile im sequentiellen Druck?
// Aufruf: node tools/e2e/druckreihenfolge.mjs --reihe AB|BA (Reihenfolge der Bauteile im Arbeitsbereich) --pos 80,150 (X von A,B) --scale 30,30 (Skalierung von A,B)
// Ausgabe: REIHENFOLGE: Namen in der Reihenfolge, in der sie gedruckt werden (aus M486-Markierungen und Z-Rücksprüngen).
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

const pos = (arg('--pos') || '80,150').split(',').map(Number);
const skala = (arg('--scale') || '30,30').split(',').map(Number);
ws.models[0].scale = [skala[0], skala[0], skala[0]]; ws.models[1].scale = [skala[1], skala[1], skala[1]];
// Beide Bauteile mit demselben Prozess (nur die Reihenfolge im Arbeitsbereich und die Lage unterscheiden sich); sequentiell über den Prozesswert.
const gemischt = process.argv.includes('--gemischt'); // A: erster Prozess, B: zweiter Prozess, sequentiell über das Fenster
if (!gemischt) { for (const m of ws.models) m.process = erstProzess.id; erstProzess.values.complete_objects = true; }
else { ws.models[0].process = erstProzess.id; ws.models[1].process = zweitProzess.id; }
if ((arg('--reihe') || 'AB') === 'BA') ws.models.reverse();
ws.models[0].position = [pos[0], 110]; ws.models[1].position = [pos[1], 110];
fs.writeFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), JSON.stringify(ws));
const status = async page => (await page.locator('body').innerText()).replace(/\s+/g, ' ');
const gesehen = [];
async function slicenKurz(page, wahl, sek = 40) {
  const start = Date.now();
  if (!(await page.locator('[data-action=slice-now]').count())) { await page.locator('[data-action=model-view]').first().click(); await warte(800); }
  await page.locator('[data-action=slice-now]').click();
  await page.waitForSelector('.slice-select-dialog', {timeout: 20000});
  await wahl();
  for (let i = 0; i < sek; i++) {
    await warte(1000);
    gesehen.push(await status(page));
    if (await page.locator('.app-dialog [data-action=dlg-ok]').count() && !(await page.locator('.slice-select-dialog').count())) await page.locator('.app-dialog [data-action=dlg-ok]').click();
    const datei = neuesteGcode(start - 1000);
    if (datei) { await warte(1500); return {gcode: fs.readFileSync(datei, 'utf8'), text: gesehen.join(' || ')}; }
  }
  return {gcode: null, text: gesehen.join(' || ')};
}
let kind;
try {
  kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(2000);
  if (process.argv.includes('--ui')) { // Reihenfolge in der Oberfläche ändern: erstes Bauteil „später“ drucken
    const vorher = await page.locator('.sidebar .left-items').first().innerText();
    await page.locator('[data-action=pick-model]').first().click(); await warte(400);
    await page.locator('[data-action=model-order-down]').click(); await warte(600);
    const nachher = await page.locator('.sidebar .left-items').first().innerText();
    pruefe('Modellliste zeigt neue Reihenfolge mit Nummern', vorher.replace(/s+/g, ' ').indexOf('Teil A') < vorher.replace(/s+/g, ' ').indexOf('Teil B') && nachher.replace(/s+/g, ' ').indexOf('Teil B') < nachher.replace(/s+/g, ' ').indexOf('Teil A'), nachher);
  }
  await page.locator('[data-action=slice-now]').click();
  await page.waitForSelector('.slice-select-dialog', {timeout: 20000});
  const dialogText = await page.locator('.slice-select-dialog').innerText();
  const feld = await page.locator('[data-slice-clearance]').inputValue();
  pruefe('Räumungshöhe im Fenster = Wert des Druckers (20), keine geratene Vorgabe', feld === '20' && /Räumungshöhe laut Drucker: 20 mm/.test(dialogText) && /Räumungsradius laut Drucker: 20 mm/.test(dialogText), `${feld} | ${dialogText.slice(-420)}`);
  {
    if (gemischt) { await page.locator('[data-slice-mode=sequential]').check(); await page.locator('[data-slice-clearance]').fill('45'); }
    page.on('console', m => console.log('KONSOLE:', m.text().slice(0, 300)));
    await page.locator('[data-action=slice-select-ok]').click();
    let text = '', gcode = null; const start = Date.now();
    for (let i = 0; i < 60; i++) {
      await warte(1000);
      if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
      gcode = neuesteGcode(start - 1000); text = await status(page); (globalThis.__alle ??= []).push(text);
      for (const w of text.match(/[^.]{0,120}(Bitte|nicht|kann|konnte|Fehler|gesperrt|Zonen|Prozess „)[^.]{0,160}/g) || []) if (!globalThis.__w?.has(w)) { (globalThis.__w ??= new Set()).add(w); console.log('MELDUNG:', w.trim()); }
      if (gcode || /nicht sicher|Fehler|fehlgeschlagen/i.test(text)) break;
    }
    for (let i = 0; i < 6; i++) { await warte(700); (globalThis.__alle ??= []).push(await status(page)); } // Hinweise erscheinen erst nach der Nachbearbeitung
    await page.locator('[data-action=preview-view]').click().catch(() => {}); await warte(1500); (globalThis.__alle ??= []).push(await status(page));
    const g = gcode ? fs.readFileSync(gcode, 'utf8') : '';
    const namen = new Map([...g.matchAll(/^M486 S(\d+) A"([^"]*)"/gm)].map(m => [m[1], m[2]]));
    const reihenfolge = []; for (const m of g.matchAll(/^M486 S(\d+)\s*$/gm)) { const n = namen.get(m[1]); if (n && reihenfolge[reihenfolge.length - 1] !== n) reihenfolge.push(n); }
    const zs = [...g.matchAll(/^;Z:([\d.]+)/gm)].map(m => Number(m[1]));
    console.log('REIHENFOLGE:', reihenfolge.join(' -> '), '| Z-Rücksprünge', zs.filter((z, i) => i && z < zs[i - 1]).length, '| complete_objects', einstellung(g, 'complete_objects'), '| Definitionsreihenfolge', [...namen.values()].join(','));
    if (process.argv.includes('--ui')) { pruefe('Gemeldete Druckreihenfolge steht im Fenster', /Druckreihenfolge: Teil B → Teil A/.test((globalThis.__alle || []).join(' || ')), (globalThis.__alle || []).slice(-1).join().slice(-300)); pruefe('G-Code druckt in der in der Oberfläche eingestellten Reihenfolge (B vor A)', reihenfolge.join() === 'Teil B,Teil A', reihenfolge.join()); }
    pruefe('Reihenfolge gemessen (G-Code vorhanden, zwei Objekte)', Boolean(gcode) && reihenfolge.length === 2, text.slice(-1500));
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
