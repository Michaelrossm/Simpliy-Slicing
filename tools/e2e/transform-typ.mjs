// Echte EXE: Drehen ohne Verschieben, Skalieren mehrerer Teile, Modelltyp ändern (mit Slicen), Überwachung reparierter Modelle.
// Aufruf: node tools/e2e/transform-typ.mjs [--exe <Pfad>] [--arbeitsbereich <Datei>] [--bilder <Ordner>]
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

const daten = fs.mkdtempSync(path.join(os.tmpdir(), "sb-"));
/** Binäres STL eines Quaders. */
function quader(sx, sy, sz) {
  const v = [[0, 0, 0], [sx, 0, 0], [sx, sy, 0], [0, sy, 0], [0, 0, sz], [sx, 0, sz], [sx, sy, sz], [0, sy, sz]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const b = Buffer.alloc(84 + f.length * 50);
  b.writeUInt32LE(f.length, 80);
  f.forEach((tri, i) => tri.forEach((p, j) => v[p].forEach((x, a) => b.writeFloatLE(x, 84 + i * 50 + 12 + j * 12 + a * 4))));
  return b;
}
const offen = (...m) => { const b = quader(...m); const kurz = Buffer.from(b.subarray(0, b.length - 50)); kurz.writeUInt32LE(11, 80); return kurz; };
const datei_ = name => path.join(daten, name);
fs.writeFileSync(datei_("block.stl"), quader(20, 10, 30));
fs.writeFileSync(datei_("klein.stl"), quader(8, 8, 8));
fs.writeFileSync(datei_("offen.stl"), offen(20, 20, 10));
const quelle = testArbeitsbereich(arg("--arbeitsbereich"));
const ws = JSON.parse(fs.readFileSync(quelle, "utf8"));
const erster = ws.processes.find(p => p.id === ws.active_process_id) || ws.processes[0];
if (!ws.printers.some(p => p.id === erster.printer_id)) erster.printer_id = ws.printers[0].id;
ws.processes = [erster];
const plate = ws.ui.active_plate;
ws.models = [["a", "block.stl", 60, 100], ["b", "block.stl", 120, 100], ["c", "klein.stl", 170, 100], ["d", "offen.stl", 120, 160]].map(([id, f, x, y]) => ({id, name: "Teil " + id.toUpperCase(), path: datei_(f), plate, position: [x, y], process: erster.id}));
ws.ui.selected_model_id = "a"; ws.ui.dock_open = false;
const datei = path.join(daten, "roaming", "SimpliySlicing", "workspace.json");
fs.mkdirSync(path.dirname(datei), {recursive: true});
fs.writeFileSync(datei, JSON.stringify(ws));
const gespeichert = () => JSON.parse(fs.readFileSync(datei, "utf8"));
const modellDaten = id => gespeichert().models.find(m => m.id === id);
const nah = (a, b) => Math.abs(a - b) < 0.01;

async function start() {
  const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => r(port)); }); });
  const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview' + port), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
  let browser;
  for (let i = 0; i < 100 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(300); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('[data-action=slice-now]', {timeout: 60000});
  await warte(5000);
  return {kind, browser, page, port, ende: async () => { await browser.close().catch(() => {}); spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F']); await warte(2000); }};
}

let app;
try {
  app = await start();
  let {page} = app;
  const modell = n => page.locator("[data-action=pick-model]").nth(n);
  const menue = () => page.locator(".context-menu");
  const dialog = () => page.locator(".app-dialog");
  const bild = async name => { if (bilder) await page.screenshot({path: path.join(bilder, name)}); };
  const werkzeug = async name => { if (!(await page.locator("[data-transform=" + name + "], #repair-tolerance").count()) || name === "repair") { await page.locator("[data-action=select-tool][data-tool=" + (name === "repair" ? "repair" : name === "rotation" ? "rotate" : name === "position" ? "move" : "scale") + "]").first().click(); await warte(700); } };
  const setze = async (name, achse, wert) => { await werkzeug(name); const f = page.locator("[data-transform=" + name + "][data-axis=\"" + achse + "\"]").first(); await f.fill(String(wert)); await f.press("Tab"); await warte(1500); };

  await modell(0).click(); await warte(500);
  await setze("rotation", 1, 90);
  let a = modellDaten("a");
  pruefe("Drehen um Y: Teil bleibt an seinem Platz", nah(a.position[0], 45) && nah(a.position[1], 100) && !a.bedZ, JSON.stringify(a));
  await bild("drehen.png");

  await modell(1).click({modifiers: ["Control"]}); await warte(700);
  await setze("scale", 0, 50);
  a = modellDaten("a"); const b = modellDaten("b");
  pruefe("Skalieren wirkt auf alle markierten Teile", nah(a.scale?.[0], 50) && nah(b.scale?.[0], 50) && !modellDaten("c").scale, JSON.stringify([a.scale, b.scale]));
  pruefe("jedes bleibt an seinem Platz", nah(b.position[0], 120) && nah(a.position[0] + 7.5, 60), JSON.stringify([a.position, b.position]));
  await bild("skalieren.png");

  await modell(2).click(); await warte(600);
  await setze("position", 0, 60);
  await modell(2).click({button: "right"}); await warte(500);
  await menue().getByRole("menuitem", {name: /Modelltyp ändern/}).click(); await warte(500);
  await menue().getByRole("menuitem", {name: /Parameter-Modifikator/}).click(); await warte(500);
  await bild("typ.png");
  await menue().getByRole("menuitem", {name: /Teil A/}).click(); await warte(2000);
  const ziel = modellDaten("a");
  pruefe("Modelltyp ändern: Modell wird Parameter-Modifikator", gespeichert().models.length === 3 && ziel.volumes?.[0]?.shape === "mesh" && ziel.volumes[0].kind === "ParameterModifier", JSON.stringify(gespeichert().models.map(m => m.id)));
  await bild("modifikator.png");

  const vorschau = path.join(os.tmpdir(), "SimpliySlicing", "preview");
  const seit = Date.now();
  await page.locator("[data-action=slice-now]").click(); await warte(1500);
  if (await page.locator("[data-action=slice-select-ok]").count()) await page.locator("[data-action=slice-select-ok]").click();
  let gcode = null;
  for (let i = 0; i < 120 && !gcode; i++) {
    await warte(1000);
    if (await page.locator(".app-dialog [data-action=dlg-ok]").count()) await page.locator(".app-dialog [data-action=dlg-ok]").click();
    if (await page.locator("[data-action=cancel-slice]").count()) continue;
    gcode = fs.existsSync(vorschau) ? fs.readdirSync(vorschau).map(f => path.join(vorschau, f)).find(f => f.endsWith(".gcode") && fs.statSync(f).mtimeMs > seit) : null;
  }
  pruefe("Slicen mit dem neuen Modifikator gelingt (echte Engine)", Boolean(gcode), (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(-400));
  if (!(await page.locator("[data-action=slice-now]").count())) { await page.locator("[data-action=model-view]").first().click(); await warte(1000); }

  await modell(0).click(); await warte(600);
  if (!(await page.locator("[data-action=restore-volume]").count())) { await page.locator("[data-action=select-tool][data-tool=volumes]").first().click(); await warte(700); }
  await page.locator("[data-action=restore-volume]").click(); await warte(2000);
  pruefe("Wieder eigenes Modell", gespeichert().models.length === 4 && !modellDaten("a").volumes?.length && modellDaten("c")?.path.endsWith("klein.stl"));

  await page.locator("[data-action=pick-model]").filter({hasText: "Teil D"}).click(); await warte(600);
  await werkzeug("repair");
  if (!(await page.locator("[data-action=repair-apply]").count())) { await page.locator("[data-action=select-tool][data-tool=repair]").first().click(); await warte(700); }
  await page.locator("[data-action=repair-apply]").click(); await warte(4000);
  let d = modellDaten("d");
  const erstes = d.path;
  pruefe("Reparatur merkt Original und Stand", d.original_path?.endsWith("offen.stl") && d.derived === "repair" && Boolean(d.original_stamp) && d.path !== d.original_path, JSON.stringify(d));
  fs.writeFileSync(datei_("offen.stl"), offen(30, 20, 10));
  await page.waitForSelector(".app-dialog", {timeout: 15000});
  pruefe("geänderte Originaldatei eines reparierten Modells: Nachfrage", /offen\.stl/.test(await dialog().innerText()));
  await page.locator(".app-dialog [data-action=dlg-ok]").click(); await warte(5000);
  d = modellDaten("d");
  pruefe("neu geladen und erneut repariert", d.path !== erstes && d.original_path?.endsWith("offen.stl") && fs.statSync(d.path).size === 84 + 12 * 50, JSON.stringify(d));

  await app.ende();
  fs.writeFileSync(datei_("offen.stl"), offen(35, 20, 10));
  app = await start(); page = app.page;
  const gefragt = await page.waitForSelector(".app-dialog", {timeout: 20000}).then(() => true, () => false);
  pruefe("Änderung bei geschlossenem Programm wird nach dem Start bemerkt", gefragt);
} catch (e) {
  pruefe("Ablauf", false, String(e));
} finally {
  await app?.ende();
}
console.log(`${gesamt - fehler} von ${gesamt} Prüfungen bestanden`);
process.exit(fehler ? 1 : 0);
