// Praktischer Test in der echten EXE: Bei eingestellter Sprache „Englisch“ darf auf den Hauptseiten kein Deutsch mehr sichtbar sein.
// Der Test stellt die Sprache um, öffnet Prozessdialog (alle Reiter), Druckerverwaltung, Hilfe und weitere Fenster und sammelt sichtbaren Text
// (Text, Platzhalter, Hinweise) mit deutschen Wortformen. Deutsche Eigennamen aus Katalogen (Drucker-/Materialnamen) zählen nicht.
// Aufruf: node tools/e2e/sprache-englisch.mjs [--exe <Pfad>] [--erlaubt <Anzahl, Standard 3: Modellname und Namen mit ß>] [--liste <Datei>]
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
const erlaubt = Number(arg('--erlaubt') || 3);
const {chromium} = createRequire(path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'x.js'))('playwright');
const warte = ms => new Promise(resolve => setTimeout(resolve, ms));
const port = await new Promise(resolve => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => resolve(port)); }); });
const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-'));
fs.mkdirSync(path.join(daten, 'roaming', 'SimpliySlicing'), {recursive: true});
fs.copyFileSync(testArbeitsbereich(null), path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'));
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});

// Deutsche Wortformen: Umlaute/ß oder häufige deutsche Wörter. Englische Texte enthalten beides praktisch nie.
const DEUTSCH = /[äöüÄÖÜß]|\b(und|oder|nicht|der|die|das|wird|werden|für|mit|von|zum|zur|eine?n?|kein|keine|bitte|fehler|datei|speichern|öffnen|löschen|schicht|düse|drucker|prozess|einstellung\w*|wählen|neu|alle|zurück|abbrechen|hinzufügen|bearbeiten)\b/i;
const sammeln = () => document.evaluate && (() => {
  const aus = [];
  const sichtbar = el => { for (let e = el; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden') return false; } return true; };
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) {
    const n = w.currentNode, p = n.parentElement, t = n.nodeValue.trim();
    if (!p || !t || /^(SCRIPT|STYLE|TEXTAREA|PRE|CODE)$/.test(p.tagName) || p.closest('[data-i18n-skip],textarea,pre,code,input,select option,.model-name,.process-name')) continue;
    if (sichtbar(p)) aus.push(t);
  }
  for (const el of document.querySelectorAll('[title],[placeholder],[aria-label]')) {
    if (!sichtbar(el)) continue;
    for (const a of ['title', 'placeholder', 'aria-label']) { const v = el.getAttribute(a); if (v && v.trim()) aus.push(v.trim()); }
  }
  return aus;
})();

const funde = new Map(); // Text → Ort
const ergebnisse = [];
const pruefe = (name, ok, detail = '') => { ergebnisse.push({name, ok: Boolean(ok)}); console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${detail && !ok ? ` — ${detail}` : ''}`); };
let browser;
async function scan(page, ort) {
  const texte = await page.evaluate(sammeln);
  for (const t of texte) if (DEUTSCH.test(t) && !/^[©;]/.test(t) && !/^Würfel_/.test(t) && !funde.has(t)) funde.set(t, ort);
}
async function schliessen(page) {
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await warte(250); }
  for (const sel of ['[data-action=cancel-process]', '[data-action=close-modal]', '[data-action=help-close]']) {
    const el = page.locator(sel).first(); if (await el.count()) { await el.click({timeout: 2000}).catch(() => {}); await warte(300); }
  }
}
async function oeffnen(page, aktion, ort, danach) {
  const knopf = page.locator(`[data-action=${aktion}]`).first();
  if (!(await knopf.count())) { console.log(`   (Schaltfläche ${aktion} nicht vorhanden – ${ort} übersprungen)`); return false; }
  await knopf.click({timeout: 5000}).catch(() => {}); await warte(1200);
  await scan(page, ort);
  if (danach) await danach();
  await schliessen(page);
  return true;
}

try {
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('.app-shell', {timeout: 60000});
  await page.evaluate(() => localStorage.setItem('simpliy.language.preference', 'en'));
  await page.reload(); await page.waitForSelector('.app-shell', {timeout: 60000}); await warte(3000);
  pruefe('Sprache steht auf Englisch', await page.evaluate(() => document.documentElement.lang) === 'en');
  await scan(page, 'Hauptfenster');
  await oeffnen(page, 'open-process', 'Prozessdialog', async () => {
    const tabs = await page.locator('[data-action=tab]').evaluateAll(l => l.map(e => e.dataset.tab));
    for (const tab of tabs) {
      await page.locator(`[data-action=tab][data-tab="${tab.replace(/"/g, '\\"')}"]`).first().click({timeout: 3000}).catch(() => {}); await warte(500);
      await scan(page, `Prozess › ${tab}`);
      const seiten = await page.locator('[data-action=settings-page]').count();
      for (let s = 1; s < Math.min(seiten, 8); s++) { await page.locator('[data-action=settings-page]').nth(s).click({timeout: 2000}).catch(() => {}); await warte(300); await scan(page, `Prozess › ${tab} › Seite ${s + 1}`); }
    }
  });
  await oeffnen(page, 'open-printers', 'Druckerverwaltung');
  await oeffnen(page, 'help', 'Hilfe', async () => {
    const tabs = await page.locator('[data-action=help-tab]').count();
    for (let i = 0; i < Math.min(tabs, 10); i++) { await page.locator('[data-action=help-tab]').nth(i).click({timeout: 2000}).catch(() => {}); await warte(300); await scan(page, `Hilfe › Reiter ${i + 1}`); }
  });
  await oeffnen(page, 'open-calibration', 'Kalibrierung');
  await oeffnen(page, 'open-export', 'Export');
  // Slicen, damit Vorschau, Upload und G-Code-Editor erreichbar sind.
  await page.locator('[data-action=slice-now]').click({timeout: 5000}).catch(() => {});
  for (let i = 0; i < 180 && !(await page.locator('[data-action=open-gcode-editor]').count()); i++) {
    await warte(1000);
    if (await page.locator('[data-action=slice-select-ok]').count()) await page.locator('[data-action=slice-select-ok]').click().catch(() => {});
    else if (await page.locator('.app-dialog [data-action=dlg-ok]').count()) await page.locator('.app-dialog [data-action=dlg-ok]').click().catch(() => {});
  }
  await warte(1500);
  await scan(page, 'Vorschau');
  await oeffnen(page, 'open-upload', 'Upload');
  await oeffnen(page, 'open-gcode-editor', 'G-Code-Editor');
  pruefe(`Deutsche Texte bei Sprache Englisch: ${funde.size} (erlaubt ${erlaubt})`, funde.size <= erlaubt);
} catch (fehler) {
  pruefe('Ablauf ohne Ausnahme', false, fehler.stack || fehler.message);
} finally {
  try { await browser?.close(); } catch {}
  spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F'], {stdio: 'ignore'});
  await warte(700);
  try { fs.rmSync(daten, {recursive: true, force: true}); } catch { /* Temp-Ordner noch gesperrt: unkritisch */ }
}
const liste = [...funde].map(([t, o]) => `${o}\t${t.replace(/\s+/g, ' ').slice(0, 1200)}`);
if (arg('--liste')) fs.writeFileSync(path.resolve(arg('--liste')), liste.join('\n'));
else for (const z of liste.slice(0, 80)) console.log('  DE  ' + z);
const schlecht = ergebnisse.filter(r => !r.ok);
console.log(`\n${ergebnisse.length - schlecht.length} von ${ergebnisse.length} Prüfungen bestanden.`);
process.exit(schlecht.length ? 2 : 0);
