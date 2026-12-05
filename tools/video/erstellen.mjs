// Zentraler Befehl für alle Erklärvideos (YouTube-fertig, ohne KI und ohne weiteren Tokenverbrauch wiederholbar).
//   node tools/video/erstellen.mjs                 alle Szenarien
//   node tools/video/erstellen.mjs ueberblick      ein Szenario (mehrere Namen möglich)
//   node tools/video/erstellen.mjs --liste         vorhandene Szenarien anzeigen
// Ergebnis je Video in videos/youtube/<name>/: MP4 (15 FPS, max. 1920 × 1080, H.264/AAC), SRT de/en, Sprechertext de/en,
// YouTube-Angaben de/en (Titel, Beschreibung, Kapitel), Vorschaubilder de/en. Dazu videos/youtube/bericht.md mit allen Prüfungen.
// Optionen: --crf 0-51 (Standard 23)  --preset veryfast  --ausgabe <Ordner>  --exe <simpliy-slicing.exe>
//           --verbinden <Port> (laufende App mit Debug-Port nutzen, nichts starten)  --einbrennen de|en (Untertitel ins Bild, nach videos/einbrand)
// Jedes Video startet die App frisch mit eigenem Datenordner (APPDATA/WebView2 in einem Temp-Ordner); die Datenisolierung wird geprüft.
// Voraussetzung (einmalig, global): npm install -g playwright ffmpeg-static  und  npx playwright install chromium
import {execSync, spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {leseBefehl, waehleSzenarien, leseStream, pruefeStream, LAYOUT} from './optionen.mjs';
import {starteAufnahme} from './aufnahme.mjs';
import {erstelleWerkzeuge, installiereOverlay, entferneOverlay} from './grundfunktionen.mjs';
import {srt, sprechertext, youtubeDatei, pruefeCues, pruefeKapitel, SPRACHEN} from './ausgabe.mjs';

const ordner = path.dirname(fileURLToPath(import.meta.url));
const projekt = path.resolve(ordner, '..', '..');
const szenarienOrdner = path.join(ordner, 'szenarien');
const vorhanden = fs.readdirSync(szenarienOrdner).filter(f => f.endsWith('.mjs') && !f.startsWith('_')).map(f => path.basename(f, '.mjs')).sort();

let befehl;
try { befehl = leseBefehl(process.argv.slice(2)); } catch (fehler) { console.error(fehler.message); process.exit(1); }
const {namen, optionen, liste} = befehl;
if (liste) { console.log(vorhanden.join('\n')); process.exit(0); }
let auswahl;
try { auswahl = waehleSzenarien(namen, vorhanden); } catch (fehler) { console.error(fehler.message); process.exit(1); }

const ausgabe = path.resolve(optionen.ausgabe || path.join(projekt, 'videos', optionen.einbrennen ? 'einbrand' : 'youtube'));

// Globale Pakete (nicht im Projekt installiert, damit das Projekt keine zusätzlichen Abhängigkeiten bekommt)
const globalRoot = execSync('npm root -g', {encoding: 'utf8'}).trim();
const globalRequire = createRequire(path.join(globalRoot, 'x.js'));
const {chromium} = globalRequire('playwright');
const ffmpeg = (() => {
  if (process.env.SIMPLIY_FFMPEG) return process.env.SIMPLIY_FFMPEG;
  try { return globalRequire('ffmpeg-static'); } catch { /* weiter mit PATH */ }
  if (spawnSync('ffmpeg', ['-version'], {stdio: 'ignore'}).status === 0) return 'ffmpeg';
  console.error('ffmpeg fehlt: npm install -g ffmpeg-static (oder SIMPLIY_FFMPEG setzen).');
  process.exit(1);
})();

const exe = path.resolve(optionen.exe || path.join(projekt, 'src-tauri', 'target', 'release', 'simpliy-slicing.exe'));
if (!optionen.verbinden && !fs.existsSync(exe)) { console.error(`Simpliy nicht gefunden: ${exe} (Pfad mit --exe angeben)`); process.exit(1); }

const freierPort = () => new Promise(resolve => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => resolve(port)); }); });
const warte = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---- Datenisolierung: echte Benutzerdaten und die portable Engine dürfen sich nie ändern ------------------------------------------------
const GESCHUETZT = [
  ['Arbeitsbereich (APPDATA\\SimpliySlicing)', path.join(process.env.APPDATA || '', 'SimpliySlicing')],
  ['Programmdaten (LOCALAPPDATA\\SimpliySlicing)', path.join(process.env.LOCALAPPDATA || '', 'SimpliySlicing')],
  ['Portable Engine', process.env.SIMPLIY_TEST_ENGINE ? path.dirname(process.env.SIMPLIY_TEST_ENGINE) : ''],
];
function fingerabdruck(wurzel) {
  if (!wurzel || !fs.existsSync(wurzel)) return 'nicht vorhanden';
  const hash = createHash('sha256');
  let dateien = 0, bytes = 0;
  const gehe = dir => {
    for (const eintrag of fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      const voll = path.join(dir, eintrag.name);
      if (eintrag.isDirectory()) { hash.update(`d:${eintrag.name}`); gehe(voll); continue; }
      let s; try { s = fs.statSync(voll); } catch { continue; }
      dateien++; bytes += s.size;
      hash.update(`${path.relative(wurzel, voll)}|${s.size}|${Math.floor(s.mtimeMs)}`);
    }
  };
  try { gehe(wurzel); } catch (e) { return `Fehler: ${e.code}`; }
  return `${dateien} Dateien, ${bytes} Bytes, ${hash.digest('hex').slice(0, 16)}`;
}
const vorher = GESCHUETZT.map(([name, p]) => [name, p, fingerabdruck(p)]);
const isolation = () => vorher.map(([name, p, alt]) => ({name, unveraendert: alt === fingerabdruck(p), stand: alt}));

// ---- App starten --------------------------------------------------------------------------------------------------------------------------
async function verbinde(port) {
  for (let i = 0; i < 60; i++) {
    try { return await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); }
  }
  throw new Error(`Keine Verbindung zu Simpliy auf Port ${port}.`);
}

/** App frisch starten (eigener Datenordner); liefert {browser, daten, beenden}. */
async function starteApp(frisch) {
  if (optionen.verbinden) return {browser: await verbinde(optionen.verbinden), daten: null, beenden: async () => {}};
  const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-'));
  const port = await freierPort();
  const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), ...(frisch ? {LOCALAPPDATA: path.join(daten, 'local')} : {}),
    WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
  const beenden = async () => {
    spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F'], {stdio: 'ignore'});
    await warte(700);
    fs.rmSync(daten, {recursive: true, force: true});
  };
  try { return {browser: await verbinde(port), daten, beenden}; } catch (fehler) { await beenden(); throw fehler; }
}

/**
 * Frisch-Szenarien: Das Programm sucht beim Start eine Engine und findet auf diesem Rechner die fest hinterlegte portable. In der Demonstrations-
 * umgebung (nur Seite, Produktivcode unverändert) meldet die Hülle „keine Engine gefunden“ und lässt den gespeicherten Engine-Pfad leer;
 * danach lädt die Seite neu. So beginnt die Ersteinrichtung wirklich ohne Engine.
 */
async function ohneEngineStart(page) {
  await page.context().addInitScript(() => {
    const flicke = t => {
      if (!t || t.__ohneEngine) return t;
      const orig = t.core.invoke.bind(t.core);
      const invoke = (name, args) => name === 'detect_engine' ? Promise.resolve({configured: '', detected: [], note: ''})
        : name === 'get_workspace' ? orig(name, args).then(w => { if (w && typeof w === 'object') w.engine_path = ''; return w; }) : orig(name, args);
      return {...t, core: {...t.core, invoke}, __ohneEngine: true};
    };
    let wert = window.__TAURI__ ? flicke(window.__TAURI__) : undefined;
    Object.defineProperty(window, '__TAURI__', {configurable: true, get: () => wert, set: v => { wert = flicke(v); }});
  });
  await page.reload();
  await page.waitForSelector('.app-shell', {timeout: 60000});
}

// ---- Dateien schreiben ---------------------------------------------------------------------------------------------------------------------
function jpgAusPng(png, datei) {
  const r = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-i', '-', '-vf', 'scale=1280:720', '-q:v', '3', datei], {input: png});
  if (r.status !== 0) throw new Error(`Vorschaubild konnte nicht erstellt werden: ${r.stderr}`);
}
const schreibe = (datei, text) => fs.writeFileSync(datei, text.endsWith('\n') ? text : `${text}\n`, 'utf8');

async function einVideo(name) {
  const modul = await import(pathToFileURL(path.join(szenarienOrdner, `${name}.mjs`)).href);
  const meta = modul.meta;
  if (!meta?.titel?.de || !meta.titel.en || !meta.beschreibung?.de || !meta.beschreibung.en) throw new Error('Szenario braucht export const meta = {titel, beschreibung} in de und en.');
  const brennt = optionen.einbrennen;
  const zielOrdner = brennt ? ausgabe : path.join(ausgabe, name);
  fs.mkdirSync(zielOrdner, {recursive: true});
  const datei = path.join(zielOrdner, brennt ? `${name}.${brennt}.mp4` : `${name}.mp4`);
  fs.rmSync(datei.replace(/\.mp4$/, '-fehler.png'), {force: true}); // Rest eines früheren Fehlversuchs
  const {browser, daten: appDaten, beenden} = await starteApp(Boolean(modul.frisch));
  let aufnahme = null, fehler = null, page = null, v = null, ergebnis = null, appOrdnerGenutzt = null;
  try {
    page = browser.contexts()[0]?.pages()[0];
    if (!page) throw new Error('Kein Simpliy-Fenster gefunden.');
    await page.waitForSelector('.app-shell', {timeout: 60000});
    if (modul.frisch) await ohneEngineStart(page);
    // Willkommensdialog der Ersteinrichtung: schließen, außer das Szenario zeigt ihn selbst (export const willkommen = true)
    const spaeter = page.locator('[data-action=wizard-skip]').first();
    if (!modul.willkommen && await spaeter.isVisible().catch(() => false)) { await spaeter.click(); await warte(400); }
    aufnahme = await starteAufnahme({page, ffmpeg, datei, ...optionen});
    await installiereOverlay(page);
    v = erstelleWerkzeuge(page, {aufnahme, einbrennen: brennt});
    // Einheitliches Intro
    
    await v.karte({titel: meta.titel, zeile: {de: 'Simpliy Slicing – Erklärvideo', en: 'Simpliy Slicing – tutorial video'}}, 4000);
    await modul.default(v);
    if (v.daten.kapitel[0]) v.daten.kapitel[0].start = 0; // das erste Kapitel umfasst das Intro (YouTube verlangt 0:00)
    if (!v.daten.vorschau.de) await v.vorschaubild(meta.titel);
    // Einheitliches Outro
    await entferneOverlay(page);
    await installiereOverlay(page);
    await v.karte({titel: {de: 'Danke fürs Zuschauen', en: 'Thanks for watching'}, zeile: {de: 'Simpliy Slicing', en: 'Simpliy Slicing'},
      fuss: 'Simpliy Slicing nutzt das unveränderte PrusaSlicer 3.0 als externen Slicing-Kern · uses unmodified PrusaSlicer 3.0 as external engine'}, 4000);
    await warte(500);
    await entferneOverlay(page);
  } catch (e) {
    fehler = e;
    // Bild des Fehlerzustands neben das Video legen (zum Anpassen des Szenarios)
    await page?.screenshot({path: datei.replace(/\.mp4$/, '-fehler.png')}).catch(() => {});
  }
  ergebnis = aufnahme ? await aufnahme.stopp() : null;
  appOrdnerGenutzt = appDaten ? fs.existsSync(path.join(appDaten, 'roaming', 'SimpliySlicing', 'workspace.json')) : null;
  await beenden();
  if (fehler) throw fehler;
  if (ergebnis.code !== 0) throw new Error(`ffmpeg endete mit Code ${ergebnis.code}.`);

  // ---- Abnahme: automatische Prüfungen statt Bildbetrachtung ----
  const info = spawnSync(ffmpeg, ['-hide_banner', '-i', datei], {encoding: 'utf8'}).stderr;
  const strom = leseStream(info);
  const probleme = pruefeStream(strom);
  const {fehler: textFehler, warnungen} = pruefeCues(v.daten.cues, strom.sekunden);
  const kapitelFehler = pruefeKapitel(v.daten.kapitel, strom.sekunden);
  const iso = isolation();
  for (const i of iso) if (!i.unveraendert) probleme.push(`Datenisolierung verletzt: ${i.name} hat sich geändert`);
  if (appOrdnerGenutzt === false) probleme.push('Die App hat den isolierten Datenordner nicht benutzt (kein workspace.json im Temp-Ordner)');
  probleme.push(...textFehler, ...kapitelFehler);
  const lb = v.daten.lesbarkeit;
  for (const [ziel, px] of lb.ziele) if (px < 12) probleme.push(`Erklärtes Element zu klein: ${ziel} (${px.toFixed(1)} px im fertigen Bild)`);

  if (!brennt) {
    for (const s of SPRACHEN) {
      schreibe(path.join(zielOrdner, `${name}.${s}.srt`), srt(v.daten.cues, s));
      schreibe(path.join(zielOrdner, `${name}.sprechertext.${s}.md`), sprechertext(v.daten.cues, s, meta.titel[s]));
      schreibe(path.join(zielOrdner, `${name}.youtube.${s}.md`), youtubeDatei(meta, v.daten.kapitel, s));
      jpgAusPng(v.daten.vorschau[s], path.join(zielOrdner, `${name}.vorschaubild.${s}.jpg`));
    }
  }
  const mb = fs.statSync(datei).size / 1048576;
  console.log(`  ${probleme.length ? 'PRÜFUNG FEHLGESCHLAGEN' : 'fertig'}: ${datei} (${strom.sekunden.toFixed(1)} s, ${strom.fps} FPS, ${strom.breite}×${strom.hoehe}, ${mb.toFixed(1)} MB)`);
  for (const p of probleme) console.error(`    FEHLER: ${p}`);
  for (const w of warnungen.slice(0, 6)) console.log(`    Hinweis: ${w}`);
  return {name, datei: path.relative(projekt, datei), strom, mb, probleme, warnungen, iso, kapitel: v.daten.kapitel, textstellen: v.daten.cues.length,
    lesbarkeit: {kleinste: lb.kleinste, klein: Object.fromEntries(lb.klein), ziele: Object.fromEntries(lb.ziele), pruefungen: lb.pruefungen}, frisch: Boolean(modul.frisch)};
}

// ---- Lauf und Bericht ----------------------------------------------------------------------------------------------------------------------
const ergebnisse = [];
let fehlerzahl = 0;
for (const name of auswahl) {
  console.log(`Video "${name}" ...`);
  try {
    const r = await einVideo(name);
    ergebnisse.push(r);
    if (r.probleme.length) fehlerzahl++;
  } catch (e) { fehlerzahl++; ergebnisse.push({name, probleme: [e.message]}); console.error(`  FEHLER bei "${name}": ${e.message}`); }
}

if (!optionen.einbrennen) {
  const indexDatei = path.join(ausgabe, 'index.json');
  let index = {};
  try { index = JSON.parse(fs.readFileSync(indexDatei, 'utf8')); } catch { /* neu */ }
  for (const r of ergebnisse) if (r.datei) index[r.name] = {datei: r.datei, sekunden: r.strom.sekunden, fps: r.strom.fps, groesse: `${r.strom.breite}x${r.strom.hoehe}`, mb: Number(r.mb.toFixed(1)), kapitel: r.kapitel.length, erstellt: new Date().toISOString()};
  fs.mkdirSync(ausgabe, {recursive: true});
  fs.writeFileSync(indexDatei, JSON.stringify(index, null, 2), 'utf8');
  const zeilen = ['# Bericht der Videoerstellung', '', `Stand: ${new Date().toISOString()} · Layout ${LAYOUT.breite}×${LAYOUT.hoehe} ×${LAYOUT.skala}`, '',
    '| Video | Dauer | Format | Größe | Prüfung |', '|---|---|---|---|---|'];
  for (const r of ergebnisse) {
    if (!r.datei) { zeilen.push(`| ${r.name} | – | – | – | FEHLER: ${r.probleme.join('; ')} |`); continue; }
    zeilen.push(`| ${r.name} | ${r.strom.sekunden.toFixed(1)} s | ${r.strom.breite}×${r.strom.hoehe}, ${r.strom.fps} FPS, ${r.strom.codec}/${r.strom.audio} | ${r.mb.toFixed(1)} MB | ${r.probleme.length ? 'FEHLER: ' + r.probleme.join('; ') : 'ok'} |`);
  }
  zeilen.push('', '## Datenisolierung', '');
  for (const r of ergebnisse.filter(x => x.iso)) zeilen.push(`- **${r.name}** (${r.frisch ? 'auch LOCALAPPDATA leer' : 'APPDATA/WebView2 isoliert, Engine nur gelesen'}): ${r.iso.map(i => `${i.name}: ${i.unveraendert ? 'unverändert' : 'GEÄNDERT'}`).join(' · ')}`);
  zeilen.push('', '## Lesbarkeit der Oberfläche', '');
  for (const r of ergebnisse.filter(x => x.lesbarkeit)) zeilen.push(`- **${r.name}**: kleinste Schrift der ganzen Oberfläche ${Number.isFinite(r.lesbarkeit.kleinste) ? r.lesbarkeit.kleinste.toFixed(1) : '–'} px im Video (${r.lesbarkeit.pruefungen} Messungen); erklärte Elemente mindestens ${Object.values(r.lesbarkeit.ziele).length ? Math.min(...Object.values(r.lesbarkeit.ziele)).toFixed(1) : '–'} px${Object.keys(r.lesbarkeit.klein).length ? `; kleinste Beschriftungen: ${Object.entries(r.lesbarkeit.klein).sort((a, b) => a[1] - b[1]).slice(0, 6).map(([k, px]) => `${k} ${px.toFixed(1)}`).join(', ')}` : ''}`);
  zeilen.push('', '## Hinweise zu Text und Tempo', '');
  for (const r of ergebnisse.filter(x => x.warnungen?.length)) zeilen.push(`- **${r.name}**: ${r.warnungen.length} Hinweis(e), z. B. ${r.warnungen.slice(0, 3).join('; ')}`);
  fs.writeFileSync(path.join(ausgabe, 'bericht.md'), zeilen.join('\n') + '\n', 'utf8');
}
console.log(fehlerzahl ? `${fehlerzahl} von ${auswahl.length} Videos mit Fehlern.` : `${auswahl.length} Video(s) erstellt und geprüft: ${ausgabe}`);
process.exit(fehlerzahl ? 2 : 0);
