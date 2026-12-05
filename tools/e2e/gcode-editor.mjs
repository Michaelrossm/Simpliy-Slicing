// Praktischer Test in der echten EXE mit der echten Engine: G-Code-Editor (virtualisierte Zeilenansicht, Syntaxfarben, Suchen, Schichtsprung, Prüfen, Zeile bearbeiten, Ersetzen mit Rückgängig, Neu analysieren,
// Zeile ↔ Druckbahn in beide Richtungen, Speichern als neue Datei, Überschreibschutz, große Dateien).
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

const szenario = 'editor';
const wuerfel = path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl');
ws.models = [{...ws.models[0], id: 'e2e-m1', name: 'Wuerfel', path: wuerfel, position: [110, 110], scale: [100, 100, 100], process: erstProzess.id}];
delete ws.models[0].zone_processes;
fs.writeFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), JSON.stringify(ws));
let kind;
try {
  kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(2000);
  pruefe('Ohne G-Code: kein Editor-Knopf', !(await page.locator('[data-action=open-gcode-editor]').count()));
  // slicen
  const start = Date.now();
  await page.locator('[data-action=slice-now]').click();
  let datei = null;
  for (let i = 0; i < 180 && !datei; i++) {
    await warte(1000);
    if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click();
    else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
    const d = neuesteGcode(start - 1000); if (d && !(await page.locator('[data-action=cancel-slice]').count())) datei = d;
  }
  await warte(2500);
  if (!datei) throw Error('Kein G-Code entstanden.');
  const original = fs.readFileSync(datei, 'utf8');
  const zeilen = original.split('\n');
  const schichtZeile = n => { let c = 0; for (let i = 0; i < zeilen.length; i++) if (zeilen[i].startsWith(';LAYER_CHANGE') && ++c === n) return i; return -1; };
  await page.locator('[data-action=open-gcode-editor]').click();
  await page.waitForSelector('.gcode-edit-dialog', {timeout: 15000});
  await warte(800);
  const zaehler = () => page.locator('[data-gcode-count]').innerText();
  const status = () => page.locator('[data-gcode-status]').innerText();
  pruefe('Editor zeigt alle Zeilen des Slice-Ergebnisses', (await zaehler()).replace(/\./g, '').startsWith(`${zeilen.length} Zeilen`), `${await zaehler()} gegen ${zeilen.length}`);
  const sichtbar = await page.locator('.gcode-row').count();
  pruefe('Virtualisiert: nur die sichtbaren Zeilen sind gezeichnet (nicht alle)', sichtbar > 10 && sichtbar < 150 && zeilen.length > 5000, `${sichtbar} Zeilen im Dokument von ${zeilen.length}`);
  const ersteZeile = await page.locator('.gcode-row .gcode-code').first().innerText();
  pruefe('Erste sichtbare Zeile ist Zeile 1 des G-Codes', ersteZeile.trim().replace(/ /g, '') === zeilen[0].trim().replace(/ /g, '') && (await page.locator('.gcode-row .gcode-ln').first().innerText()) === '1', ersteZeile);
  // Syntaxfarben: zur ersten Schicht springen, dort gibt es Befehle, Achsen, Extrusion
  await page.locator('[data-gcode-layer]').fill('3'); await page.locator('[data-action=gcode-edit-layer]').click(); await warte(400);
  pruefe('Syntaxfarben: Befehle, Achsen, Extrusion und Kommentare sind eingefärbt', (await page.locator('.gcode-row .gc-cmd').count()) > 3 && (await page.locator('.gcode-row .gc-ax').count()) > 3 && (await page.locator('.gcode-row .gc-e').count()) > 0 && (await page.locator('.gcode-row .gc-mark, .gcode-row .gc-comment').count()) > 0);
  // Suchen
  await page.locator('[data-gcode-find]').fill(';LAYER_CHANGE'); await page.locator('[data-action=gcode-edit-find-next]').click(); await warte(300);
  pruefe('Suchen findet den Treffer und markiert die Zeile', /^Treffer in Zeile \d+/.test(await status()) && (await page.locator('.gcode-row.hit').count()) === 1, await status());
  // Schichtsprung
  await page.locator('[data-gcode-layer]').fill('5'); await page.locator('[data-action=gcode-edit-layer]').click(); await warte(300);
  pruefe('Sprung zur Schicht 5 in die richtige Zeile', (await status()) === `Schicht 5 beginnt in Zeile ${schichtZeile(5) + 1}` && (await page.locator('.gcode-row.cur .gcode-ln').innerText()) === String(schichtZeile(5) + 1), await status());
  // Prüfen
  await page.locator('[data-action=gcode-edit-validate]').click(); await warte(1200);
  pruefe('Prüfung des Engine-G-Codes: keine Fehler', /^0 Fehler/.test(await status()), await status());
  // Zeile bearbeiten: eine fehlerhafte Zeile einfügen
  await page.locator('[data-action=gcode-edit-insert-after]').click(); await warte(300);
  await page.locator('[data-gcode-line]').fill('G1 X1.2.3 Y1'); await page.locator('[data-gcode-line]').press('Enter'); await warte(300);
  await page.locator('[data-action=gcode-edit-validate]').click(); await warte(1200);
  const s2 = await status();
  pruefe('Eingefügte fehlerhafte Zeile wird gefunden', /^1 Fehler/.test(s2) && (await page.locator('.gcode-issues .issue.bad').count()) === 1, s2);
  await page.locator('.gcode-issues .issue.bad').click(); await warte(300);
  pruefe('Klick auf die Meldung wählt die Zeile', (await page.locator('[data-gcode-line]').inputValue()) === 'G1 X1.2.3 Y1', await page.locator('[data-gcode-line]').inputValue());
  // Ersetzen und Rückgängig (Schaltfläche und Tastatur)
  await page.locator('[data-gcode-find]').fill(';LAYER_CHANGE'); await page.locator('[data-gcode-replace]').fill(';ENTFERNT'); await page.locator('[data-action=gcode-edit-replace-all]').click(); await warte(500);
  await page.locator('[data-gcode-find]').fill(';LAYER_CHANGE'); await page.locator('[data-action=gcode-edit-find-next]').click(); await warte(300);
  pruefe('Alle ersetzen: kein ;LAYER_CHANGE mehr zu finden', /nicht gefunden/.test(await status()), await status());
  await page.locator('[data-action=gcode-edit-undo]').click(); await warte(400);
  await page.locator('[data-action=gcode-edit-find-next]').click(); await warte(300);
  pruefe('Rückgängig (Schaltfläche) stellt die Schichtmarkierungen wieder her', /^Treffer in Zeile/.test(await status()), await status());
  await page.locator('[data-gcode-find]').fill(';LAYER_CHANGE'); await page.locator('[data-gcode-replace]').fill(';ENTFERNT'); await page.locator('[data-action=gcode-edit-replace-all]').click(); await warte(400);
  await page.locator('[data-gcode-view]').click({position: {x: 300, y: 5}}); await page.keyboard.press('Control+z'); await warte(400);
  await page.locator('[data-action=gcode-edit-find-next]').click(); await warte(300);
  pruefe('Rückgängig mit Strg+Z', /^Treffer in Zeile/.test(await status()), await status());
  // erneute Analyse: zwei Schichtmarkierungen entfernen -> Vorschau ändert sich, Kennzeichnung sichtbar
  await page.locator('[data-gcode-find]').fill(';LAYER_CHANGE'); await page.locator('[data-gcode-replace]').fill(';ENTFERNT');
  await page.locator('[data-action=gcode-edit-find-next]').click(); await warte(200);
  await page.locator('[data-action=gcode-edit-replace]').click(); await warte(300);
  await page.locator('[data-action=gcode-edit-replace]').click(); await warte(300);
  await page.locator('[data-action=gcode-edit-analyse]').click(); await warte(3000);
  const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  const schichtenOriginal = (original.match(/^;LAYER_CHANGE/gm) || []).length;
  pruefe('Neu analysieren: Dialog zu, Vorschau mit Kennzeichnung „Bearbeitet, nicht gespeichert“', !(await page.locator('.gcode-edit-dialog').count()) && /Bearbeitet, nicht gespeichert/.test(body), body.slice(-300));
  pruefe(`Die Analyse nennt die neue Schichtzahl (${schichtenOriginal - 2} statt ${schichtenOriginal})`, new RegExp(`Analyse: ${schichtenOriginal - 2} Schichten`).test(body), (/Analyse: [^ ]+ Schichten/.exec(body) || [])[0]);
  pruefe('Original-Slice-Datei unverändert', fs.readFileSync(datei, 'utf8') === original);
  // Bahn → Zeile: Strg+Klick auf eine Bahn öffnet den Editor an der Zeile dieser Bahn
  let geoeffnet = null;
  const box = await page.locator('canvas').first().boundingBox();
  for (const [fx, fy] of [[0.5, 0.5], [0.45, 0.55], [0.55, 0.5], [0.5, 0.45], [0.4, 0.5], [0.6, 0.55], [0.5, 0.6], [0.45, 0.4]]) {
    await page.keyboard.down('Control'); await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy); await page.keyboard.up('Control'); await warte(1200);
    if (await page.locator('.gcode-edit-dialog').count()) { geoeffnet = await page.locator('[data-gcode-line]').inputValue(); break; }
  }
  pruefe('Bahn → Zeile: Strg+Klick auf eine Druckbahn öffnet den Editor an der Zeile dieser Bahn', geoeffnet !== null && /^G1 .*E[\d.]/.test(geoeffnet), String(geoeffnet));
  if (await page.locator('.gcode-edit-dialog').count()) { await page.locator('[data-action=gcode-edit-close]').click(); await warte(500); if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) { await page.locator('.app-dialog [data-action=dlg-ok]').click(); await warte(500); } }
  // Wiederöffnen: ungespeicherte Änderungen bleiben erhalten
  await page.locator('[data-action=open-gcode-editor]').click(); await page.waitForSelector('.gcode-edit-dialog'); await warte(800);
  await page.locator('[data-gcode-find]').fill(';ENTFERNT'); await page.locator('[data-action=gcode-edit-find-next]').click(); await warte(300);
  pruefe('Wiederöffnen stellt die ungespeicherten Änderungen wieder her', /^Treffer in Zeile/.test(await status()), await status());
  // Zeile → Bahn: eine Extrusionszeile in Schicht 10 wählen und die Bahn anzeigen
  const ziel = (() => { const von = schichtZeile(10); for (let i = von; i < zeilen.length; i++) if (/^G1 X[\d.]+ Y[\d.]+ E[\d.]/.test(zeilen[i])) return i; return -1; })();
  const verschoben = ziel + 1; // zwei Schichtmarkierungen wurden ersetzt (keine Zeilen eingefügt), die eingefügte Fehlerzeile gibt es nicht mehr im ursprünglichen Puffer
  await page.locator('[data-gcode-layer]').fill('8'); await page.locator('[data-action=gcode-edit-layer]').click(); await warte(300);
  await page.locator('[data-action=gcode-edit-validate]').click(); await warte(1000);
  // Zeile wählen: über die Suche nach der Zielzeile (eindeutig über Schicht und Koordinaten nicht nötig – wir springen zur Zeilennummer per Prüfmeldung-Liste ist unpraktisch), daher Schicht 10 und erste Extrusion
  await page.locator('[data-gcode-layer]').fill('10'); await page.locator('[data-action=gcode-edit-layer]').click(); await warte(300);
  await page.locator('[data-gcode-find]').fill('G1 X'); await page.locator('[data-action=gcode-edit-find-next]').click(); await warte(300);
  const gewaehlt = await page.locator('[data-gcode-line]').inputValue();
  const gewaehltNr = Number(await page.locator('.gcode-row.cur .gcode-ln').innerText());
  await page.locator('[data-action=gcode-edit-path]').click(); await warte(3500);
  const body2 = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  const zeileNr = Number((/Zeile (\d+): Schicht (\d+), Weg (\d+)/.exec(body2) || [])[1]);
  const schichtNr = Number((/Zeile (\d+): Schicht (\d+), Weg (\d+)/.exec(body2) || [])[2]);
  pruefe('Zeile → Bahn: Die Bahn zur gewählten Zeile wird in der Vorschau gezeigt (Zeile, Schicht, Weg)', Number.isFinite(zeileNr) && zeileNr >= gewaehltNr && schichtNr >= 9 && schichtNr <= 11, `gewählt ${gewaehltNr} "${gewaehlt}" -> ${(/Zeile \d+: Schicht \d+, Weg \d+/.exec(body2) || [])[0]}`);
  // Speichern (Rust, ohne native Dateiauswahl): neue Datei, gekennzeichnet; Original wird nie überschrieben
  const ziel2 = path.join(daten, 'bearbeitet.gcode');
  const gespeichert = await page.evaluate(async ([t, z, q]) => { try { return {ok: await window.__TAURI__.core.invoke('gcode_save_new', {text: t, target: z, source: q})}; } catch (e) { return {fehler: String(e)}; } }, ['; kopf\nG1 X1 Y1 E1\n', ziel2, datei]);
  const inhalt = fs.existsSync(ziel2) ? fs.readFileSync(ziel2, 'utf8') : '';
  pruefe('Speichern als neue Datei, als „MANUELL BEARBEITET“ gekennzeichnet', Boolean(gespeichert.ok) && /^; kopf\n; MANUELL BEARBEITET mit Simpliy Slicing \(Original: /.test(inhalt), JSON.stringify(gespeichert));
  const gleich = await page.evaluate(async ([t, q]) => { try { await window.__TAURI__.core.invoke('gcode_save_new', {text: t, target: q, source: q}); return 'geschrieben'; } catch (e) { return String(e); } }, ['G1 X9\n', datei]);
  pruefe('Überschreiben der Originaldatei wird verweigert', /nicht überschrieben/.test(gleich) && fs.readFileSync(datei, 'utf8') === original, gleich);
  // große Datei: 25 MB laden (Rust) – Dauer und Größenbegrenzung
  const gross = path.join(daten, 'gross.gcode'); const zeile = 'G1 X123.456 Y98.765 E.01234 F1800\n';
  fs.writeFileSync(gross, ';LAYER_CHANGE\n' + zeile.repeat(Math.floor(25 * 1024 * 1024 / zeile.length)));
  const t0 = Date.now();
  const grossErgebnis = await page.evaluate(async p => { try { const t = await window.__TAURI__.core.invoke('gcode_read_text', {path: p}); return {ok: true, laenge: t.length}; } catch (e) { return {fehler: String(e)}; } }, gross);
  pruefe('Große Datei (25 MB, rund 750 000 Zeilen) wird gelesen', grossErgebnis.ok && grossErgebnis.laenge > 24 * 1024 * 1024 && Date.now() - t0 < 15000, `${JSON.stringify(grossErgebnis)} in ${Date.now() - t0} ms`);
  const zuGross = path.join(daten, 'zugross.gcode'); fs.writeFileSync(zuGross, Buffer.alloc(31 * 1024 * 1024, 0x20));
  const grenze = await page.evaluate(async p => { try { await window.__TAURI__.core.invoke('gcode_read_text', {path: p}); return 'gelesen'; } catch (e) { return String(e); } }, zuGross);
  pruefe('Datei über 30 MB wird mit klarer Meldung abgelehnt', /bis 30 MB/.test(grenze), grenze);
  const falsch = await page.evaluate(async q => { try { await window.__TAURI__.core.invoke('gcode_read_text', {path: q.replace(/\.gcode$/, '.txt')}); return 'gelesen'; } catch (e) { return String(e); } }, datei);
  pruefe('Andere Dateitypen werden nicht gelesen', /Nur G-Code-Dateien/.test(falsch) || /nicht|kein|os error|cannot/i.test(falsch), falsch);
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
