// Praktischer Test in der echten EXE: G-Code öffnen – Lesen von .gcode und .bgcode (auch Heatshrink/Deflate/MeatPack, Referenzdateien der Originalbibliothek libbgcode)
// über die Rust-Ladefunktion der App (die native Dateiauswahl lässt sich nicht automatisieren).
// Arbeitsbereich: neutral erzeugt (_arbeitsbereich.mjs, Engine über SIMPLIY_TEST_ENGINE) oder --arbeitsbereich <Datei>.
// Aufruf: node tools/e2e/duese-linienbreite.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>]
import {execSync, spawn, spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import zlib from 'node:zlib';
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
  pruefe('Ohne Vorschau keine G-Code-Knöpfe und kein „An Drucker senden“', (await page.locator('[data-action=open-gcode], [data-action=open-gcode-editor], [data-action=open-upload]').count()) === 0);
  // Beispiel-G-Code als .gcode, unkomprimiertes .bgcode (Aufbau wie libbgcode), komprimiertes .bgcode und falsche Endung
  const text = ['; filament_diameter = 1.75', 'G90', 'M83', ';LAYER_CHANGE', ';Z:0.2', 'G1 X50 Y50 F6000', ';TYPE:External perimeter', ';WIDTH:0.45', ';HEIGHT:0.2', 'G1 X60 Y50 E.4 F1800', 'G1 X60 Y60 E.4', ';LAYER_CHANGE', ';Z:0.4', 'G1 X50 Y50 F6000', 'G1 X60 Y50 E.4 F1800', ''].join('\n');
  const u16 = n => Buffer.from([n & 255, n >> 8]), u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const bgcode = kompression => { const data = Buffer.from(text); const kopf = Buffer.concat([u16(1), u16(kompression), u32(data.length), ...(kompression ? [u32(data.length)] : [])]); const block = Buffer.concat([kopf, u16(0), data]); return Buffer.concat([Buffer.from('GCDE'), u32(1), u16(1), block, u32(zlib.crc32(block))]); };
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'og-'));
  const dateien = {gcode: path.join(ordner, 'a.gcode'), bgcode: path.join(ordner, 'a.bgcode'), gepackt: path.join(ordner, 'b.bgcode'), falsch: path.join(ordner, 'c.txt')};
  fs.writeFileSync(dateien.gcode, text); fs.writeFileSync(dateien.bgcode, bgcode(0)); fs.writeFileSync(dateien.gepackt, bgcode(1)); fs.writeFileSync(dateien.falsch, text);
  const lies = pfad => page.evaluate(async p => { try { const r = await window.__TAURI__.core.invoke('read_preview', {path: p}); return {ok: true, bytes: r.byteLength ?? r.length}; } catch (e) { return {ok: false, fehler: String(e)}; } }, pfad);
  const a1 = await lies(dateien.gcode), a2 = await lies(dateien.bgcode), a3 = await lies(dateien.gepackt), a4 = await lies(dateien.falsch);
  pruefe('.gcode wird gelesen', a1.ok && a1.bytes > 0, JSON.stringify(a1));
  pruefe('.bgcode (unkomprimiert) liefert dieselbe Vorschau wie der Text', a2.ok && a2.bytes === a1.bytes, JSON.stringify([a1, a2]));
  // Referenzdateien der Originalbibliothek libbgcode: 4 Kompressionen × 3 Kodierungen, alle über die Vorschau der App lesen
  const fixture = n => path.join(projekt, 'tests', 'fixtures', 'bgcode', `probe_${n}.bgcode`);
  const modi = []; for (let c = 0; c < 4; c++) for (let e = 0; e < 3; e++) modi.push(`${c}_${e}`);
  const ergebnisse12 = {}; for (const m of modi) ergebnisse12[m] = await lies(fixture(m));
  pruefe('Referenzdateien mit Kommentaren (8 Modi: alle Kompressionen, ASCII und MeatPackComments) werden in der App gelesen', modi.filter(m => !m.endsWith('_1')).every(m => ergebnisse12[m].ok && ergebnisse12[m].bytes > 0), JSON.stringify(modi.filter(m => !m.endsWith('_1') && !ergebnisse12[m].ok).map(m => [m, ergebnisse12[m].fehler])));
  pruefe('MeatPack ohne Kommentare (4 Modi): wird entpackt, die Vorschau meldet aber klar, dass die Schichtmarkierungen fehlen', modi.filter(m => m.endsWith('_1')).every(m => !ergebnisse12[m].ok && /Kommentare der Engine/.test(ergebnisse12[m].fehler)), JSON.stringify(modi.filter(m => m.endsWith('_1')).map(m => ergebnisse12[m])));
  const gleich = ['0_0', '0_2', '1_0', '1_2', '2_0', '2_2', '3_0', '3_2'].map(m => ergebnisse12[m].bytes);
  pruefe('Gleicher Inhalt in allen ASCII- und MeatPackComments-Modi ergibt dieselbe Vorschau (unabhängig von der Kompression)', gleich.every(b => b === gleich[0]), JSON.stringify(gleich));
  // beschädigte Datei: Prüfsumme meldet den Fehler, nichts wird angezeigt
  const kaputt = path.join(ordner, 'kaputt.bgcode'); const roh = fs.readFileSync(fixture('3_2')); roh[400] ^= 0xff; fs.writeFileSync(kaputt, roh);
  const a5 = await lies(kaputt);
  pruefe('Beschädigtes komprimiertes .bgcode: Prüfsummenfehler statt falscher Anzeige', !a5.ok && /Prüfsumme/.test(a5.fehler), JSON.stringify(a5));
  pruefe('Andere Endung wird abgelehnt', !a4.ok && /\.gcode, \.bgcode/.test(a4.fehler), JSON.stringify(a4));
  pruefe('Geöffnete Datei bleibt unverändert', fs.readFileSync(dateien.gcode, 'utf8') === text);
  fs.rmSync(ordner, {recursive: true, force: true});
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
