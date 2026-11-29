// Vollständiges Einführungsvideo: vom ersten Programmstart bis zum gespeicherten G-Code mit G-Code-Vorschau.
// Texte nach dem Quellcode: ui/printer-wizard.js, ui/help-dialog.js, ui/feature-panels.js, app.js (sliceNow, Statusmeldungen, Vorschau-Zusammenfassung),
// ui/workbench.js (renderPreviewControls: Abspielen, Tempo, Schicht, Farbe, Weg, „Nur diese Schicht“, Leerfahrten), actions/job.js (Export).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {engineInstallieren, druckerEinrichten, MODELL} from './_gemeinsam.mjs';

export const frisch = true;      // alles neu: leerer Datenordner, leerer Engine-Ordner, Engine-Download
export const willkommen = true;

export const meta = {
  titel: {de: 'Simpliy Slicing komplett: vom ersten Start bis zum G-Code', en: 'Simpliy Slicing from start to finish: first launch to G-code'},
  beschreibung: {
    de: 'Der komplette Weg in Simpliy Slicing: Prusa-Engine installieren, Drucker einrichten, Bauteil importieren, slicen, G-Code-Vorschau ansehen und G-Code speichern.',
    en: 'The complete workflow in Simpliy Slicing: install the Prusa engine, set up a printer, import a part, slice, inspect the G-code preview and save the G-code.',
  },
  tags: ['Einführung', 'Tutorial', 'G-Code', 'beginner guide', 'slicing'],
};

const ziel = path.join(os.tmpdir(), 'sv-export', 'Stuetzen.gcode');

export default async function (v) {
  await engineInstallieren(v);
  await druckerEinrichten(v);

  v.kapitel('Bauteil importieren', 'Import a part');
  await v.befehlAntwort('choose_models', [{path: MODELL, name: path.basename(MODELL)}]);
  await v.untertitel('Jetzt das Bauteil: „Modell importieren“ öffnet die Dateiauswahl für STL, 3MF, OBJ, STEP und AMF.', 'Now the part: "Modell importieren" opens the file chooser for STL, 3MF, OBJ, STEP and AMF.', 6000);
  await v.klick('[data-action=model-upload]', {pause: 800});
  await v.warteAuf('input[data-model-enabled]', 60000);
  await v.warte(1500);
  await v.untertitel('Das Bauteil liegt auf dem Druckbett. Die Ansicht lässt sich mit der Maus drehen und zoomen.', 'The part sits on the print bed. You can rotate and zoom the view with the mouse.', 5500);
  await v.kameraDrehen(140, -40);
  await v.kameraAnsicht('fit');

  v.kapitel('Prozess prüfen', 'Check the process');
  await v.untertitel('Der Prozess bestimmt, wie gedruckt wird. „Prozesseinstellungen bearbeiten“ öffnet ihn.', 'The process defines how the part is printed. "Prozesseinstellungen bearbeiten" opens it.', 5500);
  await v.klick('[data-action=open-process]', {pause: 1200});
  await v.warteAuf('.process-dialog');
  await v.untertitel('Oben stehen Drucker und Auto-Konfigurationen, darunter die Reiter mit allen Einstellungen.', 'At the top are the printer and the auto-configurations, below them the tabs with all settings.', 5500);
  await v.klick('[data-action=tab][data-tab="Schicht"]', {pause: 300});
  await v.untertitel('Für den ersten Druck genügen die Vorgaben. Mit „OK“ geht es zurück.', 'The defaults are enough for a first print. "OK" takes you back.', 4500);
  await v.klick('[data-action=accept-process]', {pause: 1000});

  v.kapitel('Slicen', 'Slice');
  await v.untertitel('„Jetzt slicen“ lässt die Prusa-Engine den G-Code berechnen.', '"Jetzt slicen" lets the Prusa engine calculate the G-code.', 4500);
  await v.klick('button.slice', {pause: 500});
  await v.untertitel('Der Fortschritt steht unten in der Statusleiste. Im Video ist die Rechenzeit gekürzt.', 'The progress is shown in the status bar at the bottom. The calculation time is shortened in this video.', 4500);
  await v.uebersprungen(() => v.warteBis(() => /Vorschau bereit|Platte vorbereitet/.test(document.querySelector('#job-status')?.textContent || ''), null, 600000));
  const status = await v.lies('#job-status');
  if (!/Vorschau bereit/.test(status)) throw new Error(`Slicen nicht erfolgreich: ${status}`);
  await v.untertitel(`Fertig: ${status}.`, `Done: ${status.replace('Vorschau bereit', 'preview ready').replace('Schichten', 'layers')}.`, 4500);

  v.kapitel('G-Code-Vorschau', 'G-code preview');
  if (!(await v.page.locator('.preview-controls').first().isVisible().catch(() => false))) await v.klick('[data-action=preview-view]', {pause: 1500});
  await v.warteAuf('.preview-controls', 30000);
  await v.untertitel('Die G-Code-Vorschau zeigt jede Schicht und jede Bahn, die der Drucker fahren wird.', 'The G-code preview shows every layer and every path the printer will follow.', 5500);
  await v.zeige('.preview-sidebar', 1500);
  await v.untertitel('Links die Zusammenfassung: Bauzeit, Materiallänge, Materialvolumen, Materialgewicht und Schichtzahl.', 'On the left is the summary: build time, material length, volume, weight and number of layers.', 6500);
  await v.untertitel('Mit dem Schichtregler blätterst du durch das Bauteil.', 'The layer slider lets you page through the part.', 3500);
  const letzte = Number(await v.page.locator('#preview-layer').first().getAttribute('max'));
  for (const anteil of [0.2, 0.5, 0.8]) await v.setzeRegler('#preview-layer', Math.round(letzte * anteil), 1100);
  await v.untertitel('„Nur diese Schicht“ blendet die darunterliegenden Schichten aus.', '"Nur diese Schicht" hides the layers below.', 4500);
  await v.klick('input[data-preview=single]', {pause: 1200});
  await v.klick('input[data-preview=single]', {pause: 600});
  await v.untertitel('Die Farbe zeigt auf Wunsch Geschwindigkeit, Schichthöhe, Bahnbreite, Volumenfluss, Lüfter oder Temperatur.', 'The colour can show speed, layer height, line width, volume flow, fan or temperature on request.', 7000);
  await v.waehle('select[data-preview=metric]', 'speed');
  await v.untertitel('Mit „Leerfahrten“ erscheinen auch die Wege ohne Material.', '"Leerfahrten" also shows the travel moves without material.', 4500);
  await v.klick('input[data-preview=travel]', {pause: 1200});
  await v.klick('input[data-preview=travel]', {pause: 500});
  await v.waehle('select[data-preview=metric]', 'type');
  await v.setzeRegler('#preview-layer', Math.round(letzte * 0.5), 600);
  await v.untertitel('Der Abspielknopf zeichnet den Druck Bahn für Bahn nach, wahlweise 1-, 4-, 16- oder 64-fach.', 'The play button redraws the print path by path, at 1x, 4x, 16x or 64x speed.', 6500);
  await v.waehle('select[data-preview=rate]', '16');
  await v.klick('#preview-play', {pause: 5000});
  await v.klick('#preview-play', {pause: 500});
  await v.vorschaubild(meta.titel);

  v.kapitel('G-Code speichern', 'Save the G-code');
  await v.untertitel('Wenn alles stimmt, speicherst du den G-Code mit „G-Code speichern“.', 'When everything looks right, save the G-code with "G-Code speichern".', 5000);
  fs.mkdirSync(path.dirname(ziel), {recursive: true});
  fs.rmSync(ziel, {force: true});
  await v.befehlAntwort('choose_output', ziel);
  await v.klick('[data-action=export-gcode]', {pause: 800});
  if (await v.page.locator('[data-action=dlg-ok]').first().isVisible().catch(() => false)) await v.klick('[data-action=dlg-ok]');
  await v.warteBis(() => /G-Code gespeichert/.test(document.querySelector('#job-status')?.textContent || ''), null, 60000);
  if (!fs.existsSync(ziel) || fs.statSync(ziel).size < 1000) throw new Error('Der G-Code wurde nicht gespeichert.');
  await v.untertitel('Dabei wählst du Ordner und Dateinamen. Die Meldung in der Statusleiste bestätigt das Speichern.', 'You choose folder and file name. The status bar confirms that the file was saved.', 6000);
  await v.zeige('#job-status', 1500);
  await v.untertitel('Die Datei lässt sich nun mit dem Drucker verwenden. Alternativ sendet „Zum Drucker senden“ sie direkt ins Netzwerk.', 'The file can now be used with the printer. Alternatively "Zum Drucker senden" sends it directly over the network.', 7000);
  fs.rmSync(path.dirname(ziel), {recursive: true, force: true});
  await v.untertitelAus();
}
