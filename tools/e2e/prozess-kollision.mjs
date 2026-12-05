// Praktischer Test in der echten EXE mit der echten Engine: Prozessauswahl mit Zonen-Prozessen und Kollisionsprüfung beim sequentiellen Druck (Szenarien: hoch, eng, zone).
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

const szenario = arg('--szenario') || 'hoch';
const pos = szenario === 'eng' ? [80, 105] : szenario === 'hoch' ? [70, 170] : [80, 150];
if (szenario === 'hoch') for (const m of ws.models) Object.assign(m, {path: path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl'), scale: [150, 150, 150]}); // 30 mm hoch, höher als die Räumungshöhe 20 mm
ws.models[0].position = [pos[0], 110]; ws.models[1].position = [pos[1], 110];
if (szenario === 'zone') {
  // Kontrollierte Zone (nativ abbildbar): Kopie des Hauptprozesses mit mehr Perimetern ab 10 mm, nur an Teil A; zwei Würfel 20 mm (so hoch wie die Räumungshöhe).
  const wuerfel = path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl');
  const grund = Number(String(Array.isArray(erstProzess.values.perimeters) ? erstProzess.values.perimeters[0] : erstProzess.values.perimeters));
  const zone = structuredClone(erstProzess); zone.id = 'e2e-zone'; zone.name = 'Zone ab 10 mm (+3 Perimeter)'; delete zone.library_id; zone.values.perimeters = grund + 3;
  zone.zone = {from: 10, fromOn: true, to: 0, toOn: false};
  ws.processes.push(zone);
  for (const m of ws.models) { m.path = wuerfel; m.scale = [100, 100, 100]; m.process = erstProzess.id; delete m.zone_processes; }
  ws.models[0].zone_processes = [zone.id];
}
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
  await page.locator('[data-action=slice-now]').click();
  await page.waitForSelector('.slice-select-dialog', {timeout: 20000});
  const dialogText = await page.locator('.slice-select-dialog').innerText();
  const feld = await page.locator('[data-slice-clearance]').inputValue();
  pruefe('Räumungshöhe im Fenster = Wert des Druckers (20), keine geratene Vorgabe', feld === '20' && /Räumungshöhe laut Drucker: 20 mm/.test(dialogText) && /Räumungsradius laut Drucker: 20 mm/.test(dialogText), `${feld} | ${dialogText.slice(-420)}`);
  if (szenario === 'zone') {
    pruefe('Zone + zwei Bauteile: Fenster bietet beide Prozesse an', (await page.locator('[data-slice-process]').count()) >= 2);
    await page.locator('[data-action=slice-select-cancel]').click(); await warte(800);
    const r = await slicenKurz(page, async () => { await page.locator('[data-slice-mode=sequential]').check(); await page.locator('[data-action=slice-select-ok]').click(); }, 150);
    pruefe('Sequentiell mit nativer Zone: Slicen gelingt (früher abgelehnt)', Boolean(r.gcode), r.text.slice(-500));
    if (r.gcode) {
      const g = r.gcode;
      const zs = [...g.matchAll(/^;Z:([0-9.]+)/gm)].map(m => Number(m[1]));
      pruefe('Sequentiell: complete_objects aktiv, Z beginnt beim zweiten Bauteil genau einmal neu', einstellung(g, 'complete_objects') === '1' && zs.filter((z, i) => i && z < zs[i - 1] - 1e-6).length === 1, einstellung(g, 'complete_objects') + ' | Rücksprünge ' + zs.filter((z, i) => i && z < zs[i - 1] - 1e-6).length);
      // innere Perimeter je Schicht und Objekt (Objektmarken: octoprint-Kommentare oder M486)
      const namen = {}; const reihenfolge = []; let objekt = null, z = 0, typ = ''; const summe = {}, schichten = {};
      for (const zeile of g.split(/\r?\n/)) {
        let m;
        if ((m = /^; printing object (.*) id:(\d+) copy/.exec(zeile))) { objekt = m[1]; continue; }
        if (/^; stop printing object/.test(zeile)) { objekt = null; continue; }
        if ((m = /^M486 S(\d+) A"(.*)"/.exec(zeile))) { namen[m[1]] = m[2]; continue; }
        if ((m = /^M486 S(-?\d+)\s*$/.exec(zeile))) { objekt = Number(m[1]) < 0 ? null : (namen[m[1]] ?? m[1]); continue; }
        if ((m = /^;Z:([0-9.]+)/.exec(zeile))) { z = Number(m[1]); continue; }
        if ((m = /^;TYPE:(.*)$/.exec(zeile))) { typ = m[1]; continue; }
        if (objekt != null && reihenfolge.at(-1) !== objekt) reihenfolge.push(objekt);
        if (objekt != null && /^G1 .*X.*Y.*E[0-9.]/.test(zeile) && /perimeter/i.test(typ) && !/overhang|external|top|bottom/i.test(typ)) {
          const band = z < 9 ? 'unten' : z > 11 ? 'oben' : null; if (!band) continue;
          const k = objekt + '|' + band; summe[k] = (summe[k] || 0) + 1; const sk = k + '|' + z; if (!schichten[sk]) { schichten[sk] = 1; schichten[k] = (schichten[k] || 0) + 1; }
        }
      }
      const je = (o, band) => (summe[o + '|' + band] || 0) / Math.max(1, schichten[o + '|' + band] || 0);
      const A = Object.keys(summe).map(k => k.split('|')[0]).find(n => /Teil A|^A$/.test(n)) ?? 'Teil A', B = Object.keys(summe).map(k => k.split('|')[0]).find(n => /Teil B|^B$/.test(n)) ?? 'Teil B';
      console.log('PERIMETER je Schicht:', JSON.stringify({A: [je(A, 'unten'), je(A, 'oben')], B: [je(B, 'unten'), je(B, 'oben')]}), 'Objekte', Object.keys(summe).join(','));
      pruefe('Zone wirkt nur an Teil A: oben deutlich mehr innere Perimeter, unten und an Teil B unverändert', je(A, 'oben') > je(A, 'unten') * 1.5 && Math.abs(je(B, 'oben') - je(B, 'unten')) <= je(B, 'unten') * 0.2 + 0.5 && je(B, 'unten') > 0, JSON.stringify({a: [je(A, 'unten'), je(A, 'oben')], b: [je(B, 'unten'), je(B, 'oben')]}));
      pruefe('Reihenfolge: Teil A (mit Zone) komplett vor Teil B (tatsächliche Objektmarken)', reihenfolge.length === 2 && reihenfolge[0] === A && reihenfolge[1] === B, JSON.stringify(reihenfolge));
    }
    const w = JSON.parse(fs.readFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), 'utf8'));
    pruefe('Nichts wurde still ersetzt: Zonen-Zuordnung und Prozesse der Bauteile unverändert', w.models[0].zone_processes?.[0] === 'e2e-zone' && w.models[0].process === erstProzess.id && w.models.every(m => m.enabled !== false));
    const z2 = await slicenKurz(page, async () => { await page.locator('.slice-select-dialog label', {hasText: 'Zone ab 10 mm'}).locator('[data-slice-process]').uncheck(); await page.locator('[data-action=slice-select-ok]').click(); }, 90);
    pruefe('Zonen-Prozess abgewählt: Druck läuft kontinuierlich, Hinweis auf entfallene Zone', Boolean(z2.gcode) && /Zonenprozesse ohne Auswahl entfallen/.test(z2.text), z2.text.slice(-400));
  } else {
    await page.locator('[data-slice-mode=sequential]').check();
    if (szenario === 'eng') await page.locator('[data-slice-clearance]').fill('33');
    await page.locator('[data-action=slice-select-ok]').click();
    let text = '', gcode = null; const start = Date.now();
    for (let i = 0; i < 60; i++) {
      await warte(1000);
      if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
      gcode = neuesteGcode(start - 1000); text = await status(page);
      if (gcode || /nicht sicher|Fehler|fehlgeschlagen/i.test(text)) break;
    }
    if (gcode) { fs.copyFileSync(gcode, path.join(os.tmpdir(), 'kollision-' + szenario + '.gcode')); const g = fs.readFileSync(gcode, 'utf8'); const zs = [...g.matchAll(/^;Z:([d.]+)/gm)].map(m => Number(m[1])); console.log('G-CODE: complete_objects', einstellung(g, 'complete_objects'), 'Räumungshöhe', einstellung(g, 'extruder_clearance_height'), 'Rücksprünge', zs.filter((z, i) => i && z < zs[i - 1]).length); }
    console.log('STATUS:', text.slice(-300));
    pruefe(szenario === 'eng' ? 'Zu enge Bauteile (Abstand < Räumungsradius 20 mm): Simpliy lehnt ab, kein G-Code' : 'Bauteil höher als Räumungshöhe 20 mm: Simpliy lehnt ab, kein G-Code', !gcode, 'G-Code entstand trotzdem');
    pruefe('Meldung nennt Ursache und Druckerwert', szenario === 'eng' ? /Sequentieller Druck nicht sicher[^|]*voneinander entfernt[^|]*Räumungsradius des Druckers beträgt 20,0 mm/.test(text) : /Sequentieller Druck nicht sicher[^|]*Räumungshöhe des Druckers beträgt 20,0 mm/.test(text), text.slice(-400));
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
