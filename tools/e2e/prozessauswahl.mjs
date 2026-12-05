// Praktischer Test in der echten EXE mit der echten Engine: Fenster „Prozesse zur Vorbereitung auswählen“ beim Slicen.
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
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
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

try {
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('.app-shell', {timeout: 60000});
  await page.waitForSelector('[data-action=slice-now]', {timeout: 30000});
  await warte(2000);

  // 1. Fenster erscheint, Prozesse des Druckers, Vorbelegung = verwendete Prozesse
  await page.locator('[data-action=slice-now]').click();
  await page.waitForSelector('.slice-select-dialog', {timeout: 20000});
  const namen = await page.locator('.slice-select-dialog [data-slice-process]').evaluateAll(l => l.map(e => [e.closest('label').textContent.trim(), e.checked]));
  pruefe('Fenster „Prozesse zur Vorbereitung auswählen“ erscheint bei mehreren Prozessen des Druckers', namen.length >= 2, JSON.stringify(namen));
  pruefe('Vorbelegung: die von den Bauteilen verwendeten Prozesse sind gewählt', namen.filter(n => n[1]).length === 2 && namen.some(n => n[0] === erstProzess.name && n[1]) && namen.some(n => n[0] === zweitProzess.name && n[1]), JSON.stringify(namen));
  pruefe('Druckmodus wählbar (zwei Prozesse in Gebrauch)', !(await page.locator('[data-slice-mode=sequential]').isDisabled()));
  // 2. Abbrechen: nichts wird gesliced
  await page.locator('[data-action=slice-select-cancel]').click(); await warte(1500);
  pruefe('Abbrechen: Fenster zu, kein Slicen', !(await page.locator('.slice-select-dialog').count()) && !neuesteGcode(Date.now() - 4000));
  // 3. Nichts auswählen: OK gesperrt
  await page.locator('[data-action=slice-now]').click();
  await page.waitForSelector('.slice-select-dialog');
  await page.locator('[data-action=slice-select-none]').click(); await warte(300);
  pruefe('Nichts gewählt: OK gesperrt, Hinweis sichtbar', await page.locator('[data-action=slice-select-ok]').isDisabled() && /mindestens einen Prozess/.test(await page.locator('.slice-select-dialog').innerText()));
  await page.locator('[data-action=slice-select-cancel]').click(); await warte(800);

  // 4. Kontinuierlich, beide Prozesse
  const kont = await slicen(page, async () => { await page.locator('[data-action=slice-select-ok]').click(); });
  pruefe('Kontinuierlich: Engine slict beide Bauteile (Objekt-Markierungen)', kont && /Teil A/.test(kont) && /Teil B/.test(kont), kont ? 'Marker fehlen' : 'kein G-Code');
  pruefe('Kontinuierlich: complete_objects aus', kont && einstellung(kont, 'complete_objects') === '0', kont && einstellung(kont, 'complete_objects'));

  // 5. Sequentiell mit Räumungshöhe 33
  const seq = await slicen(page, async () => {
    await page.locator('[data-slice-mode=sequential]').check();
    await page.locator('[data-slice-clearance]').fill('33');
    await page.locator('[data-action=slice-select-ok]').click();
  });
  pruefe('Sequentiell: complete_objects an, Räumungshöhe 33 mm in der Engine-Konfiguration', seq && einstellung(seq, 'complete_objects') === '1' && einstellung(seq, 'extruder_clearance_height') === '33', seq && JSON.stringify([einstellung(seq, 'complete_objects'), einstellung(seq, 'extruder_clearance_height')]));
  const rueckspruenge = text => { const zs = text ? [...text.matchAll(/^;Z:([\d.]+)/gm)].map(m => Number(m[1])) : []; return zs.filter((z, i) => i && z < zs[i - 1]).length; };
  pruefe('Sequentiell: Druckkopf kehrt für das zweite Bauteil auf die erste Schicht zurück, kontinuierlich nicht', rueckspruenge(seq) >= 1 && rueckspruenge(kont) === 0, JSON.stringify([rueckspruenge(seq), rueckspruenge(kont)]));

  // 6. Nur ein Prozess gewählt: Bauteil des anderen Prozesses fehlt
  const eins = await slicen(page, async () => {
    const eigener = page.locator('.slice-select-dialog label', {hasText: zweitProzess.name}).locator('[data-slice-process]');
    await eigener.uncheck(); await warte(300);
    pruefe('Ein Prozess in Gebrauch: Druckmodus gesperrt', await page.locator('[data-slice-mode=sequential]').isDisabled());
    await page.locator('[data-action=slice-select-ok]').click();
  });
  pruefe('Nur ein Prozess gewählt: nur sein Bauteil wird gesliced', eins && /Teil A/.test(eins) && !/Teil B/.test(eins), eins ? '' : 'kein G-Code');

  // 7. Nach dem Slicen sind Prozesse und Bauteile unverändert
  await warte(2500);
  const nachher = JSON.parse(fs.readFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), 'utf8'));
  pruefe('Nach dem Slicen unverändert: Bauteile aktiv, Prozesse ohne complete_objects', nachher.models.every(m => m.enabled !== false) && !nachher.processes.some(p => 'complete_objects' in (p.values || {}) && !('complete_objects' in (ws.processes.find(q => q.id === p.id)?.values || {}))), JSON.stringify(nachher.models.map(m => m.enabled)));
  pruefe('Letzte Auswahl gespeichert (für die nächste Vorbelegung)', Object.values(nachher.ui?.slice_choice || {}).some(c => c.ids?.length === 1));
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
