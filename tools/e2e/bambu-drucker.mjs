// Praktischer Test in der echten EXE: Bambu-Drucker im Assistenten anlegen (Düsenwahl mit Originalprofil-Abweichungen, Plattenliste, Sperrfläche).
// Eigener Datenordner (APPDATA/WebView2 im Temp-Ordner). Aufruf: node tools/e2e/bambu-drucker.mjs [--exe <Pfad>]
import {execSync, spawn, spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const projekt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : null; };
const exe = path.resolve(arg('--exe') || path.join(projekt, 'src-tauri', 'target', 'release', 'simpliy-slicing.exe'));
const {chromium} = createRequire(path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'x.js'))('playwright');
const warte = ms => new Promise(resolve => setTimeout(resolve, ms));
const port = await new Promise(resolve => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => resolve(port)); }); });
const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
const katalog = JSON.parse(fs.readFileSync(path.join(projekt, 'frontend', 'printer-catalog.json'), 'utf8'));
const ergebnisse = [];
let browser;
const pruefe = (name, ok, detail = '') => { ergebnisse.push({name, ok: Boolean(ok)}); console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${detail && !ok ? ` — ${detail}` : ''}`); };
const workspace = () => { try { return JSON.parse(fs.readFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), 'utf8')); } catch { return {}; } };

async function drucker(page, id, groesse) {
  await page.locator('[data-live=wizard-filter]').fill(id.replace(/^bambu-/, '').replace(/-04-preview$/, '').replace(/-/g, ' '));
  await warte(300);
  await page.locator(`[data-action=wizard-pick][data-id="${id}"]`).click();
  await warte(300);
  for (let schritt = 0; schritt < 2; schritt++) { await page.locator('[data-action=wizard-next]').click(); await warte(250); } // Drucker -> Bauraum -> Düse
  const knopf = page.locator(`[data-action=wizard-nozzle][data-size="${groesse}"]`);
  if (await knopf.count()) { await knopf.click(); await warte(250); }
  for (let schritt = 0; schritt < 3; schritt++) { await page.locator('[data-action=wizard-next]').click(); await warte(250); } // Düse -> Material -> Verbindung -> Fertig
  // eingeschränktes Herstellerprofil: Hinweise bestätigen (Pflicht)
  const bestaetigung = page.locator('[data-wiz=ackLimited]');
  if (await bestaetigung.count()) { await bestaetigung.check(); await warte(200); }
  await page.locator('[data-action=wizard-finish]').click();
  await page.locator('[data-action=wizard-finish]').waitFor({state: 'detached', timeout: 60000}); // Anlegen kann länger dauern
  await warte(1500);
}

try {
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('.app-shell', {timeout: 60000});
  // Willkommensdialog: erst „Drucker einrichten“ (Ansicht wizard), dann erscheint die Suche
  await page.locator('[data-action=wizard-view][data-view=wizard]').first().click({timeout: 20000});
  await page.waitForSelector('[data-live=wizard-filter]', {timeout: 20000});

  // Düsenwahl: 0,6 mm bei der X1 Carbon (Sperrfläche, düsenspezifischer Startcode, Rückzug)
  await drucker(page, 'bambu-x1-carbon-04-preview', '0.6');
  const x1c = katalog.find(e => e.id === 'bambu-x1-carbon-04-preview');
  let w = workspace();
  const p = (w.printers || []).find(x => x.catalog_id === 'bambu-x1-carbon-04-preview');
  pruefe('X1 Carbon angelegt (Katalog-ID, Variante)', p && p.variant === 'X1 Carbon', JSON.stringify(Object.keys(w.printers?.[1] || {})));
  pruefe('Düse 0,6 mm übernommen', p && Number(p.settings?.nozzle_diameter) === 0.6, p?.settings?.nozzle_diameter);
  pruefe('Rückzug der 0,6-mm-Düse aus dem Originalprofil (1,4 mm)', p && Number(p.process_defaults?.retract_length) === x1c.nozzleVariants['0.6'].process.retract_length, JSON.stringify(p?.process_defaults));
  pruefe('Startcode der 0,6-mm-Düse (nicht der 0,4-mm-Startcode)', p && p.settings?.start_gcode === x1c.nozzleVariants['0.6'].scripts.start_gcode && p.settings.start_gcode !== x1c.scripts.start_gcode);
  pruefe('Druckplatten und Sperrfläche am Drucker, im Profil gespeichert', p && JSON.stringify(p.plates) === JSON.stringify(x1c.plates) && JSON.stringify(p.exclude_areas) === JSON.stringify([[0, 0, 18, 28]]), JSON.stringify([p?.plates, p?.exclude_areas]));
  pruefe('Noch keine Druckplatte gewählt (Pflicht beim Export)', p && !p.bed_type);

  // Grunddüse: 0,4 mm bei der P2S, danach bleibt alles beim Grundprofil
  await page.locator('[data-action=wizard-start]').click().catch(() => {});
  await warte(500);
  const hub = page.locator('[data-action=wizard-view][data-view=wizard]').first();
  await hub.or(page.locator('[data-live=wizard-filter]')).first().waitFor({timeout: 30000}).catch(() => {});
  if (await hub.count()) { await hub.click(); await warte(300); }
  await drucker(page, 'bambu-p2s-04-preview', '0.4');
  w = workspace();
  const q = (w.printers || []).find(x => x.catalog_id === 'bambu-p2s-04-preview');
  const p2s = katalog.find(e => e.id === 'bambu-p2s-04-preview');
  pruefe('P2S angelegt mit 0,4 mm und Grundprofil-Rückzug', q && Number(q.settings?.nozzle_diameter) === 0.4 && Number(q.process_defaults?.retract_length) === p2s.process.retract_length, JSON.stringify(q?.process_defaults));
  pruefe('P2S ohne Sperrfläche (Original hat keine)', q && !q.exclude_areas?.length);
  pruefe('P2S: Nachbildung der ersten Schicht an (layer_gcode), Düse 0,4 mm als angewendet gemerkt', q && JSON.stringify(q.first_layer_scripts) === JSON.stringify(['layer_gcode']) && q.first_layer_emulation === true && q.nozzle_applied === 0.4, JSON.stringify([q?.first_layer_scripts, q?.nozzle_applied]));

  // Nachträglicher Düsenwechsel im Prozess (Einstellung nozzle_diameter): Herstellerwerte der neuen Düse
  const aendereDuese = async wert => {
    await page.locator('[data-action=open-process]').first().click(); await warte(700);
    await page.locator('[data-live=search]').first().fill('nozzle_diameter'); await warte(500);
    await page.locator('[data-action=goto-setting][data-key=nozzle_diameter]').first().click(); await warte(600);
    const feld = page.locator('[data-setting="nozzle_diameter"]').first();
    await feld.fill(wert); await feld.blur(); await warte(1800);
    await page.locator('[data-action=accept-process]').click(); await warte(1500); // OK: erst jetzt wird der Drucker abgeglichen
  };
  await aendereDuese('0.6');
  w = workspace();
  const r = (w.printers || []).find(x => x.catalog_id === 'bambu-p2s-04-preview');
  const v06 = p2s.nozzleVariants['0.6'];
  pruefe('Düsenwechsel auf 0,6 mm: Druckerprofil auf die neue Düse gebracht (angewendet, Düse)', r && r.nozzle_applied === 0.6 && Number(r.settings?.nozzle_diameter) === 0.6, JSON.stringify([r?.nozzle_applied, r?.settings?.nozzle_diameter]));
  pruefe('Düsenwechsel: Prozess-Vorgaben der 0,6-mm-Düse im Druckerprofil', r && Object.entries(v06.process || {}).every(([k, val]) => JSON.stringify(r.process_defaults?.[k]) === JSON.stringify(val)), JSON.stringify(r?.process_defaults));
  const prozess = (w.processes || []).find(x => x.printer_id === r?.id);
  pruefe('Düsenwechsel: Prozess des Druckers folgt (Düse und Vorgaben, Herkunft Hersteller)', prozess && Number(prozess.values?.nozzle_diameter) === 0.6 && Object.entries(v06.process || {}).every(([k, val]) => JSON.stringify(prozess.values?.[k]) === JSON.stringify(val)), JSON.stringify(prozess?.values));
  await aendereDuese('0.4');
  w = workspace();
  const z = (w.printers || []).find(x => x.catalog_id === 'bambu-p2s-04-preview');
  pruefe('Zurück auf 0,4 mm: Grundprofil wiederhergestellt', z && z.nozzle_applied === 0.4 && Object.entries(p2s.process || {}).every(([k, val]) => JSON.stringify(z.process_defaults?.[k]) === JSON.stringify(val)), JSON.stringify(z?.process_defaults));
  // Abbrechen im Prozessdialog: Düse und Drucker bleiben unverändert (der Dialog arbeitet auf einem Schnappschuss)
  await page.locator('[data-action=open-process]').first().click(); await warte(700);
  await page.locator('[data-live=search]').first().fill('nozzle_diameter'); await warte(500);
  await page.locator('[data-action=goto-setting][data-key=nozzle_diameter]').first().click(); await warte(600);
  const feld2 = page.locator('[data-setting="nozzle_diameter"]').first(); await feld2.fill('0.8'); await feld2.blur(); await warte(800);
  await page.locator('[data-action=cancel-process]').last().click(); await warte(500);
  if (await page.locator('.app-dialog').count()) { await page.locator('[data-action=dlg-ok]').click(); await warte(1200); }
  w = workspace();
  const y = (w.printers || []).find(x => x.catalog_id === 'bambu-p2s-04-preview');
  const prozess2 = (w.processes || []).find(x => x.printer_id === y?.id);
  pruefe('Abbrechen im Prozessdialog: Drucker bleibt bei 0,4 mm, Prozess zurückgesetzt', y && y.nozzle_applied === 0.4 && Number(prozess2?.values?.nozzle_diameter) === 0.4, JSON.stringify([y?.nozzle_applied, prozess2?.values?.nozzle_diameter]));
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
