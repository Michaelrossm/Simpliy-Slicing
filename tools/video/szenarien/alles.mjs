// Vollständiges Video: Intro, Einrichtung und alle Funktionen, mit ausführlicher Erklärung des Düsenumstellens.
// Texte nach dem Quellcode (wie gesamt.mjs), dazu core/nozzle-sets.js, core/auto-limits.js, src-tauri/src/endcheck.rs, supports/generate.rs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {engineInstallieren, druckerEinrichten, MODELL} from './_gemeinsam.mjs';

export const frisch = true;
export const willkommen = true;

export const meta = {
  titel: {de: 'Simpliy Slicing: alle Funktionen im Überblick', en: 'Simpliy Slicing: every feature explained'},
  beschreibung: {
    de: 'Einrichtung, Bauteile bearbeiten, Modifikatoren, Schneiden, Bemalen, Stützen, Düsen umstellen, Slicen, Vorschau, Export, Kalibrierung und mehr.',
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

/** Werkzeug rechts öffnen (zweiter Klick auf dasselbe Werkzeug würde es schließen). */
async function oeffne(v, name) {
  const offen = await v.page.locator(`${werkzeug(name)}.active`).count();
  if (!offen) await v.klick(werkzeug(name), {pause: 900});
}
const reiter = name => `[data-action=tab][data-tab="${name}"]`;
/** Dialog schließen (Kreuz oder „Schließen“). */
async function zu(v) {
  await v.klick('[data-action=close-modal]', {pause: 800});
}
/** Mitte der 3D-Ansicht. */
async function mitteAnsicht(v) {
  const box = await v.page.locator('.gl-host canvas').first().boundingBox();
  return {x: box.x + box.width / 2, y: box.y + box.height / 2};
}

/** Tafel: So läuft das Umstellen der Düse. */
async function duesenTafel(v) {
  await tafel(v, {titel: 'So stellt Simpliy eine Düse um', punkte: [
    '1.  Du wählst im Prozess nur die Düse. Der Drucker bleibt derselbe.',
    '2.  Bei der Originaldüse gilt dein Profil unverändert (eigene Düse des Druckers, bei mehreren Düsen 0,4 mm).',
    '3.  Für jede andere Düse entsteht automatisch ein Düsen-Offset je Wert: Herstellerwerte bei Prusa, sonst der Durchschnitt der Herstellerprofile.',
    '4.  Eigenes Tempo wird im Verhältnis umgerechnet; Maße wie Linienbreite und Schichtgrenzen folgen der Düse.',
    '5.  Darauf rechnen deine eigenen Offsets, danach Auto-Konfigurationen und Farbe.',
    '6.  Grenzen: nichts wird negativ, die Düsentemperatur nicht unter 185 °C (einstellbar). Eine Endkontrolle prüft Werte und G-Code.',
  ]});
  await v.untertitel('Wichtig ist nicht nur die kurze Druckerliste, sondern was beim Umstellen passiert.', 'It is not only about the short printer list, but what happens when you switch.', 6000);
  await v.untertitel('Sechs Schritte: wählen, Original, Düsen-Offset, Umrechnung, eigene Offsets, Grenzen.', 'Six steps: select, original, nozzle offset, scaling, your offsets, limits.', 9000);
  await tafelWeg(v);
}

export default async function (v) {
  await ohneBenutzername(v);
  await intro(v);
  await engineInstallieren(v);
  await druckerEinrichten(v, {suche: 'MK3S', karte: '[data-id=prusa30-prusa-mk3s-mk3s]', name: 'Mein MK3S'});
  await v.untertitel('Die Druckplatte des Herstellers erscheint in der richtigen Größe.', 'The manufacturer\'s build plate appears at the correct size.', 3500);

  v.kapitel('Oberfläche und Import', 'Interface and import');
  fs.mkdirSync(path.dirname(kopie), {recursive: true});
  fs.copyFileSync(MODELL, kopie);
  await v.befehlAntwort('choose_models', [{path: kopie, name: path.basename(MODELL)}]);
  await v.untertitel('Links Modelle und Prozesse, in der Mitte die Platte, rechts und unten die Werkzeuge.', 'Models and processes on the left, the plate in the middle, tools on the right and bottom.', 5000);
  await v.untertitel('„Importieren“ lädt STL, 3MF, OBJ, STEP oder AMF.', '"Importieren" loads STL, 3MF, OBJ, STEP or AMF.', 3000);
  await v.klick('[data-action=model-upload]', {pause: 800});
  await v.warteAuf('input[data-model-enabled]', 60000);
  await v.warte(1200);
  await v.kameraDrehen(140, -40);
  for (const ansicht of ['top', 'front', 'iso']) await v.kameraAnsicht(ansicht, 700);
  await v.kameraAnsicht('fit');

  v.kapitel('Bewegen, Drehen, Skalieren', 'Move, rotate, scale');
  await v.untertitel('„Verschieben“: Position eingeben oder die Pfeile ziehen.', '"Verschieben" (move): type a position or drag the arrows.', 3500);
  await oeffne(v, 'move');
  await v.eingabe(feld('position', 0), '90');
  await v.untertitel('„Drehen“: Das Teil bleibt an seinem Platz und auf dem Bett.', '"Drehen" (rotate): the part stays in place and on the bed.', 3500);
  await oeffne(v, 'rotate');
  await v.klick('[data-action=turn-model][data-axis="2"][data-degrees="90"]', {pause: 1200});
  await v.untertitel('„Größe“: in Prozent oder Millimetern, auch gespiegelt.', '"Größe" (size): percent or millimetres, mirroring too.', 3500);
  await oeffne(v, 'scale');
  await v.eingabe(feld('scale', 0), '60');
  await v.klick('[data-action=mirror-model][data-axis="0"]', {pause: 900});
  await v.klick('[data-action=mirror-model][data-axis="0"]', {pause: 600});
  await v.untertitel('„Beste Lage“ und „Ablegen“ richten das Teil auf eine geeignete Fläche.', '"Beste Lage" and "Ablegen" put the part onto a suitable face.', 4000);
  await oeffne(v, 'flat');
  await v.warte(1500);
  await v.klick('[data-action=undo]', {pause: 500}).catch(() => {});

  v.kapitel('Mehrere Teile', 'Several parts');
  await oeffne(v, 'scale');
  await v.untertitel('Rechtsklick zeigt ein eigenes Menü mit den passenden Funktionen.', 'A right click shows a menu with the relevant functions.', 3000);
  await rechts(v, modell(1));
  await v.warte(1500);
  await v.klick(menue('Duplizieren'), {pause: 1200});
  await v.klick('[data-action=arrange-models]', {pause: 1000});
  await v.untertitel('Strg+Klick markiert mehrere Teile; Änderungen gelten für alle.', 'Ctrl+click selects several parts; changes apply to all of them.', 3500);
  await v.page.keyboard.down('Control');
  await v.klick(modell(1), {pause: 700});
  await v.page.keyboard.up('Control');
  await v.eingabe(feld('scale', 0), '50');
  await v.untertitel('Gruppierte Teile verhalten sich wie eines.', 'Grouped parts behave like one.', 3000);
  await rechts(v, modell(1));
  await v.klick(menue('Gruppieren'), {pause: 1200});
  await v.untertitel('Entf entfernt die Auswahl, Strg+Z holt sie zurück.', 'Delete removes the selection, Ctrl+Z brings it back.', 3000);
  await v.taste('Delete', 1200);
  await v.taste('Control+z', 1200);
  await rechts(v, modell(1));
  await v.klick(menue('Gruppierung auflösen'), {pause: 900});
  await v.klick(modell(2), {pause: 500}); // Einzelauswahl
  await v.untertitel('„Netzeigenschaften“ zeigt Größe und Dreiecke.', '"Netzeigenschaften" shows size and triangle count.', 2500);
  await rechts(v, modell(2));
  await v.klick(menue('Netzeigenschaften'), {pause: 2500});
  await v.klick('.app-dialog [data-action=dlg-ok]', {pause: 800});
  await v.untertitel('Wird die STL-Datei überschrieben, fragt Simpliy nach und lädt sie neu.', 'If the STL file is overwritten, Simpliy asks and reloads it.', 3000);
  fs.writeFileSync(kopie, fs.readFileSync(MODELL));
  await v.warteAuf('.app-dialog [data-action=dlg-ok]', 30000);
  await v.warte(2500);
  await v.klick('.app-dialog [data-action=dlg-ok]', {pause: 1500});

  v.kapitel('Modelltyp, Modifikatoren, Schichten', 'Model type, modifiers, layers');
  await v.untertitel('Ein zweites Teil kann zum Modifikator werden: „Modelltyp ändern“.', 'A second part can become a modifier: "Modelltyp ändern".', 3500);
  await v.klick(modell(2), {pause: 600});
  await oeffne(v, 'move');
  await v.eingabe(feld('position', 0), '125');
  await v.eingabe(feld('position', 1), '105');
  await v.klick(modell(1), {pause: 500});
  await v.eingabe(feld('position', 0), '125');
  await v.eingabe(feld('position', 1), '105');
  await rechts(v, modell(2));
  await v.klick(menue('Modelltyp ändern'), {pause: 700});
  await v.klick(menue('Parameter-Modifikator'), {pause: 1800});
  await v.warteAuf('[data-action=restore-volume]', 15000);
  await v.untertitel('Im Modifikator gelten eigene Werte, zum Beispiel mehr Wände. Er lässt sich zurückverwandeln.', 'Inside the modifier own values apply, e.g. more walls. It can be turned back.', 5000);
  await v.zeige('[data-action=restore-volume]', 1500);
  await v.untertitel('Zusatzkörper gibt es auch direkt: Negativvolumen, Stützen erzwingen oder blockieren.', 'You can also add volumes: negative, support enforcer or blocker.', 3500);
  await v.zeige('[data-action=add-volume][data-kind=NegativeVolume]', 1500);
  await v.klick('[data-action=remove-volume]', {pause: 900});
  await v.untertitel('„Schicht“: eigene Schichthöhe für Höhenbereiche.', '"Schicht": own layer height for height ranges.', 3000);
  await oeffne(v, 'layers');
  await v.klick('[data-action=add-range]', {pause: 1800});
  await v.klick('[data-action=remove-range]', {pause: 700});

  v.kapitel('Schneiden, Bemalen, Text, Messen, Netz', 'Cut, paint, text, measure, mesh');
  await v.untertitel('„Schneiden“ teilt das Teil, auf Wunsch in zwei Modelle.', '"Schneiden" cuts the part, optionally into two models.', 3000);
  await oeffne(v, 'cut');
  await v.klick('[data-action=cut-model][data-keep=both]', {pause: 1800});
  await v.klick('[data-action=undo]', {pause: 1200});
  await v.untertitel('„Bemalen“: Stützen, Naht, Farbe oder unscharfe Oberfläche direkt auf das Modell.', '"Bemalen" (paint): supports, seam, colour or fuzzy skin directly on the model.', 4000);
  await oeffne(v, 'paint');
  await v.kameraAnsicht('fit');
  const m = await mitteAnsicht(v);
  await v.ziehe(m, {x: m.x + 40, y: m.y + 20}, 12);
  await v.warte(800);
  await v.klick('[data-action=paint-clear]', {pause: 700}).catch(() => {});
  await v.untertitel('„Text“ setzt erhabenen oder vertieften Text auf das Teil.', '"Text" puts raised or engraved text on the part.', 3000);
  await oeffne(v, 'text');
  await v.warte(2000);
  await v.untertitel('„Messen“ misst Abstände und Winkel am Modell.', '"Messen" measures distances and angles on the model.', 3000);
  await oeffne(v, 'measure');
  await v.warte(2000);
  await v.untertitel('„Netz“ prüft und repariert die Datei und findet Bohrungen. Das Original bleibt.', '"Netz" checks and repairs the file and finds bores. The original stays.', 3500);
  await oeffne(v, 'repair');
  await v.klick('[data-action=repair-check]', {pause: 2500});

  v.kapitel('Stützen', 'Supports');
  await v.klick('[data-action=arrange-models]', {pause: 800});
  await v.klick(modell(1), {pause: 500});
  await v.untertitel('„Stützen“ erkennt Überhänge. Arten: Gemischt, Pfeiler, Mini, Baum, Fächer, Knotenblech.', '"Stützen" detects overhangs. Types: mixed, pillar, mini, tree, fan, gusset.', 4500);
  await oeffne(v, 'supports');
  await v.warteAuf('[data-action=support-generate]:not([disabled])', 60000);
  await v.untertitel('„Gemischt“ wählt je Stelle: niedrig Mini, große Fläche Pfeiler, sonst Baum. Knotenblech und Fächer sind zuschaltbar.', '"Gemischt" chooses per spot: mini, pillar, otherwise tree. Gusset and fan can be enabled.', 6500);
  await v.klick('[data-action=support-style][data-style=auto]', {pause: 600});
  await v.klick('[data-action=support-generate]', {pause: 1500});
  await v.warteBis(() => Number(/Stützen\s*(\d+) \(\d+ manuell\)/.exec(document.body.innerText)?.[1] ?? 0) > 0, null, 90000);
  await v.warte(2500);
  await v.kameraDrehen(180, -30);
  await v.vorschaubild(meta.titel);
  await v.untertitel('Die Übersicht zählt die Arten; einzelne Stützen lassen sich von Hand setzen oder wegwischen.', 'The summary counts the types; supports can be added or wiped by hand.', 4500);
  await v.klick('[data-action=support-tab][data-group=place][data-tab=rules]', {pause: 800});
  await v.untertitel('Unter „Regeln“ stellst du ein, ab wann welche Art gewählt wird.', 'Under "Regeln" you set when each type is chosen.', 3500);
  await v.zeige('[data-support-setting=gussetReach]', 1500);
  await v.klick(werkzeug('supports'), {pause: 700});
  await v.kameraAnsicht('fit');

  v.kapitel('Platten', 'Build plates');
  await v.untertitel('Weitere Druckplatten anlegen, benennen, duplizieren und gemeinsam slicen.', 'Add build plates, name them, duplicate them and slice all at once.', 3500);
  await v.klick('[data-action=add-plate]', {pause: 1500});
  await v.klick(':nth-match([data-action=pick-plate], 1)', {pause: 900});
  await v.zeige('[data-action=slice-all]', 1200);
  await v.untertitel('„Alle Platten slicen“ rechnet jede Platte nacheinander.', '"Alle Platten slicen" processes every plate one after another.', 3000);

  v.kapitel('Prozess und Auto-Konfigurationen', 'Process and auto-configurations');
  await v.klick('[data-action=open-process]', {pause: 1200});
  await v.warteAuf('.process-dialog');
  await v.untertitel('Der Prozess bestimmt, wie gedruckt wird. Oben die Auto-Konfigurationen: Düse, Material, Schichthöhe, Ergänzungen.', 'The process defines the print. At the top the auto-configurations.', 5000);
  await v.untertitel('Die farbigen Striche zeigen, woher jeder Wert kommt.', 'The coloured bars show where each value comes from.', 3500);
  for (const [name, de, en] of [['Schicht', 'Schichten und erste Schicht.', 'Layers and first layer.'], ['Wände', 'Wände und Naht.', 'Walls and seam.'], ['Füllung', 'Füllung: Dichte und Muster.', 'Infill: density and pattern.'], ['Temperatur', 'Temperaturen, auch ab bestimmten Schichten.', 'Temperatures, also from certain layers.'], ['Kühlung', 'Lüfter und Lüfterkurven.', 'Fans and fan curves.']]) {
    await v.klick(reiter(name), {pause: 400});
    await v.untertitel(de, en, 2500);
  }
  await v.untertitel('Die Suche findet jede Einstellung.', 'The search finds every setting.', 2000);
  await v.tippe('[data-live=search]', 'Einzug');
  await v.warte(1500);
  await v.page.locator('[data-live=search]').first().fill('');

  v.kapitel('Düse umstellen: was passiert', 'Switching nozzles: what happens');
  await duesenTafel(v);
  const duese = 'select[data-kind=nozzle]';
  await v.untertitel('Oben die Düse von 0,4 auf 0,6 mm stellen.', 'Switch the nozzle at the top from 0.4 to 0.6 mm.', 3000);
  await v.zeige(duese, 1200);
  await v.page.locator(duese).first().selectOption({label: '0,6 mm'});
  await v.warte(1200);
  await v.klick(reiter('Düse'), {pause: 900});
  await v.untertitel('Der Reiter „Düse“: je Wert eine Zeile mit Offset-Feld und Rechnung.', 'The nozzle tab: one row per value with an offset field and the calculation.', 4500);
  await v.zeige('[data-nozzle-result=external_perimeter_speed]', 2500);
  await v.untertitel('Grundwert, dann in Türkis der automatische Düsen-Offset, am Ende das Ergebnis.', 'Base value, the automatic nozzle offset in turquoise, then the result.', 5000);
  await v.zeige('[data-nozzle-result=external_perimeter_extrusion_width]', 2000);
  await v.zeige('[data-nozzle-result=max_layer_height]', 1500);
  await v.untertitel('Eigener Offset: Außenwand 5 mm/s langsamer. Er rechnet auf den Düsenwert.', 'Own offset: outer wall 5 mm/s slower. It applies on top of the nozzle value.', 3500);
  await v.eingabe('[data-nozzle-key=external_perimeter_speed]', '-5');
  await v.zeige('[data-nozzle-result=external_perimeter_speed]', 2500);
  await v.untertitel('Auf 0,25 mm ansehen: andere Werte, ohne den Prozess zu ändern.', 'Look at 0.25 mm: other values without changing the process.', 3500);
  await v.page.locator('[data-field=nozzle-size]').first().selectOption('0.25');
  await v.warte(2500);
  await v.zeige('[data-nozzle-result=external_perimeter_extrusion_width]', 2000);
  await v.page.locator('[data-field=nozzle-size]').first().selectOption('0.6');
  await v.warte(800);
  await v.untertitel('„Originaldüse“: Für sie gilt dein Profil unverändert.', '"Originaldüse": your profile applies unchanged to it.', 3500);
  await v.zeige('[data-field=nozzle-original]', 2000);
  await v.untertitel('Die Mindesttemperatur begrenzt, was Auto-Konfigurationen absenken dürfen.', 'The minimum temperature limits what auto-configurations may lower.', 3500);
  await v.zeige('[data-min-auto-temp]', 1500);
  await v.klick(reiter('Geschwindigkeiten'), {pause: 900});
  await v.untertitel('Auch hier zeigt Türkis sofort, was die Düse verändert.', 'Here too, turquoise shows at a glance what the nozzle changes.', 4000);
  await v.zeige('.nozzle-note', 2000);
  await v.untertitel('Zurück auf 0,4 mm: Es ist die Originaldüse, die Werte sind wieder die des Profils.', 'Back to 0.4 mm: it is the original nozzle, the profile values apply again.', 3500);
  await v.page.locator(duese).first().selectOption({label: '0,4 mm'});
  await v.warte(2000);

  v.kapitel('Material und Farbe', 'Material and colour');
  await v.untertitel('Je Material lassen sich Farben anlegen, mit eigenen Offsets für Temperatur und Kühlung.', 'Each material can have colours with their own temperature and cooling offsets.', 4000);
  const material = 'select[data-field=proc-material]';
  const wahl = await v.page.locator(`${material} option`).evaluateAll(o => (o.find(e => /PETG/.test(e.textContent)) || o.find(e => e.value))?.value || '');
  await v.zeige(material, 1000);
  await v.page.locator(material).first().selectOption(wahl);
  await v.warte(1200);
  await v.klick('[data-action=auto-menu][data-cat=color]', {pause: 900});
  await v.klick('[data-action=color-add]', {pause: 1500});
  if (!(await v.page.locator('.color-dialog').count())) {
    await v.klick('[data-action=auto-menu][data-cat=color]', {pause: 700});
    await v.klick('[data-action=open-colors]', {pause: 1200});
  }
  await v.warteAuf('.color-dialog', 10000);
  await v.untertitel('Je Farbe eigene Offsets, zum Beispiel für die Düsentemperatur.', 'Each colour has its own offsets, e.g. for nozzle temperature.', 3500);
  await v.eingabe('[data-color-offset=temperature]', '5');
  await v.warte(2000);
  await v.klick('[data-action=close-colors]', {pause: 900});
  await v.klick(reiter('Auto-Konfig-Offset'), {pause: 900});
  await v.untertitel('„Auto-Konfig-Offset“: Regeln je Option, zum Beispiel Temperatur je Schichthöhe.', '"Auto-Konfig-Offset": rules per option, e.g. temperature per layer height.', 4500);
  await v.klick('[data-action=accept-process]', {pause: 1200});

  v.kapitel('Slicen und Vorschau', 'Slicing and preview');
  await v.untertitel('„Jetzt slicen“. Vorher prüft die Endkontrolle die berechneten Werte, danach den G-Code.', '"Jetzt slicen". The final check verifies the computed values first, then the G-code.', 5000);
  await v.klick('button.slice', {pause: 800});
  if (await v.page.locator('[data-action=slice-select-ok]').first().isVisible().catch(() => false)) await v.klick('[data-action=slice-select-ok]');
  await v.uebersprungen(() => v.warteBis(() => /Vorschau bereit|Platte vorbereitet|fehlgeschlagen|Nicht gestartet|Endkontrolle:/.test(document.querySelector('#job-status')?.textContent || ''), null, 600000));
  console.log('  Slicing-Status:', await v.lies('#job-status'));
  const status = await v.lies('#job-status');
  if (!/Vorschau bereit/.test(status)) throw new Error(`Slicen nicht erfolgreich: ${status}`);
  if (!(await v.page.locator('.preview-controls').first().isVisible().catch(() => false))) await v.klick('[data-action=preview-view]', {pause: 1500});
  await v.warteAuf('.preview-controls', 30000);
  await v.untertitel('Die Vorschau zeigt jede Schicht und Bahn, links Bauzeit und Material.', 'The preview shows every layer and path, with time and material on the left.', 4500);
  const letzte = Number(await v.page.locator('#preview-layer').first().getAttribute('max'));
  for (const anteil of [0.2, 0.5, 0.8]) await v.setzeRegler('#preview-layer', Math.round(letzte * anteil), 1000);
  await v.untertitel('Farbe nach Geschwindigkeit, Fluss, Temperatur und mehr; Leerfahrten einblendbar.', 'Colour by speed, flow, temperature and more; travel moves can be shown.', 4000);
  await v.waehle('select[data-preview=metric]', 'speed');
  await v.klick('input[data-preview=travel]', {pause: 1200});
  await v.klick('input[data-preview=travel]', {pause: 500});
  await v.waehle('select[data-preview=metric]', 'type');
  await v.waehle('select[data-preview=rate]', '16');
  await v.klick('#preview-play', {pause: 3500});
  await v.klick('#preview-play', {pause: 500});
  await v.untertitel('„G-Code speichern“ legt die Datei ab; senden geht auch direkt zum Drucker.', '"G-Code speichern" saves the file; it can also be sent to the printer.', 3500);
  fs.mkdirSync(path.dirname(ziel), {recursive: true});
  fs.rmSync(ziel, {force: true});
  await v.befehlAntwort('choose_output', ziel);
  await v.klick('[data-action=export-gcode]', {pause: 800});
  if (await v.page.locator('[data-action=dlg-ok]').first().isVisible().catch(() => false)) await v.klick('[data-action=dlg-ok]');
  await v.warteBis(() => /G-Code gespeichert/.test(document.querySelector('#job-status')?.textContent || ''), null, 60000);
  await v.warte(1200);
  await v.klick('[data-action=model-view]', {pause: 1000});

  v.kapitel('Export, Projekt, Drucker', 'Export, project, printers');
  await v.klick('[data-action=open-export]', {pause: 800});
  await v.untertitel('„Exportieren“ speichert als 3MF, STL oder OBJ.', '"Exportieren" saves as 3MF, STL or OBJ.', 4000);
  await zu(v);
  await v.untertitel('Projekte speichern alles: Platten, Modelle, Stützen, Prozesse.', 'Projects keep everything: plates, models, supports, processes.', 3000);
  await v.zeige('[data-action=project-save-as]', 1500);
  await v.untertitel('„Drucker verwalten“: Drucker, Materialien, Skripte und Netzwerk.', '"Drucker verwalten": printers, materials, scripts and network.', 3000);
  await v.klick('[data-action=open-process]', {pause: 900});
  await v.klick('[data-action=open-printers]', {pause: 2500});
  await zu(v);
  if (await v.page.locator('.process-dialog [data-action=accept-process]').count()) await v.klick('[data-action=accept-process]', {pause: 1000});

  v.kapitel('Kalibrierung', 'Calibration');
  await v.klick('[data-action=open-calibration]', {pause: 1000});
  await v.untertitel('Flow-Plättchen und Einzelwand-Box für RepRapFirmware.', 'Flow pads and single wall box for RepRapFirmware.', 3500);
  await v.klick('[data-action=cal-tab][data-tab=box]', {pause: 1500});
  await v.untertitel('Pressure-Advance-Test: beste Linie eintragen, Simpliy nennt den Wert.', 'Pressure advance test: enter the best line, Simpliy shows the value.', 4500);
  await v.klick('[data-action=cal-tab][data-tab=pa]', {pause: 900});
  await v.eingabe('#cal-paResult-line', '9');
  await v.zeige('#cal-paResult-line', 2000);
  await zu(v);

  v.kapitel('Firmware, Erweiterungen, Aussehen, Hilfe', 'Firmware, extensions, appearance, help');
  await v.klick('[data-action=flash-open]', {pause: 800});
  await v.untertitel('„Firmware“ flasht kompatible Boards mit BIN- oder HEX-Datei, nur nach Bestätigung.', '"Firmware" flashes compatible boards with BIN or HEX files, only after confirmation.', 4500);
  await zu(v);
  await v.klick('[data-action=serial-open]', {pause: 800});
  await v.untertitel('„USB-Monitor“ verbindet sich seriell mit dem Drucker.', '"USB-Monitor" connects to the printer over serial.', 3500);
  await zu(v);
  await v.klick('[data-action=plugins-open]', {pause: 800});
  await v.untertitel('„Erweiterungen“: beschreibende Plugins mit Berechtigungen, ohne fremden Code.', '"Erweiterungen": declarative plugins with permissions, no foreign code.', 4000);
  await zu(v);
  await v.untertitel('Design und Sprache sind umschaltbar.', 'Theme and language can be switched.', 2000);
  const thema = await v.page.locator('#simpliy-theme option').evaluateAll(o => o.map(e => e.value));
  const vorher = await v.page.locator('#simpliy-theme').inputValue();
  await v.waehle('#simpliy-theme', thema.find(t => t !== vorher));
  await v.warte(1500);
  await v.waehle('#simpliy-theme', vorher);
  await v.untertitel('Die Hilfe erklärt die Bedienung und enthält die Lizenzen.', 'The help explains operation and contains the licences.', 2500);
  await v.klick('[data-action=help]', {pause: 2500});
  await zu(v);
  fs.rmSync(path.dirname(ziel), {recursive: true, force: true});
  fs.rmSync(path.dirname(kopie), {recursive: true, force: true});
  await v.untertitelAus();
}
