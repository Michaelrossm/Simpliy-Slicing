// Echte EXE und Engine: Ablauf eines neuen Benutzers mit Projekt speichern, Neustart und Wiederöffnen.
// Modell verschieben/skalieren/drehen, Stützen erzeugen und eine Einstellung ändern (über die Oberfläche), slicen, G-Code speichern, Projekt speichern, beenden,
// neu starten (leere Platte), Projekt öffnen, Zustand vergleichen, erneut slicen.
// Die echten Windows-Dateidialoge werden per Tastatur bedient (Fenster über seinen Titel aktiviert; ohne Treffer wird nichts gesendet).
// Aufruf: node tools/e2e/projekt-ablauf.mjs [--exe <Pfad>]   (Engine über SIMPLIY_TEST_ENGINE)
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
const warte = ms => new Promise(r => setTimeout(r, ms));
let fehler = 0, gesamt = 0;
const t0 = Date.now();
const protokoll = text => console.log(`  [${((Date.now() - t0) / 1000).toFixed(1)} s] ${text}`);
const pruefe = (name, ok, detail = '') => { gesamt++; if (!ok) fehler++; console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${!ok && detail ? ` — ${detail}` : ''}`); };

const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-'));
const ablage = path.join(daten, 'ablage');
fs.mkdirSync(ablage);
const wsDatei = path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json');
const ws = JSON.parse(fs.readFileSync(testArbeitsbereich(arg('--arbeitsbereich')), 'utf8'));

fs.mkdirSync(path.dirname(wsDatei), {recursive: true});
fs.writeFileSync(wsDatei, JSON.stringify(ws));
const lies = () => JSON.parse(fs.readFileSync(wsDatei, 'utf8'));
const vorschau = path.join(os.tmpdir(), 'SimpliySlicing', 'preview');
const projektDatei = path.join(ablage, 'Testprojekt.simpliyproject');

/** Bedient den Dateidialog mit genau diesem Titel im Prozess der App (tools/e2e/_dateidialog.ps1): ohne Tastatur und Fokus,
 * Pfad wird zurückgelesen, wahr erst, wenn der Dialog ihn übernommen und sich geschlossen hat. Jede Stufe steht im Protokoll.
 * Früher: AppActivate + SendKeys. Das fand auch Fenster anderer Programme mit ähnlichem Titel und tippte blind in das
 * Vordergrundfenster; „bedient“ hieß nur „Fenster gefunden“ (Fehlerläufe 06.12./08.12.: Dialog „bedient“, Datei fehlt). */
function dialog(titel, pfad, prozess) {
  const skript = path.join(path.dirname(fileURLToPath(import.meta.url)), '_dateidialog.ps1');
  return new Promise(r => {
    const k = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', skript, '-Titel', titel, '-Pfad', pfad, '-ProzessId', String(prozess)], {stdio: ['ignore', 'pipe', 'pipe']});
    let text = '';
    k.stdout.on('data', d => { text += d; }); k.stderr.on('data', d => { text += d; });
    k.on('exit', code => { for (const zeile of text.split(/\r?\n/).filter(Boolean)) protokoll(`${titel}: ${zeile}`); r(code === 0); });
  });
}

async function starte() {
  const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => r(port)); }); });
  const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
  let ende = false; kind.on('exit', () => { ende = true; });
  let browser;
  for (let i = 0; i < 100 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(300); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  // Diagnose: Konsole (u. a. „[Projekt öffnen] …“ aus frontend/ui/features.js) und Seitenfehler der App.
  page.on('console', m => protokoll(`Konsole ${m.type()}: ${m.text()}`));
  page.on('pageerror', e => protokoll(`Seitenfehler: ${e}`));
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(5000);
  const beenden = async () => {
    await browser.close().catch(() => {});
    spawnSync('taskkill', ['/PID', String(kind.pid)]); // wie Schließen des Fensters
    for (let i = 0; i < 40 && !ende; i++) await warte(500);
    const sauber = ende;
    if (!ende) spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']);
    await warte(1500);
    return sauber;
  };
  return {page, beenden, pid: kind.pid};
}

/** Diagnose: Meldung, App-Dialog, Modellzahl in App und Datei, offene Dialogfenster. */
async function diagnose(page, wann) {
  const app = await page.evaluate(() => ({
    meldung: document.querySelector('#toast')?.innerText || '', appDialog: document.querySelector('.app-dialog')?.innerText || '',
  })).catch(e => ({fehler: String(e)}));
  protokoll(`Diagnose ${wann}: ${JSON.stringify(app)}`);
  try { const w = lies(); protokoll(`workspace.json: ${w.models.length} Modelle, project_path=${w.ui.project_path}, geändert vor ${((Date.now() - fs.statSync(wsDatei).mtimeMs) / 1000).toFixed(1)} s`); } catch (e) { protokoll(`workspace.json nicht lesbar: ${e}`); }
  const fenster = spawnSync('powershell', ['-NoProfile', '-Command', "Add-Type -Name W -Namespace D -MemberDefinition '[DllImport(\"user32.dll\")] public static extern System.IntPtr FindWindow(string c, string t);'; [D.W]::FindWindow($null, 'Projekt öffnen') -ne [IntPtr]::Zero"], {encoding: 'utf8'});
  protokoll(`Fenster „Projekt öffnen“ noch offen: ${fenster.stdout.trim()}`);
}

async function slicen(page) {
  const start = Date.now();
  if (!(await page.locator('[data-action=slice-now]').count())) { await page.locator('[data-action=model-view]').first().click(); await warte(800); }
  await page.locator('[data-action=slice-now]').click();
  for (let i = 0; i < 240; i++) {
    await warte(1000);
    if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click();
    else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
    const datei = fs.existsSync(vorschau) ? fs.readdirSync(vorschau).map(n => path.join(vorschau, n)).filter(n => n.endsWith('.gcode') && fs.statSync(n).mtimeMs > start - 1000)[0] : null;
    if (datei && !(await page.locator('[data-action=cancel-slice]').count())) { await warte(2500); return fs.readFileSync(datei, 'utf8'); }
  }
  return null;
}
const einstellung = (g, key) => (String(g).match(new RegExp(`^; ${key} = (.*)$`, 'm')) || [])[1];
const modellZustand = w => { const m = w.models[0]; return m && {position: m.position, scale: m.scale, rotation: m.rotation, process: m.process}; };

let app;
try {
  app = await starte();
  let {page} = app;
  // Modell verschieben, skalieren, drehen (Werkzeugfelder wie ein Benutzer)
  await page.locator('[data-action=pick-model]').first().click(); await warte(500);
  const setze = async (werkzeug, name, achse, wert) => {
    await page.locator(`[data-action=select-tool][data-tool=${werkzeug}]`).first().click(); await warte(700);
    const f = page.locator(`[data-transform=${name}][data-axis="${achse}"]`).first(); await f.fill(String(wert)); await f.press('Tab'); await warte(1200);
  };
  await setze('scale', 'scale', 0, 120);
  await setze('rotate', 'rotation', 2, 30);
  { const f = page.locator('[data-transform=rotation][data-axis="0"]').first(); await f.fill('45'); await f.press('Tab'); await warte(1200); }
  await setze('move', 'position', 0, 95); // nach dem Drehen: die Lage bezieht sich auf die gedrehte Hülle
  // Stützen erzeugen: Sie müssen nach dem Öffnen des Projekts (Modell liegt dort als Kopie unter neuem Pfad) gültig bleiben.
  await page.locator('[data-action=select-tool][data-tool=supports]').first().click();
  await page.waitForSelector('[data-action=support-generate]:not([disabled])', {timeout: 60000});
  await page.locator('[data-action=support-generate]').click();
  await page.waitForFunction(() => /Stützen\s*[1-9]\d* \(\d+ manuell\)/.test(document.body.innerText), null, {timeout: 300000}).catch(() => {});
  await warte(2000);
  const stuetzen = async () => { const m = /Stützen\s*(\d+) \((\d+) manuell\)/.exec(await page.locator('body').innerText()); return m ? [Number(m[1]), Number(m[2])] : null; };
  const stVorher = await stuetzen();
  pruefe('Stützen erzeugt', stVorher && stVorher[0] > 0, JSON.stringify(stVorher));
  const vorher = modellZustand(lies());
  pruefe('Verschieben, Skalieren, Drehen wirken', vorher && Math.abs(vorher.position[0] - 95) < 0.6 && vorher.scale.some(s => Math.abs(s - 120) < 0.6) && Math.abs((vorher.rotation || [0, 0, 0])[2] - 30) < 0.6 && Math.abs((vorher.rotation || [0, 0, 0])[0] - 45) < 0.6, JSON.stringify(vorher));
  // Einstellung ändern: Perimeter 3
  await page.locator('[data-action=open-process]').first().click(); await warte(900);
  await page.locator('[data-live=search]').first().fill('perimeters'); await warte(500);
  await page.locator('[data-action=goto-setting][data-key="perimeters"]').first().click(); await warte(600);
  const feld = page.locator('[data-setting="perimeters"]').first(); await feld.fill('3'); await feld.dispatchEvent('change'); await warte(500);
  await page.locator('[data-action=accept-process]').click(); await warte(1500);
  const g1 = await slicen(page);
  pruefe('Slicen mit echter Engine: G-Code mit geänderter Einstellung und PLA', g1 && einstellung(g1, 'perimeters') === '3' && /PLA/.test(einstellung(g1, 'filament_type') || ''), g1 && `${einstellung(g1, 'perimeters')} ${einstellung(g1, 'filament_type')}`);
  // G-Code speichern
  await page.locator('[data-action=export-gcode]').first().click();
  const zielGcode = path.join(ablage, 'Test-Export.gcode');
  pruefe('Dialog „Speichern“ bedient', await dialog('Speichern', zielGcode, app.pid)); await warte(4000);
  for (let i = 0; i < 3; i++) if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) { await page.locator('.app-dialog [data-action=dlg-ok]').click(); await warte(2000); }
  const gespeichert = fs.readdirSync(ablage).filter(n => /\.b?gcode$/.test(n));
  pruefe('G-Code speichern schreibt eine Datei', gespeichert.length === 1 && fs.statSync(path.join(ablage, gespeichert[0])).size > 1000, fs.readdirSync(ablage).join(','));
  // Projekt speichern
  if (await page.locator('[data-action=model-view]').count()) { await page.locator('[data-action=model-view]').first().click(); await warte(800); }
  await page.locator('[data-action=project-save]').first().click();
  pruefe('Dialog „Projekt speichern“ bedient', await dialog('Projekt speichern', projektDatei, app.pid));
  for (let i = 0; i < 30 && !fs.existsSync(projektDatei); i++) await warte(500);
  await warte(1500);
  pruefe('Projekt gespeichert', fs.existsSync(projektDatei) && fs.statSync(projektDatei).size > 100);
  pruefe('Anwendung lässt sich beenden', await app.beenden());

  // Neustart mit leerer Platte, dann Projekt öffnen
  const leer = lies(); leer.models = []; leer.ui.project_path = ''; leer.ui.selected_model_id = '';
  fs.writeFileSync(wsDatei, JSON.stringify(leer));
  app = await starte(); page = app.page;
  await page.locator('[data-action=project-open]').first().click();
  pruefe('Dialog „Projekt öffnen“ bedient', await dialog('Projekt öffnen', projektDatei, app.pid)); await warte(2000);
  for (let i = 0; i < 3; i++) if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) { protokoll(`App-Dialog bestätigt: ${await page.locator('.app-dialog').first().innerText()}`); await page.locator('.app-dialog [data-action=dlg-ok]').click(); await warte(1500); }
  await warte(3000);
  await diagnose(page, 'nach Projekt öffnen');
  await page.locator('[data-action=pick-model]').first().click(); await warte(500);
  if (!(await page.locator('.dock-panel.open [data-action=support-generate]').count())) { await page.locator('[data-action=select-tool][data-tool=supports]').first().click(); await warte(1500); }
  await warte(2000);
  const stNachher = await stuetzen();
  const veraltet = /Modell verändert: Die Stützen/.test(await page.locator('body').innerText());
  pruefe('Projekt geöffnet: Stützen gleich und gültig (nicht „Modell verändert“)', JSON.stringify(stNachher) === JSON.stringify(stVorher) && !veraltet, `${JSON.stringify(stVorher)} / ${JSON.stringify(stNachher)}, veraltet ${veraltet}`);
  const nachher = lies();
  const n = modellZustand(nachher);
  pruefe('Projekt geöffnet: Modellposition, Größe, Drehung und Prozess gleich', n && JSON.stringify(n) === JSON.stringify(vorher), `${JSON.stringify(vorher)} / ${JSON.stringify(n)}`);
  const proc = nachher.processes.find(p => p.id === n?.process);
  pruefe('Projekt geöffnet: Material und Einstellung gleich', proc?.material_id === 'test-pla' && String(proc?.values?.perimeters) === '3', JSON.stringify([proc?.material_id, proc?.values?.perimeters]));
  const g2 = await slicen(page);
  const schichten = g => (String(g).match(/^;LAYER_CHANGE/gm) || []).length;
  pruefe('Erneut gesliced: gleiche Einstellungen und Schichtzahl', g2 && einstellung(g2, 'perimeters') === '3' && schichten(g2) === schichten(g1), `${schichten(g1)} / ${schichten(g2)}`);
  pruefe('Anwendung lässt sich erneut beenden', await app.beenden()); app = null;
} catch (e) {
  pruefe('Ablauf', false, String(e.stack || e).slice(0, 800));
} finally {
  if (app) await app.beenden().catch(() => {});
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
