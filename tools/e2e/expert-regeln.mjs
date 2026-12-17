// Praktischer Test des Expertenmodus in der echten EXE (WebView2 über CDP, Playwright global installiert wie bei tools/video).
// Die App läuft mit eigenem Datenordner (APPDATA/WebView2 im Temp-Ordner); Arbeitsbereich und Engine des Nutzers bleiben unberührt.
// Aufruf: node tools/e2e/expert-regeln.mjs [--exe <Pfad>] [--bericht <Datei.md>]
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
const berichtDatei = arg('--bericht');
const {chromium} = createRequire(path.join(execSync('npm root -g', {encoding: 'utf8'}).trim(), 'x.js'))('playwright');
const warte = ms => new Promise(resolve => setTimeout(resolve, ms));
const freierPort = () => new Promise(resolve => { const s = net.createServer().listen(0, () => { const {port} = s.address(); s.close(() => resolve(port)); }); });

const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'sx-'));
const port = await freierPort();
const kind = spawn(exe, [], {stdio: 'ignore', env: {...process.env, APPDATA: path.join(daten, 'roaming'), WEBVIEW2_USER_DATA_FOLDER: path.join(daten, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`}});
const beenden = () => { spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F'], {stdio: 'ignore'}); };
const ergebnisse = [];
let browser;
const pruefe = (name, ok, detail = '') => { ergebnisse.push({name, ok: Boolean(ok), detail: String(detail)}); console.log(`${ok ? 'OK    ' : 'FEHLER'} ${name}${detail && !ok ? ` — ${detail}` : ''}`); };

try {
  for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await warte(500); } }
  if (!browser) throw Error('Keine Verbindung zur App.');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector('.app-shell', {timeout: 60000});
  const spaeter = page.locator('[data-action=wizard-skip]').first();
  if (await spaeter.isVisible().catch(() => false)) { await spaeter.click(); await warte(400); }

  const workspace = () => { try { return JSON.parse(fs.readFileSync(path.join(daten, 'roaming', 'SimpliySlicing', 'workspace.json'), 'utf8')); } catch { return {}; } };
  const gespeichert = async fn => { for (let i = 0; i < 40; i++) { if (fn(workspace())) return true; await warte(250); } return false; };
  const editor = () => page.locator('textarea[data-expert-draft]');
  const dialog = async (knopf) => { await page.waitForSelector('.app-dialog', {timeout: 5000}); await page.locator(`[data-action=${knopf}]`).click(); await warte(300); };
  const text = () => page.locator('.dialog-body, .app-dialog-body').first().innerText();
  const setzeEditor = async wert => { await editor().fill(wert); await editor().blur(); await warte(150); };
  const rulesJson = async () => JSON.parse(await editor().inputValue());
  const meldung = async () => (await page.locator('.dialog').last().innerText());

  // 1. Standard: ausgeschaltet, deutliche Warnung
  await page.locator('[data-action=help]').click();
  await page.locator('[data-action=help-tab][data-tab=expert]').click();
  await page.waitForSelector('[data-action=expert-toggle]');
  let seite = await meldung();
  pruefe('Standard: Expertenmodus ist aus, kein Editor sichtbar', (await editor().count()) === 0 && /ausgeschaltet/.test(seite));
  pruefe('Warnung vor fehlerhaftem G-Code und Druckerschäden sichtbar', /fehlerhaften G-Code/.test(seite) && /Drucker beschädigen/.test(seite));

  // 2. Einschalten: Abbrechen lässt ihn aus, Bestätigen schaltet ein (Warnung im Dialog)
  await page.locator('[data-action=expert-toggle]').click();
  await page.waitForSelector('.app-dialog');
  const warnung = await page.locator('.app-dialog').innerText();
  pruefe('Bestätigungsdialog warnt vor Druckerschäden', /beschädigen/.test(warnung) && /fehlerhaften G-Code/.test(warnung));
  await page.locator('[data-action=dlg-cancel]').click(); await warte(300);
  pruefe('Abbrechen: bleibt ausgeschaltet', (await editor().count()) === 0);
  await page.locator('[data-action=expert-toggle]').click();
  await dialog('dlg-ok');
  await page.waitForSelector('textarea[data-expert-draft]');
  pruefe('Bestätigen: Expertenmodus aktiv, Editor sichtbar', (await editor().count()) === 1);
  pruefe('Zustand gespeichert (ui.expert_rules)', await gespeichert(w => w.ui?.expert_rules === true));

  // 3. Original zeigt Regeln, keine Änderungen
  let regeln = await rulesJson();
  pruefe('Editor zeigt vollständige Originalregeln', regeln.version === 1 && regeln.variables?.overall_chamber_temperature && regeln.plates?.['Cool Plate'] && regeln.defaults?.chamber_temperatures === 0);
  pruefe('Keine Änderungen gegenüber dem Original', /Keine Änderungen/.test(await meldung()));

  // 4. Gültige Änderung bearbeiten: Prüfen, Übernehmen, Speichern getrennt vom Original
  regeln.defaults.chamber_temperatures = 40;
  regeln.additions = [{id: 'e2e_test', script: 'layer_gcode', where: 'end', condition: 'layer_num == 1', text: 'M117 E2E Test'}];
  await setzeEditor(JSON.stringify(regeln, null, 2));
  await page.locator('[data-action=expert-validate]').click(); await warte(300);
  pruefe('Prüfen: gültige Änderung wird akzeptiert', /Die Regeln sind gültig/.test(await meldung()));
  await page.locator('[data-action=expert-apply]').click();
  await dialog('dlg-ok');
  pruefe('Übernehmen: nur die Differenz zum Original gespeichert', await gespeichert(w => w.vendor_rules?.defaults?.chamber_temperatures === 40 && w.vendor_rules?.additions?.[0]?.id === 'e2e_test' && !w.vendor_rules?.variables && !w.vendor_rules?.orca));
  pruefe('Änderungsliste zeigt die Änderungen', /Standardwert „chamber_temperatures“/.test(await meldung()) && /Zusatzzeilen „e2e_test“/.test(await meldung()));

  // 5. Test gegen Druckerprofile und Markierungstest
  await page.locator('[data-action=expert-test]').click();
  await page.waitForFunction(() => /Test: \d+ Profile geprüft/.test(document.body.innerText), null, {timeout: 120000});
  const test = await meldung();
  pruefe('Regeltest: Katalogprofile geprüft, keine Probleme', /Test: \d+ Profile geprüft, keine Probleme/.test(test), test.match(/Test: [^\n]*/)?.[0]);
  const eingabe = page.locator('input[data-expert-marker]');
  await eingabe.fill('@mat:overall_chamber_temperature@'); await eingabe.blur();
  await page.locator('[data-action=expert-marker-test]').click(); await warte(300);
  const optionen = await page.locator('select[data-expert-material] option').count();
  pruefe('Markierungstest: Material mit Herstellerwerten wählbar oder sauber gemeldet', optionen > 0 || /Kein Material mit Herstellerwerten/.test(await meldung()));

  // 6. Fehlerhafte Regeln werden abgelehnt (nichts gespeichert)
  const gut = JSON.stringify(await rulesJson());
  const fehler = [
    ['unbekannte Regelart (eval)', r => { r.variables.boese = {kind: 'eval', code: 'rm -rf'}; return r; }, /Regelart/],
    ['Düsentemperatur 999 °C in Zusatzzeile', r => { r.additions[0].text = 'M104 S999'; return r; }, /Düsentemperatur 999/],
    ['Betttemperatur 500 °C', r => { r.additions[0].text = 'M140 S500'; return r; }, /Betttemperatur/],
    ['post_process in Zusatzzeile', r => { r.additions[0].text = 'post_process = evil.exe'; return r; }, /nicht erlaubt/],
    ['Firmware-Reset M999', r => { r.additions[0].text = 'M999'; return r; }, /nicht erlaubt/],
    ['Programmaufruf in Zuordnung', r => { r.substitutions.x = 'a; system("calc")'; return r; }, /Ausdruck/],
    ['unbekannter Abschnitt', r => { r.skript = 'node x.js'; return r; }, /Unbekannter Abschnitt/],
    ['Verweiszyklus', r => { r.variables.a = {kind: 'alias', of: 'b'}; r.variables.b = {kind: 'alias', of: 'a'}; return r; }, /zyklus/],
  ];
  // Erst warten, bis die zuvor übernommenen Regeln im Arbeitsbereich gespeichert sind (sonst schlägt die erste Prüfung zufällig fehl).
  for (let i = 0; i < 60 && workspace().vendor_rules?.defaults?.chamber_temperatures !== 40; i++) await warte(500);
  for (const [name, aendere, muster] of fehler) {
    const r = JSON.parse(gut); r.substitutions ??= {};
    await setzeEditor(JSON.stringify(aendere(r), null, 2));
    await page.locator('[data-action=expert-validate]').click(); await warte(250);
    const m = await meldung();
    pruefe(`Fehlerhafte Regel abgelehnt: ${name}`, /Die Regeln sind ungültig/.test(m) && muster.test(m), m.match(/Die Regeln sind ungültig[\s\S]{0,200}/)?.[0]);
    await page.locator('[data-action=expert-apply]').click(); await warte(300);
    const offen = await page.locator('.app-dialog').count();
    if (offen) await page.locator('[data-action=dlg-cancel]').click();
    pruefe(`  … und nicht übernommen: ${name}`, !offen && workspace().vendor_rules?.defaults?.chamber_temperatures === 40 && !JSON.stringify(workspace().vendor_rules).includes('boese'));
  }
  await setzeEditor('{ kaputt');
  await page.locator('[data-action=expert-validate]').click(); await warte(250);
  pruefe('Kein gültiges JSON wird gemeldet', /Kein gültiges JSON/.test(await meldung()));
  await page.locator('[data-action=expert-reload]').click(); await warte(300);
  pruefe('Editor auf gespeicherten Stand zurückgesetzt', (await rulesJson()).defaults.chamber_temperatures === 40);

  // 7. Export (Download) und Import
  const [download] = await Promise.all([page.waitForEvent('download', {timeout: 10000}), page.locator('[data-action=expert-export]').click()]);
  const exportDatei = path.join(daten, 'export.simpliyrules.json');
  await download.saveAs(exportDatei);
  const exportiert = JSON.parse(fs.readFileSync(exportDatei, 'utf8'));
  pruefe('Export: Datei mit Format, Version und nur den Änderungen', exportiert.format === 'SimpliyVendorRules' && exportiert.version === 1 && exportiert.changes.defaults.chamber_temperatures === 40 && !exportiert.changes.variables, JSON.stringify(exportiert).slice(0, 120));

  // 8. Zurücksetzen: Abschnitt, dann alles
  await page.locator('[data-action=expert-reset-section][data-section=additions]').click();
  await dialog('dlg-ok');
  pruefe('Abschnitt zurücksetzen entfernt nur Zusatzzeilen', await gespeichert(w => w.vendor_rules?.defaults?.chamber_temperatures === 40 && !w.vendor_rules?.additions));
  await page.locator('[data-action=expert-reset-all]').click();
  await dialog('dlg-ok');
  pruefe('Alles zurücksetzen: keine Änderungen mehr gespeichert', await gespeichert(w => !w.vendor_rules));
  pruefe('Editor zeigt wieder die Originalwerte', (await rulesJson()).defaults.chamber_temperatures === 0 && /Keine Änderungen/.test(await meldung()));

  // 9. Import: ungültige Datei abgelehnt, gültige übernommen
  const fremd = path.join(daten, 'fremd.json'); fs.writeFileSync(fremd, JSON.stringify({format: 'Anderes', version: 1}));
  const boese = path.join(daten, 'boese.json'); fs.writeFileSync(boese, JSON.stringify({format: 'SimpliyVendorRules', version: 1, changes: {variables: {x: {kind: 'eval'}}}}));
  for (const [datei, muster, name] of [[fremd, /Keine SimpliyVendorRules-Datei/, 'fremde Datei'], [boese, /Regelart/, 'ungültige Regeln']]) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', {timeout: 5000}), page.locator('[data-action=expert-import]').click()]);
    await chooser.setFiles(datei); await warte(500);
    const m = await meldung();
    pruefe(`Import abgelehnt: ${name}`, /Import abgelehnt/.test(m) && muster.test(m), m.match(/Import abgelehnt[\s\S]{0,160}/)?.[0]);
  }
  pruefe('Nach abgelehntem Import nichts gespeichert', !workspace().vendor_rules);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', {timeout: 5000}), page.locator('[data-action=expert-import]').click()]);
  await chooser.setFiles(exportDatei); await warte(400);
  await dialog('dlg-ok');
  pruefe('Import der exportierten Datei stellt die Änderung wieder her', await gespeichert(w => w.vendor_rules?.defaults?.chamber_temperatures === 40));
  pruefe('Editor zeigt die importierte Änderung', (await rulesJson()).defaults.chamber_temperatures === 40);

  // 10. Deaktivieren: Änderungen bleiben gespeichert, wirken aber nicht
  await page.locator('[data-action=expert-toggle]').click(); await warte(400);
  pruefe('Deaktivieren: Editor weg, Hinweis auf nicht angewendete Änderungen', (await editor().count()) === 0 && /Gespeicherte Änderungen \(\d+\) sind vorhanden, werden aber nicht angewendet/.test(await meldung()));
  pruefe('Deaktivieren gespeichert, Änderungen bleiben erhalten', await gespeichert(w => w.ui?.expert_rules === false && w.vendor_rules?.defaults?.chamber_temperatures === 40));
} catch (fehler) {
  pruefe('Ablauf ohne Ausnahme', false, fehler.stack || fehler.message);
} finally {
  try { await browser?.close(); } catch {}
  beenden();
  await warte(700);
  try { fs.rmSync(daten, {recursive: true, force: true}); } catch { /* Temp-Ordner noch gesperrt: unkritisch */ }
}
const fehlgeschlagen = ergebnisse.filter(r => !r.ok);
const bericht = `# Expertenmodus in der EXE (praktischer Test)\n\nEXE: \`${exe}\`\n\n${ergebnisse.map(r => `- ${r.ok ? '✔' : '✖'} ${r.name}${r.ok || !r.detail ? '' : ` — ${r.detail}`}`).join('\n')}\n\n**${ergebnisse.length - fehlgeschlagen.length} von ${ergebnisse.length} Prüfungen bestanden.**\n`;
if (berichtDatei) fs.writeFileSync(berichtDatei, bericht);
console.log(`\n${ergebnisse.length - fehlgeschlagen.length} von ${ergebnisse.length} Prüfungen bestanden.`);
process.exit(fehlgeschlagen.length ? 2 : 0);
