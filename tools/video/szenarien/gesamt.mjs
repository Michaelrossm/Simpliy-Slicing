// Gesamtvideo: kurzes Intro mit dem Vergleich der Druckerverwaltung (PrusaSlicer 2.9.6 gegen Simpliy), dann Einrichtung und Grundfunktionen.
// Die Zahlen und Bilder des Intros stammen aus tools/video/vergleich (Profile und Bilder liegen in videos/vergleich-profile).
// Texte nach dem Quellcode: ui/printer-wizard.js, core/part-transform.js, ui/context-menu.js (app.js modelMenu), ui/support-panel.js,
// core/profiles.js (ensureNozzleAuto: die Düsenwahl steuert nur den Durchmesser), core/flow-calibration.js (paJob).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {engineInstallieren, druckerEinrichten, MODELL} from './_gemeinsam.mjs';

export const frisch = true;
export const willkommen = true;

export const meta = {
  titel: {de: 'Simpliy Slicing: Einrichtung und Grundfunktionen', en: 'Simpliy Slicing: setup and basic features'},
  beschreibung: {
    de: 'Intro mit Vergleich der Druckerverwaltung (10 Drucker, 3 Düsen), danach Einrichtung, Bauteile bearbeiten, Stützen, Slicen, G-Code-Vorschau und Kalibrierung.',
    en: 'Intro comparing printer management (10 printers, 3 nozzles), then setup, editing parts, supports, slicing, G-code preview and calibration.',
  },
  tags: ['Einführung', 'Tutorial', 'PrusaSlicer', 'slicing', 'beginner guide'],
};

const ablage = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'videos', 'vergleich-profile');
const zahlen = JSON.parse(fs.readFileSync(path.join(ablage, 'prusa29-zahlen.json'), 'utf8'));
const png = name => `data:image/png;base64,${fs.readFileSync(path.join(ablage, 'bilder', name)).toString('base64')}`;
const ziel = path.join(os.tmpdir(), 'sv-export', 'Bauteil.gcode');
// Arbeitskopie des Bauteils: Sie wird im Video überschrieben, das Original bleibt unberührt.
const kopie = path.join(os.tmpdir(), 'sv-teil', path.basename(MODELL));

/**
 * Vollbildtafel mit Überschrift, Bildern nebeneinander und Stichpunkten; Untertitel liegen darüber. Ein Bild mit `rollen` (Sekunden) wird in
 * einem Fenster fester Höhe durchgescrollt. Der kleine laufende Balken hält das Bild in Bewegung, sonst liefert die Aufnahme keine neuen Bilder.
 */
async function tafel(v, {titel, bilder = [], punkte = []}) {
  await v.page.evaluate(async ([titel, bilder, punkte]) => {
    document.getElementById('video-board')?.remove();
    const el = document.createElement('div');
    el.id = 'video-board';
    el.style.cssText = 'position:fixed;inset:0;z-index:2147483600;background:linear-gradient(135deg,#141c27,#243447);color:#fff;font-family:system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;gap:16px;padding:30px 40px 120px';
    const add = (eltern, tag, text, css) => { const n = document.createElement(tag); n.textContent = text; n.style.cssText = css; eltern.append(n); return n; };
    add(el, 'style', '@keyframes video-lauf{from{transform:translateX(0)}to{transform:translateX(220px)}} @keyframes video-rollen{0%,12%{transform:translateY(0)}88%,100%{transform:translateY(var(--weg))}}', '');
    add(el, 'div', titel, 'font:700 32px/1.2 system-ui;text-align:center');
    const reihe = bilder.length ? add(el, 'div', '', 'display:flex;gap:60px;align-items:flex-start;justify-content:center') : null;
    const bereit = [];
    for (const b of bilder) {
      const spalte = add(reihe, 'div', '', 'display:flex;flex-direction:column;align-items:center;gap:10px');
      if (b.kopf) add(spalte, 'div', b.kopf, 'font:600 22px system-ui;color:#ffd23c');
      const fenster = add(spalte, 'div', '', `height:${b.fenster || b.hoehe}px;overflow:hidden;border:1px solid #4a5d75;border-radius:8px`);
      const img = add(fenster, 'img', '', `display:block;height:${b.hoehe}px`);
      img.src = b.bild;
      bereit.push(img.decode().catch(() => {}));
      if (b.rollen) { img.style.setProperty('--weg', `-${b.hoehe - b.fenster}px`); img.style.animation = `video-rollen ${b.rollen}s ease-in-out forwards`; }
    }
    for (const p of punkte) add(el, 'div', p, 'font:500 23px/1.35 system-ui;width:1150px');
    add(el, 'div', '', 'position:absolute;left:12px;bottom:8px;width:40px;height:3px;background:#3d5573;animation:video-lauf 2s linear infinite alternate');
    document.body.append(el);
    await Promise.all(bereit);
  }, [titel, bilder, punkte]);
}
const tafelWeg = v => v.page.evaluate(() => document.getElementById('video-board')?.remove());

async function rechts(v, selector) {
  await v.zeigerZu(selector);
  await v.page.locator(selector).first().click({button: 'right'});
  await v.warte(700);
}
const menue = text => `.context-menu [role=menuitem]:has-text("${text}")`;
const feld = (name, achse) => `[data-transform=${name}][data-axis="${achse}"]`;
const werkzeug = name => `[data-action=select-tool][data-tool=${name}]`;
const modell = n => `:nth-match([data-action=pick-model], ${n})`;

async function intro(v) {
  const prusa = png('prusa29-liste-voll.png'), simpliy = png('simpliy-liste.png');
  v.kapitel('Intro: 10 Drucker, 3 Düsen', 'Intro: 10 printers, 3 nozzles');
  await tafel(v, {titel: 'Derselbe Fuhrpark in zwei Programmen: 10 Prusa-Drucker, Düsen 0,25 / 0,4 / 0,6'});
  await v.untertitel('Zehn Drucker mit je drei Düsen: Wie sieht die Ordnung in PrusaSlicer 2.9 und in Simpliy aus?', 'Ten printers with three nozzles each: how is this organised in PrusaSlicer 2.9 and in Simpliy?', 5000);
  await tafel(v, {titel: `PrusaSlicer 2.9.6: ${zahlen.druckerprofile} Druckerprofile`, bilder: [{bild: prusa, hoehe: 940, fenster: 500, rollen: 10}]});
  await v.untertitel(`PrusaSlicer führt jede Düse als eigenen Drucker: Man scrollt durch ${zahlen.druckerprofile} Einträge.`, `PrusaSlicer lists every nozzle as a separate printer: you scroll through ${zahlen.druckerprofile} entries.`, 11000);
  await tafel(v, {titel: 'Simpliy: 10 Drucker auf einen Blick', bilder: [{bild: simpliy, hoehe: 900, fenster: 555}]});
  await v.untertitel('In Simpliy bleiben es zehn Drucker, weil nicht jede Düse ein eigenes Druckerprofil braucht.', 'In Simpliy there are just ten printers, because a nozzle does not need its own printer profile.', 7000);
  await tafel(v, {titel: 'Direkt nebeneinander', bilder: [{kopf: `PrusaSlicer: ${zahlen.druckerprofile} Einträge`, bild: prusa, hoehe: 530, fenster: 485}, {kopf: `Simpliy: ${zahlen.drucker} Einträge`, bild: simpliy, hoehe: 780, fenster: 485}]});
  await v.untertitel('Links dreißig Einträge, rechts zehn.', 'Thirty entries on the left, ten on the right.', 7000);
  await tafel(v, {titel: 'Was gewinnt man, was nicht?', punkte: [
    `✔ Simpliy: ${zahlen.drucker} statt ${zahlen.druckerprofile} Druckereinträge, die Düse ist ein Auswahlfeld im Prozess`,
    '✔ Simpliy: je Drucker und Düse eine feste Liste mit abgestimmten Herstellerwerten – Breiten, Geschwindigkeiten, Beschleunigung, Stützen, Einzug',
    '✔ Simpliy: Offsets rechnen darauf, zum Beispiel für Schichthöhe, Material oder Farbe',
    `● PrusaSlicer: bietet je Düse mehrere fertige Druckprofile zur Auswahl (hier ${zahlen.druckprofile} verschiedene, z. B. Qualität oder Tempo)`,
    'Gerechnet wird in beiden Fällen mit Prusa-Technik: Simpliy nutzt PrusaSlicer 3.0 unverändert im Hintergrund.',
  ]});
  await v.untertitel('Der größte Vorteil: eine kurze, übersichtliche Druckerliste.', 'The biggest advantage: a short, clear printer list.', 6000);
  await v.untertitel('Abgestimmte Geschwindigkeiten je Düse sind dabei; eigene Offsets rechnen darauf.', 'Tuned speeds per nozzle are included; your own offsets are applied on top.', 6000);
  await tafelWeg(v);
}

/** Der Windows-Benutzername gehört nicht ins Video: in angezeigten Pfaden ersetzen, das Pfadfeld unscharf stellen. */
async function ohneBenutzername(v) {
  await v.page.evaluate(name => {
    const muster = new RegExp(String.raw`(Users[\\/])` + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    const putze = wurzel => {
      const lauf = document.createTreeWalker(wurzel, NodeFilter.SHOW_TEXT);
      for (let n = lauf.currentNode; n; n = lauf.nextNode()) { if (n.nodeType !== 3) continue; const neu = n.data.replace(muster, '$1Demo'); if (neu !== n.data) n.data = neu; }
    };
    new MutationObserver(() => putze(document.body)).observe(document.body, {subtree: true, childList: true, characterData: true});
    document.head.append(Object.assign(document.createElement('style'), {textContent: '[data-field=engine-path]{filter:blur(5px)}'}));
    putze(document.body);
  }, os.userInfo().username);
}

export default async function (v) {
  await ohneBenutzername(v);
  await intro(v);
  await engineInstallieren(v);
  await druckerEinrichten(v, {suche: 'MK3S', karte: '[data-id=prusa30-prusa-mk3s-mk3s]', name: 'Mein MK3S'});
  await v.untertitel('Die Ansicht zeigt die Druckplatte des Herstellers in der richtigen Größe: 250 × 210 mm.', 'The view shows the manufacturer\'s build plate at the correct size: 250 × 210 mm.', 5000);

  v.kapitel('Bauteil importieren und bewegen', 'Import and move a part');
  fs.mkdirSync(path.dirname(kopie), {recursive: true});
  fs.copyFileSync(MODELL, kopie);
  await v.befehlAntwort('choose_models', [{path: kopie, name: path.basename(MODELL)}]);
  await v.untertitel('„Importieren“ lädt STL, 3MF, OBJ, STEP oder AMF.', '"Importieren" loads STL, 3MF, OBJ, STEP or AMF.', 3500);
  await v.klick('[data-action=model-upload]', {pause: 800});
  await v.warteAuf('input[data-model-enabled]', 60000);
  await v.warte(1500);
  await v.untertitel('Mit der Maus drehst und zoomst du die Ansicht.', 'Rotate and zoom the view with the mouse.', 3000);
  await v.kameraDrehen(140, -40);
  await v.kameraAnsicht('fit');
  await v.untertitel('„Drehen“: Das Bauteil bleibt an seinem Platz und auf dem Bett.', '"Drehen" (rotate): the part stays in place and on the bed.', 4000);
  await v.klick(werkzeug('rotate'), {pause: 800});
  await v.klick('[data-action=turn-model][data-axis="2"][data-degrees="90"]', {pause: 1500});
  await v.untertitel('„Größe“ skaliert in Prozent oder Millimetern.', '"Größe" (size) scales in percent or millimetres.', 3500);
  await v.klick(werkzeug('scale'), {pause: 700});
  await v.eingabe(feld('scale', 0), '60');
  await v.warte(1200);

  v.kapitel('Mehrere Teile: kopieren, gruppieren, löschen', 'Several parts: copy, group, delete');
  await v.untertitel('Rechtsklick öffnet ein Menü mit den passenden Funktionen.', 'A right click opens a menu with the relevant functions.', 3500);
  await rechts(v, modell(1));
  await v.warte(1500);
  await v.klick(menue('Duplizieren'), {pause: 1200});
  await v.untertitel('Mit Strg+Klick markierst du mehrere Teile. Änderungen gelten dann für alle.', 'Ctrl+click selects several parts. Changes then apply to all of them.', 4500);
  await v.page.keyboard.down('Control');
  await v.klick(modell(1), {pause: 800});
  await v.page.keyboard.up('Control');
  await v.eingabe(feld('scale', 0), '50');
  await v.warte(1200);
  await v.untertitel('Gruppieren: Die Teile verhalten sich danach wie eines.', 'Group: the parts then behave like one.', 3500);
  await rechts(v, modell(1));
  await v.klick(menue('Gruppieren'), {pause: 1500});
  await v.untertitel('Entf entfernt die markierten Teile, Strg+Z holt sie zurück.', 'Delete removes the selected parts, Ctrl+Z brings them back.', 4000);
  await v.taste('Delete', 1500);
  await v.taste('Control+z', 1500);
  await rechts(v, modell(1));
  await v.klick(menue('Gruppierung auflösen'), {pause: 1000});
  await v.klick(modell(1), {pause: 500});
  await rechts(v, modell(2));
  await v.klick(menue('Entfernen'), {pause: 1200});
  await v.untertitel('Wird die STL-Datei überschrieben, fragt Simpliy, ob sie neu geladen werden soll.', 'If the STL file is overwritten, Simpliy asks whether to reload it.', 3000);
  fs.writeFileSync(kopie, fs.readFileSync(MODELL));
  await v.warteAuf('.app-dialog [data-action=dlg-ok]', 30000);
  await v.warte(3000);
  await v.klick('.app-dialog [data-action=dlg-ok]', {pause: 2000});
  await v.klick('[data-action=arrange-models]', {pause: 1200});
  await v.klick(werkzeug('scale'), {pause: 500});
  await v.kameraAnsicht('fit');

  v.kapitel('Stützen', 'Supports');
  await v.untertitel('„Stützen“ erkennt Überhänge und erzeugt Stützen automatisch.', '"Stützen" detects overhangs and generates supports automatically.', 3500);
  await v.klick(werkzeug('supports'), {pause: 1500});
  await v.warteAuf('[data-action=support-generate]:not([disabled])', 60000);
  await v.klick('[data-action=support-style][data-style=auto]', {pause: 500});
  await v.klick('[data-action=support-generate]', {pause: 1500});
  await v.warteBis(() => Number(/Stützen\s*(\d+) \(\d+ manuell\)/.exec(document.body.innerText)?.[1] ?? 0) > 0, null, 90000);
  await v.untertitel('Die Übersicht zeigt die Anzahl; einzelne Stützen lassen sich von Hand ergänzen oder entfernen.', 'The summary shows the count; single supports can be added or removed by hand.', 5000);
  await v.kameraDrehen(180, -30);
  await v.vorschaubild(meta.titel);
  await v.klick(werkzeug('supports'), {pause: 800});
  await v.kameraAnsicht('fit');

  v.kapitel('Prozess und Düse', 'Process and nozzle');
  await v.klick('[data-action=open-process]', {pause: 1200});
  await v.warteAuf('.process-dialog');
  const duese = 'select[data-kind=nozzle]';
  await v.untertitel('Im Prozess wählst du Qualität, Material und die Düse.', 'In the process you choose quality, material and the nozzle.', 4000);
  await v.zeige(duese, 1500);
  await v.page.locator(duese).first().selectOption({label: '0,6 mm'});
  await v.warte(1200);
  await v.untertitel('0,6 mm gewählt – der Drucker bleibt derselbe.', '0.6 mm selected – the printer stays the same.', 3500);
  await v.klick('[data-action=tab][data-tab="Düse"]', {pause: 800});
  await v.untertitel('Der Reiter „Düse“ zeigt feste Werte für diese Düse: Breiten, Geschwindigkeiten, Beschleunigung, Stützen und Einzug.', 'The "Düse" (nozzle) tab shows fixed values for this nozzle: widths, speeds, acceleration, supports and retraction.', 6000);
  await v.zeige('[data-nozzle-key=external_perimeter_extrusion_width]', 2000);
  await v.zeige('[data-nozzle-key=max_layer_height]', 1500);
  await v.zeige('[data-nozzle-key=external_perimeter_speed]', 2000);
  await v.untertitel('Jeder Wert lässt sich überschreiben; „Herstellerwerte wiederherstellen“ setzt zurück.', 'Every value can be overridden; "Herstellerwerte wiederherstellen" restores the defaults.', 4500);
  await v.page.locator(duese).first().selectOption({label: '0,4 mm'});
  await v.warte(800);
  await v.untertitel('Zurück auf 0,4 mm und mit „OK“ übernehmen.', 'Back to 0.4 mm and confirm with "OK".', 3500);
  await v.klick('[data-action=accept-process]', {pause: 1200});

  v.kapitel('Slicen und G-Code-Vorschau', 'Slicing and G-code preview');
  await v.untertitel('„Jetzt slicen“ lässt die Prusa-Engine rechnen. Die Wartezeit ist gekürzt.', '"Jetzt slicen" lets the Prusa engine calculate. The waiting time is shortened.', 4000);
  await v.klick('button.slice', {pause: 800});
  if (await v.page.locator('[data-action=slice-select-ok]').first().isVisible().catch(() => false)) await v.klick('[data-action=slice-select-ok]');
  await v.uebersprungen(() => v.warteBis(() => /Vorschau bereit|Platte vorbereitet|fehlgeschlagen|Nicht gestartet/.test(document.querySelector('#job-status')?.textContent || ''), null, 600000));
  const status = await v.lies('#job-status');
  if (!/Vorschau bereit/.test(status)) throw new Error(`Slicen nicht erfolgreich: ${status}`);
  if (!(await v.page.locator('.preview-controls').first().isVisible().catch(() => false))) await v.klick('[data-action=preview-view]', {pause: 1500});
  await v.warteAuf('.preview-controls', 30000);
  await v.untertitel('Die Vorschau zeigt jede Schicht und Bahn, links Bauzeit und Materialverbrauch.', 'The preview shows every layer and path, with print time and material on the left.', 5000);
  const letzte = Number(await v.page.locator('#preview-layer').first().getAttribute('max'));
  for (const anteil of [0.2, 0.5, 0.8]) await v.setzeRegler('#preview-layer', Math.round(letzte * anteil), 1100);
  await v.untertitel('Abspielen zeichnet den Druck nach.', 'Play redraws the print.', 3000);
  await v.waehle('select[data-preview=rate]', '16');
  await v.klick('#preview-play', {pause: 4000});
  await v.klick('#preview-play', {pause: 500});
  await v.untertitel('„G-Code speichern“ legt die Datei ab.', '"G-Code speichern" saves the file.', 3000);
  fs.mkdirSync(path.dirname(ziel), {recursive: true});
  fs.rmSync(ziel, {force: true});
  await v.befehlAntwort('choose_output', ziel);
  await v.klick('[data-action=export-gcode]', {pause: 800});
  if (await v.page.locator('[data-action=dlg-ok]').first().isVisible().catch(() => false)) await v.klick('[data-action=dlg-ok]');
  await v.warteBis(() => /G-Code gespeichert/.test(document.querySelector('#job-status')?.textContent || ''), null, 60000);
  if (!fs.existsSync(ziel) || fs.statSync(ziel).size < 1000) throw new Error('Der G-Code wurde nicht gespeichert.');
  await v.warte(1500);

  v.kapitel('Kalibrierung: Pressure Advance', 'Calibration: pressure advance');
  await v.klick('[data-action=model-view]', {pause: 1000});
  await v.klick('[data-action=open-calibration]', {pause: 1000});
  await v.untertitel('Für RepRapFirmware: Flow-Tests und neu ein Pressure-Advance-Test.', 'For RepRapFirmware: flow tests and the new pressure advance test.', 4500);
  await v.klick('[data-action=cal-tab][data-tab=pa]', {pause: 1000});
  await v.untertitel('Linien mit steigendem Wert (M572). Die beste Linie eintragen, Simpliy nennt den Wert.', 'Lines with rising values (M572). Enter the best line and Simpliy shows the value.', 5500);
  await v.eingabe('#cal-paResult-line', '9');
  await v.zeige('#cal-paResult-line', 2500);
  await v.untertitel('Der G-Code wird gespeichert oder an den Drucker übertragen. Gestartet wird am Drucker.', 'The G-code is saved or sent to the printer. The print is started at the printer.', 5000);
  fs.rmSync(path.dirname(ziel), {recursive: true, force: true});
  fs.rmSync(path.dirname(kopie), {recursive: true, force: true});
  await v.untertitelAus();
}
