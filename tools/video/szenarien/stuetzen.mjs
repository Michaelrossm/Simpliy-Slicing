// Stützen: Platzierung, Stützarten, Formeinstellungen und manuelles Setzen. Alle Erklärungen stammen aus dem Quellcode:
//  - Schwellen und Standardwerte: src-tauri/src/supports/types.rs (Settings, Standard: Überhangwinkel 45°, Kanten und Tiefpunkte aus)
//  - Überhangprüfung: supports/placement.rs (Flächen, deren nach unten zeigende Normale höchstens um den Winkel von „senkrecht nach unten“ abweicht)
//  - Gemischt: supports/generate.rs `styled` (unter „Mini bis Höhe“ → Mini; auf dem Bett und ab „Pfeiler ab Fläche“ → Pfeiler; sonst Baum)
//  - Baum/Fächer/Knotenblech: supports/shapes.rs (Äste wachsen zusammen; gerade Strahlen auf einen Stamm; schräg von der nächsten Wand)
//  - Einschränkungen: supports/job.rs und plan.rs (nicht mit „Objekte einzeln drucken“, mit Raft als Pfeiler)
//  - Bedienung: ui/support-panel.js (Beschriftungen, Hinweise, Übersicht)
// Das manuelle Setzen arbeitet mit Modellkoordinaten (mm): Die Oberfläche meldet bei jeder Mausposition die Modellkoordinaten
// (support_hover); daraus wird der Bildpunkt zum gewünschten Modellpunkt gewählt und das Ergebnis am Programmzustand (Übersicht) geprüft.
import {MODELL} from './_gemeinsam.mjs';
import path from 'node:path';

export const meta = {
  titel: {de: 'Stützen sinnvoll einsetzen', en: 'Using supports effectively'},
  beschreibung: {
    de: 'Stützen in Simpliy Slicing: wo sie gebraucht werden, welche Stützart wozu passt, wie du Form und Kontakt einstellst und wie du Stützen von Hand setzt.',
    en: 'Supports in Simpliy Slicing: where they are needed, which support type fits which case, how to adjust shape and contact, and how to place supports by hand.',
  },
  tags: ['Stützen', 'Supports', 'support structures', 'overhang'],
};

const tab = (gruppe, name) => `[data-action=support-tab][data-group=${gruppe}][data-tab=${name}]`;
const stil = name => `[data-action=support-style][data-style=${name}]`;
const modus = name => `[data-action=support-mode][data-mode=${name}]`;
/** Modellpunkte [x, y, z] in mm (Welt, Bett links vorne = 0): Unterseite des linken und des rechten Rohrs. Aus einer Messfahrt mit dem Demo-Drucker. */
const ZIELE = [[82, 97, 35], [172, 105, 35]];

export default async function (v) {
  await v.befehlAntwort('choose_models', [{path: MODELL, name: path.basename(MODELL)}]);
  await v.klick('[data-action=model-upload]', {pause: 800});
  await v.warteAuf('input[data-model-enabled]', 60000);
  await v.warte(1200);

  v.kapitel('Wo Stützen gebraucht werden', 'Where supports are needed');
  await v.untertitel('Dieses Bauteil hat Überhänge und waagerechte Bohrungen.', 'This part has overhangs and horizontal bores.', 3500);
  await v.kameraDrehen(160, -50);
  await v.kameraAnsicht('fit');
  await v.untertitel('Das Werkzeug „Stützen“ öffnet das Fenster „Stützstrukturen“.', 'The "Stützen" tool opens the "Stützstrukturen" panel.', 0);
  await v.klick('[data-action=select-tool][data-tool=supports]', {pause: 1500});
  await v.warteAuf('[data-action=support-generate]:not([disabled])', 60000);
  await v.untertitel('Reiter „Flächen“: Überhänge werden erkannt. Der Standard ist 45 Grad.', 'Tab "Flächen": overhangs are detected. The default is 45 degrees.', 4500);
  await v.zeige('[data-support-setting=overhangAngle]', 1500);
  await v.untertitel('Gestützt werden Flächen, die höchstens um diesen Winkel von der Waagerechten abweichen. Ein kleinerer Wert stützt weniger.', 'Surfaces that deviate from horizontal by at most this angle are supported. A smaller value supports less.', 6500);
  await v.untertitel('Solange „Werte aus dem Prozess übernehmen“ aktiv ist, kommt der Winkel aus den Prusa-Stützeinstellungen.', 'As long as "Werte aus dem Prozess übernehmen" is on, the angle comes from the Prusa support settings.', 6000);
  await v.klick(tab('place', 'edges'), {pause: 300});
  await v.untertitel('Kanten: freie Unterkanten stützen, für schmale Kanten ohne Überhangfläche. Standardmäßig aus.', 'Edges: support free lower edges, for narrow edges without an overhang surface. Off by default.', 6000);
  await v.klick(tab('place', 'minima'), {pause: 300});
  await v.untertitel('Tiefpunkte: Stellen, an denen der Druck in der Luft beginnen würde. Standardmäßig aus.', 'Low points: places where printing would start in mid-air. Off by default.', 5500);
  await v.klick(tab('place', 'rules'), {pause: 300});
  await v.untertitel('Regeln: Platzierung überall oder nur auf dem Druckbett, Mindesthöhe und Ausnahmen.', 'Rules: placement everywhere or on the print bed only, minimum height and exceptions.', 5000);
  await v.untertitel('Kleine waagerechte Bohrungen und schmale Fasen lassen sich von der Stützung ausnehmen.', 'Small horizontal bores and narrow chamfers can be excluded from support.', 5500);
  await v.zeige('[data-support-setting=boreMax]', 1500);

  v.kapitel('Stützarten', 'Support types');
  await v.untertitel('Im Bereich „Form“ wählst du die Stützart.', 'In the "Form" section you choose the support type.', 3000);
  await v.klick(stil('auto'), {pause: 300});
  await v.untertitel('Gemischt wählt je Stütze: unter 5 mm Höhe Mini, auf dem Bett ab 400 mm² Fläche Pfeiler, sonst Baum.', 'Gemischt chooses per support: Mini below 5 mm height, Pfeiler on the bed from 400 mm² area, otherwise Baum.', 7000);
  await v.untertitel('Die Grenzen sind einstellbar: „Mini bis Höhe“ und „Pfeiler ab Fläche“ unter „Regeln“.', 'The limits are adjustable: "Mini bis Höhe" and "Pfeiler ab Fläche" under "Regeln".', 5500);
  await v.klick('[data-action=support-generate]', {pause: 1500});
  await v.warteBis(() => Number(/Stützen\s*(\d+) \(\d+ manuell\)/.exec(document.body.innerText)?.[1] ?? 0) > 0, null, 60000);
  await v.warte(2000);
  await v.untertitel('So sehen die automatisch erzeugten Stützen aus.', 'This is what the automatically generated supports look like.', 3500);
  await v.kameraAnsicht('bottom', 2500);
  await v.kameraAnsicht('iso', 1500);
  await v.klick(stil('pillar'), {pause: 300});
  await v.untertitel('Pfeiler und Mini sind gerade Säulen. Der Abstand der Pfeiler heißt „Stützen-Abstand“.', 'Pfeiler and Mini are straight columns. The spacing of the pillars is called "Stützen-Abstand".', 6000);
  await v.klick(stil('tree'), {pause: 300});
  await v.untertitel('Baum: Äste, die zu stärkeren Stämmen zusammenwachsen.', 'Baum: branches that grow together into stronger trunks.', 4500);
  await v.klick(stil('fan'), {pause: 300});
  await v.untertitel('Fächer: gerade Strahlen auf einen gemeinsamen Stamm.', 'Fächer: straight rays onto one common trunk.', 4500);
  await v.klick(stil('gusset'), {pause: 300});
  await v.untertitel('Knotenblech: schräg von der nächsten Wand aus, ohne Material bis zum Bett.', 'Knotenblech: diagonal from the nearest wall, without material down to the bed.', 5500);
  await v.untertitel('Baum, Fächer und Knotenblech gehen nicht mit „Objekte einzeln drucken“. Mit Raft werden sie als Pfeiler gedruckt.', 'Baum, Fächer and Knotenblech do not work with "Objekte einzeln drucken". With a raft they are printed as pillars.', 7500);
  await v.klick(stil('auto'), {pause: 300});

  v.kapitel('Form und Kontakt einstellen', 'Adjust shape and contact');
  await v.untertitel('Die Reiter der Form stellen jede Stütze genau ein.', 'The tabs of the shape section adjust every support in detail.', 3500);
  await v.klick(tab('shape', 'body'), {pause: 300});
  await v.untertitel('Körper: Astbreite, Astwinkel, Verdickung und Spitzen je Fächer.', 'Body: branch width, branch angle, thickening and tips per fan.', 5000);
  await v.klick(tab('shape', 'tip'), {pause: 300});
  await v.untertitel('Spitze: Kontaktbreite, Halsbreite und Spitzenhöhe.', 'Tip: contact width, neck width and tip height.', 4000);
  await v.klick(tab('shape', 'base'), {pause: 300});
  await v.untertitel('Fuß: Breite und Höhe am Druckbett.', 'Base: width and height at the print bed.', 3500);
  await v.klick(tab('shape', 'pattern'), {pause: 300});
  await v.untertitel('Raster: Abstand der Stützen zueinander und Breite der Minis.', 'Grid: spacing of the supports and width of the minis.', 4500);
  await v.eingabe('[data-support-setting=spacing]', 6);
  await v.klick(tab('shape', 'contact'), {pause: 300});
  await v.untertitel('Kontaktfläche: Muster, Dichte und Abstand zum Bauteil.', 'Contact surface: pattern, density and distance to the part.', 4500);
  await v.untertitel('Nur Werte, die du hier änderst, ersetzen den Prozess. Bei „0“, „−1“ oder „wie Prozess“ gilt der Prozesswert.', 'Only values you change here replace the process. With "0", "−1" or "wie Prozess" the process value applies.', 7500);
  await v.klick(tab('shape', 'print'), {pause: 300});
  await v.untertitel('Druck: Tempo, Bahnbreite, Wände und Füllung der Stützkörper.', 'Print: speed, line width, walls and infill of the support bodies.', 5000);

  v.kapitel('Stützen von Hand setzen', 'Place supports by hand');
  await v.untertitel('Zum Schluss: Stützen von Hand setzen. Zuerst entfernen wir die automatischen.', 'Finally: place supports by hand. First we remove the automatic ones.', 4500);
  await v.klick(tab('make', 'manual'), {pause: 300});
  await v.klick('[data-action=support-clear-all]', {pause: 800});
  if (await v.page.locator('[data-action=dlg-ok]').first().isVisible().catch(() => false)) await v.klick('[data-action=dlg-ok]');
  await v.warteBis(() => /Stützen\s*0 \(0 manuell\)/.test(document.body.innerText), null, 30000);
  await v.untertitel('„Stütze setzen“: Klick auf eine Unterseite oder auf das Bett.', '"Stütze setzen": click on an underside or on the bed.', 4000);
  await v.beobachte('support_hover');
  await v.klick(modus('add'), {pause: 500});
  await v.kameraAnsicht('bottom', 1500);
  const proben = await v.sondiere();
  const manuell = async () => Number(/\((\d+) manuell\)/.exec(await v.lies('.d-info:has-text("manuell")'))?.[1] ?? NaN);
  for (const [i, ziel] of ZIELE.entries()) {
    const vorher = await manuell();
    const probe = v.naechsteProbe(proben, ziel, {toleranz: 8, art: 'surface'});
    await v.klick({x: probe.x, y: probe.y}, {pause: 600});
    // Prüfung am tatsächlichen Programmzustand: die Übersicht („N manuell“) muss um eins steigen
    await v.warteBis(n => new RegExp(`\\((${n}) manuell\\)`).test(document.body.innerText), vorher + 1, 15000)
      .catch(() => { throw new Error(`Stütze ${i + 1} wurde nicht gesetzt (manuell: ${vorher}) bei Modellpunkt ${probe.xyz.map(c => c.toFixed(1)).join(', ')}`); });
    if (i === 0) await v.untertitel('Die Übersicht zählt mit: „1 manuell“.', 'The overview counts along: "1 manuell".', 3500);
  }
  await v.untertitel('Zwei Stützen stehen jetzt unter den beiden Rohren. Die Übersicht zeigt „2 manuell“.', 'Two supports now stand under the two tubes. The overview shows "2 manuell".', 5000);
  await v.vorschaubild(meta.titel);
  await v.untertitel('„Einzeln löschen“ entfernt eine Stütze, „Bereich wischen“ mehrere auf einmal.', '"Einzeln löschen" removes one support, "Bereich wischen" removes several at once.', 5000);
  await v.zeige(modus('remove'), 1500);
  await v.untertitel('Beim Slicen werden die Stützen mitgedruckt.', 'The supports are printed when you slice.', 3500);
  await v.untertitelAus();
}
