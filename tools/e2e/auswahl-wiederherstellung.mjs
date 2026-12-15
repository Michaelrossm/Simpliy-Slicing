// Echte EXE: Mehrfachauswahl, Entf, Rechtsklickmenü, Gruppieren, Neuladen geänderter STL, Anzeigeabsturz und Neustart.
// Aufruf: node tools/e2e/auswahl-wiederherstellung.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>] [--bilder <Ordner>]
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
const bilder = arg('--bilder');
if (bilder) fs.mkdirSync(bilder, {recursive: true});
const {chromium} = createRequire(path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'x.js'))('playwright');
const warte = ms => new Promise(r => setTimeout(r, ms));
let fehler = 0, gesamt = 0;
const pruefe = (name, ok, detail = '') => { gesamt++; if (!ok) fehler++; console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${!ok && detail ? ` — ${detail}` : ''}`); };

const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
const stl = path.join(daten, 'teil.stl');
/** Binäres STL eines Quaders. */
function quader(sx, sy, sz) {
  const v = [[0, 0, 0], [sx, 0, 0], [sx, sy, 0], [0, sy, 0], [0, 0, sz], [sx, 0, sz], [sx, sy, sz], [0, sy, sz]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const b = Buffer.alloc(84 + f.length * 50);
  b.writeUInt32LE(f.length, 80);
  f.forEach((tri, i) => tri.forEach((p, j) => v[p].forEach((x, a) => b.writeFloatLE(x, 84 + i * 50 + 12 + j * 12 + a * 4))));
  return b;
}
fs.writeFileSync(stl, quader(20, 20, 10));
const quelle = testArbeitsbereich(arg('--arbeitsbereich'));
const ws = JSON.parse(fs.readFileSync(quelle, 'utf8'));
const erster = ws.processes.find(p => p.id === ws.active_process_id) || ws.processes[0];
if (!ws.printers.some(p => p.id === erster.printer_id)) erster.printer_id = ws.printers[0].id;
const kopie = (id, name) => ({...structuredClone(erster), id, name, printer_id: erster.printer_id, library_id: undefined});
ws.processes = [erster, kopie('e2e-p2', 'Zusatz B'), kopie('e2e-p3', 'Zusatz C')];
const plate = ws.ui.active_plate;
ws.models = [0, 1, 2].map(i => ({id: `e2e-m${i}`, name: `Teil ${'ABC'[i]}`, path: stl, plate, position: [60 + i * 40, 100]}));
ws.ui.selected_model_id = 'e2e-m0';
const datei = path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json');
fs.mkdirSync(path.dirname(datei), {recursive: true});
fs.writeFileSync(datei, JSON.stringify(ws));
const gespeichert = () => JSON.parse(fs.readFileSync(datei, 'utf8'));

async function start() {
  const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => r(port)); }); });
  const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview' + port), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
  let browser;
  for (let i = 0; i < 100 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(300); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  for (let i = 0; i < 100 && !browser.contexts()[0]?.pages()[0]; i++) await warte(300); // Seite erscheint erst nach der CDP-Verbindung
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(5000);
  return {kind, browser, page, port, ende: async () => { await browser.close().catch(() => {}); spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']); await warte(2000); }};
}

let app;
try {
  app = await start();
  let {page} = app;
  const modell = n => page.locator('[data-action=pick-model]').nth(n);
  const prozess = n => page.locator('[data-action=pick-process]').nth(n);
  const markiert = art => page.locator(`[data-action=pick-${art}].selected`).count();
  const menue = () => page.locator('.context-menu');
  const bild = async name => { if (bilder) await page.screenshot({path: path.join(bilder, name)}); };

  await prozess(1).click(); await warte(500);
  await prozess(2).click({modifiers: ['Control']}); await warte(500);
  pruefe('Strg+Klick markiert zwei Prozesse', await markiert('process') === 2);
  await prozess(0).click(); await warte(500);
  await prozess(2).click({modifiers: ['Shift']}); await warte(500);
  pruefe('Umschalt+Klick markiert den Bereich', await markiert('process') === 3);
  await prozess(1).click(); await warte(500);
  await prozess(2).click({modifiers: ['Control']}); await warte(500);
  await page.keyboard.press('Delete'); await warte(700);
  pruefe('Entf bei Prozessen fragt nach', await page.locator('.app-dialog').count() === 1 && /2 Prozesse/.test(await page.locator('.app-dialog').innerText()));
  await page.locator('.app-dialog [data-action=dlg-ok]').click(); await warte(1200);
  pruefe('beide Prozesse gelöscht', await page.locator('[data-action=pick-process]').count() === 1);

  await modell(0).click(); await warte(500);
  await modell(1).click({modifiers: ['Control']}); await warte(500);
  pruefe('Strg+Klick markiert zwei Modelle', await markiert('model') === 2);
  await modell(1).click({button: 'right'}); await warte(400);
  const text = await menue().innerText();
  pruefe('Rechtsklick zeigt das eigene Menü', ['Modell umbenennen', 'Kopieren', 'Einfügen', 'Entfernen', 'Gruppieren', 'Gruppierung auflösen', 'Netzeigenschaften'].every(t => text.includes(t)), text);
  await bild('menue.png');
  await menue().getByRole('menuitem', {name: /^Gruppieren/}).click(); await warte(900);
  await modell(2).click(); await warte(500);
  await modell(0).click(); await warte(900);
  pruefe('Klick auf ein gruppiertes Teil markiert die Gruppe', await markiert('model') === 2);
  await page.keyboard.press('Control+c'); await page.keyboard.press('Control+v'); await warte(1200);
  pruefe('Kopieren und Einfügen der Gruppe', await page.locator('[data-action=pick-model]').count() === 5);
  await page.keyboard.press('Delete'); await warte(1200);
  pruefe('Entf entfernt alle markierten Teile ohne Nachfrage', await page.locator('[data-action=pick-model]').count() === 3 && await page.locator('.app-dialog').count() === 0);
  await page.keyboard.press('Control+z'); await warte(1200);
  pruefe('Rückgängig bringt sie zurück', await page.locator('[data-action=pick-model]').count() === 5);
  await page.keyboard.press('Control+y'); await warte(1200);

  const canvas = page.locator('.gl-host canvas');
  const flaeche = await canvas.boundingBox();
  await canvas.click({button: 'right', position: {x: 12, y: flaeche.height / 2}}); await warte(400);
  pruefe('Rechtsklick auf die leere Platte: nur Platten-Funktionen', await menue().count() === 1 && /Modell importieren/.test(await menue().innerText()) && !/umbenennen/.test(await menue().innerText()));
  await bild('menue-platte.png');
  await page.keyboard.press('Escape'); await warte(300);
  const blockiert = await page.evaluate(() => { const e = new MouseEvent('contextmenu', {bubbles: true, cancelable: true}); document.querySelector('.footer').dispatchEvent(e); return e.defaultPrevented; });
  pruefe('Browsermenü ist außerhalb von Textfeldern abgeschaltet', blockiert);

  const groesse = async () => {
    await modell(2).click({button: 'right'}); await warte(400);
    await menue().getByRole('menuitem', {name: /Netzeigenschaften/}).click(); await warte(700);
    const t = await page.locator('.app-dialog').innerText();
    await page.locator('.app-dialog [data-action=dlg-ok]').click(); await warte(700);
    return t;
  };
  pruefe('Netzeigenschaften zeigen die Größe', /20\.00 × 20\.00 × 10\.00/.test(await groesse()));
  fs.writeFileSync(stl, quader(30, 20, 15));
  await page.waitForSelector('.app-dialog', {timeout: 15000});
  pruefe('überschriebene STL: Nachfrage erscheint von selbst', /teil\.stl[\s\S]*geändert/.test(await page.locator('.app-dialog').innerText()));
  await bild('neu-laden.png');
  await page.locator('.app-dialog [data-action=dlg-cancel]').click(); await warte(5000);
  pruefe('abgelehnt: bleibt alt und fragt nicht erneut', await page.locator('.app-dialog').count() === 0 && /20\.00 × 20\.00 × 10\.00/.test(await groesse()));
  fs.writeFileSync(stl, quader(40, 20, 15));
  await page.waitForSelector('.app-dialog', {timeout: 15000});
  await page.locator('.app-dialog [data-action=dlg-ok]').click(); await warte(2500);
  pruefe('bestätigt: neues Netz geladen', /40\.00 × 20\.00 × 15\.00/.test(await groesse()));

  const vorher = gespeichert();
  const cdp = await page.context().newCDPSession(page);
  cdp.send('Page.crash').catch(() => {});
  await warte(8000);
  await app.browser.close().catch(() => {});
  // Nach dem Neustart steht die Verbindung manchmal, bevor die Seite angemeldet ist: bis zu viermal neu verbinden.
  for (let versuch = 0; versuch < 4; versuch++) {
    app.browser = await chromium.connectOverCDP(`http://127.0.0.1:${app.port}`);
    for (let i = 0; i < 50 && !app.browser.contexts()[0]?.pages()[0]; i++) await warte(300);
    if (app.browser.contexts()[0]?.pages()[0]) break;
    await app.browser.close().catch(() => {});
    await warte(3000);
  }
  page = app.page = app.browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 30000});
  await warte(3000);
  pruefe('Anzeigeabsturz: Oberfläche lädt neu, Modelle und Prozesse bleiben', await page.locator('[data-action=pick-model]').count() === vorher.models.length && await page.locator('[data-action=pick-process]').count() === 1);

  await app.ende();
  app = await start();
  page = app.page;
  pruefe('nach hartem Beenden und Neustart sind Modelle, Gruppe und Prozesse erhalten', await page.locator('[data-action=pick-model]').count() === vorher.models.length && gespeichert().models.filter(m => m.group).length === 2);
  await app.ende();
  fs.writeFileSync(datei, '{beschädigt');
  app = await start();
  page = app.page;
  pruefe('beschädigter Arbeitsbereich: Sicherung wird wiederhergestellt', await page.locator('[data-action=pick-model]').count() === vorher.models.length, await page.locator('body').innerText().then(t => t.slice(0, 200)));
} catch (e) {
  pruefe('Ablauf', false, String(e));
} finally {
  await app?.ende();
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
