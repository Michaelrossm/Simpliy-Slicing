// Echte EXE und Engine: Slicen unmittelbar nach dem Start (Basisprofil lädt noch) und unmittelbar nach schnellen Drucker-, Material-,
// Düsen- und Prozesswechseln. Geprüft wird, dass der G-Code genau die zuletzt gewählten Einstellungen trägt (keine veralteten Werte)
// und dass kein Wechsel mit „Basisprofil noch nicht geladen“ scheitert.
// Aufruf: node tools/e2e/profilwechsel.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>] [--runden <n>]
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
const runden = Number(arg('--runden') || 3);
const {chromium} = createRequire(path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'x.js'))('playwright');
const warte = ms => new Promise(r => setTimeout(r, ms));
let fehler = 0, gesamt = 0;
const pruefe = (name, ok, detail = '') => { gesamt++; if (!ok) fehler++; console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${!ok && detail ? ` — ${detail}` : ''}`); };

const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
const ws = JSON.parse(fs.readFileSync(testArbeitsbereich(arg('--arbeitsbereich')), 'utf8'));
const mk3s = ws.printers.find(p => p.id === 'test-mk3s'), cr = ws.printers.find(p => p.id === 'test-cr3d');
if (!mk3s || !cr) throw Error('Testarbeitsbereich ohne MK3S- und CR-3D-Drucker.');
const datei = path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json');
fs.mkdirSync(path.dirname(datei), {recursive: true});
fs.writeFileSync(datei, JSON.stringify(ws));
const vorschau = path.join(os.tmpdir(), 'SimpliySlicing', 'preview');
const einstellung = (g, key) => (g.match(new RegExp(`^; ${key} = (.*)$`, 'm')) || [])[1];

const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => r(port)); }); });
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
let browser;
try {
  for (let i = 0; i < 100 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(300); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  const meldungen = [], alleMeldungen = [];
  const text = async () => (await page.locator('body').innerText()).replace(/\s+/g, ' ');

  /** Sofort slicen (ohne Wartezeit davor); liefert den neuen G-Code oder '' samt gesehener Fehlermeldung. */
  async function slicen() {
    const start = Date.now();
    if (!(await page.locator('[data-action=slice-now]').count())) { await page.locator('[data-action=model-view]').first().click(); }
    await page.locator('[data-action=slice-now]').click();
    for (let i = 0; i < 180; i++) {
      await warte(500);
      if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click();
      else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click();
      const t = await text();
      const treffer = t.match(/.{0,80}(Basisprofil ist noch nicht geladen|während der Vorbereitung gewechselt).{0,40}/);
      if (treffer) { alleMeldungen.push(treffer[1]); meldungen.push(treffer[0]); }
      if (await page.locator('[data-action=cancel-slice]').count()) continue;
      const f = fs.existsSync(vorschau) ? fs.readdirSync(vorschau).map(n => path.join(vorschau, n)).find(n => n.endsWith('.gcode') && fs.statSync(n).mtimeMs > start) : null;
      if (f) { await warte(1500); return fs.readFileSync(f, 'utf8'); }
      if (i > 20 && /Bereit/.test(t) && meldungen.length) return '';
    }
    return '';
  }
  const auswahl = async sel => (await page.locator(sel).first().count()) ? page.locator(sel).first() : null;
  async function waehle(sel, wert) {
    const el = await auswahl(sel);
    if (!el) throw Error(`Auswahlfeld fehlt: ${sel}`);
    await el.selectOption(wert);
    for (let i = 0; i < 4; i++) { await warte(60); if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click(); }
  }
  const materialFeld = '[data-field=proc-material], select[data-field=proc-preset][data-kind=material]';
  const bett = v => String(v || '').replace(/\s+/g, '');
  const betten = new Set();
  /** Alle Engine-Einstellungen am Dateiende („; key = value“). */
  const konfig = g => new Map([...g.matchAll(/^; ([a-z][a-z0-9_]*) = (.*)$/gm)].map(m => [m[1], m[2]]));
  /** Gleicher Stand nach einer Ruhepause ohne Änderung erneut geslicet: Jede Abweichung wäre eine veraltete Einstellung im schnellen Slice. */
  async function vergleicheMitRuhe(schnell, name) {
    await warte(4000);
    const ruhig = await slicen();
    if (!ruhig) return pruefe(`  ${name}: Vergleichs-Slice nach Ruhepause`, false, meldungen.join(' | '));
    const a = konfig(schnell), b = konfig(ruhig);
    const abweichend = [...new Set([...a.keys(), ...b.keys()])].filter(k => a.get(k) !== b.get(k));
    pruefe(`  ${name}: alle ${b.size} Engine-Einstellungen gleich wie nach Ruhepause (keine veralteten Werte)`, b.size > 100 && abweichend.length === 0, abweichend.slice(0, 6).map(k => `${k}: ${a.get(k)} ≠ ${b.get(k)}`).join('; '));
  }

  // 1. Direkt nach dem Start slicen, solange das Basisprofil noch lädt.
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  const erster = await slicen();
  pruefe('Slicen unmittelbar nach dem Start wartet auf das Basisprofil und liefert G-Code', Boolean(erster), meldungen.join(' | '));

  // 2. Schnelle Wechsel im Prozessdialog, danach sofort slicen; Ergebnis muss dem letzten Stand entsprechen.
  const folgen = [];
  for (let r = 0; r < runden; r++) folgen.push(r % 2 ? ['test-mk3s', 'test-pla'] : ['test-cr3d', 'test-petg']);
  let duesenGewechselt = 0;
  for (const aktuell of folgen) {
    const [ziel, material] = aktuell;
    meldungen.length = 0;
    if (!(await page.locator('[data-action=open-process]').count())) { await page.locator('[data-action=model-view]').first().click(); await warte(300); }
    await page.locator('[data-action=open-process]').first().click(); await page.waitForSelector('[data-field=proc-printer]', {timeout: 10000});
    // Hin und her, ohne Pause, und mit dem Ziel als letztem Stand
    for (const [p, m] of [[ziel === 'test-cr3d' ? 'test-mk3s' : 'test-cr3d', material === 'test-pla' ? 'test-petg' : 'test-pla'], [ziel, material], [ziel === 'test-cr3d' ? 'test-mk3s' : 'test-cr3d', material], [ziel, material]]) {
      await waehle('[data-field=proc-printer]', p);
      if (await auswahl(materialFeld)) await waehle(materialFeld, m);
    }
    // Düse ebenfalls schnell hin und her (sofern der Drucker mehrere Düsen anbietet); letzter Stand: je Runde abwechselnd
    const duesenFeld = 'select[data-field=proc-preset][data-kind=nozzle]';
    const duesen = (await auswahl(duesenFeld)) ? await page.locator(duesenFeld).first().evaluate(s => [...s.options].map(o => o.value).filter(Boolean)) : [];
    if (duesen.length >= 2) {
      const zielDuese = duesen[folgen.indexOf(aktuell) % duesen.length];
      for (const d of [...duesen.filter(x => x !== zielDuese), zielDuese]) await waehle(duesenFeld, d);
      duesenGewechselt++;
    }
    const duesenText = await (await auswahl('select[data-field=proc-preset][data-kind=nozzle]'))?.evaluate(s => s.options[s.selectedIndex]?.text) || '';
    const duese = Number(duesenText.replace(',', '.').replace(/[^\d.]/g, '')) || null;
    await page.locator('[data-action=accept-process]').click();
    for (let i = 0; i < 4; i++) { await warte(60); if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click(); }
    const g = await slicen();
    const drucker = ziel === 'test-cr3d' ? cr : mk3s;
    pruefe(`Wechsel auf ${drucker.name} / ${material}: G-Code entsteht ohne Profil-Ladefehler`, Boolean(g), meldungen.join(' | '));
    if (!g) continue;
    pruefe(`  Druckbett von ${drucker.name}`, bett(einstellung(g, 'bed_shape')) === bett(drucker.settings.bed_shape), `${einstellung(g, 'bed_shape')} statt ${drucker.settings.bed_shape}`);
    pruefe(`  Düse wie im Dialog gewählt (${duese} mm)`, duese !== null && Math.abs(Number(String(einstellung(g, 'nozzle_diameter')).split(',')[0]) - duese) < 1e-6, `${einstellung(g, 'nozzle_diameter')} statt ${duese} (${duesenText})`);
    await vergleicheMitRuhe(g, `${drucker.name} / ${material}`);
    betten.add(bett(einstellung(g, 'bed_shape')));
  }
  pruefe(`Düsenwechsel ausgeführt (${duesenGewechselt} von ${folgen.length} Runden)`, duesenGewechselt > 0);
  pruefe('Die Wechsel haben tatsächlich verschiedene Drucker geslicet (Test ist empfindlich)', betten.size === 2, [...betten].join(' | '));

  // 3. Schnelle Prozesswechsel in der Liste, danach sofort slicen: Das Bauteil bleibt bei seinem zugeordneten Prozess.
  meldungen.length = 0;
  if (!(await page.locator('[data-action=pick-process]').count())) { await page.locator('[data-action=model-view]').first().click(); await warte(300); }
  for (let i = 0; i < 6; i++) await page.locator('[data-action=pick-process]').nth(i % 2).click();
  const g = await slicen();
  pruefe('Nach schnellen Prozesswechseln entsteht G-Code ohne Profil-Ladefehler', Boolean(g), meldungen.join(' | '));
  if (g) await vergleicheMitRuhe(g, 'nach Prozesswechseln');
  pruefe('Keine Meldung „Basisprofil noch nicht geladen“ im gesamten Ablauf', !alleMeldungen.some(m => /Basisprofil/.test(m)), alleMeldungen.join(' | '));
} catch (e) {
  pruefe('Ablauf', false, String(e));
} finally {
  await browser?.close().catch(() => {});
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']);
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
