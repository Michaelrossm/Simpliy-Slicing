// Ersteinrichtung: Simpliy startet komplett neu (eigener Datenordner, eigener Engine-Ordner, die fest hinterlegte portable Engine wird in der
// Demonstrationsumgebung nicht gefunden), die neueste Prusa-Engine wird heruntergeladen und installiert, dann wird der erste Drucker eingerichtet.
import {engineInstallieren, druckerEinrichten} from './_gemeinsam.mjs';

export const frisch = true;      // auch LOCALAPPDATA leer, Engine-Suche ohne die portable Engine
export const willkommen = true;  // der Willkommensdialog gehört zum Video

export const meta = {
  titel: {de: 'Ersteinrichtung: Prusa-Engine und erster Drucker', en: 'First setup: Prusa engine and first printer'},
  beschreibung: {
    de: 'Erster Start von Simpliy Slicing: die Prusa-Engine installieren und den ersten Drucker mit dem Assistenten einrichten.',
    en: 'First start of Simpliy Slicing: install the Prusa engine and set up your first printer with the wizard.',
  },
  tags: ['Ersteinrichtung', 'PrusaSlicer', 'first setup', 'printer setup'],
};

export default async function (v) {
  await engineInstallieren(v);
  await druckerEinrichten(v);
  v.kapitel('Ergebnis', 'Result');
  await v.vorschaubild(meta.titel);
  await v.untertitel('In der Statusleiste unten steht jetzt der aktive Drucker.', 'The status bar at the bottom now shows the active printer.', 4500);
  await v.zeige('.base-label', 1500).catch(() => {});
  await v.untertitel('Alles lässt sich später unter „Drucker verwalten“ ändern.', 'Everything can be changed later under "Drucker verwalten".', 4500);
  await v.untertitel('Als Nächstes: Bauteile importieren und einen Prozess einstellen.', 'Next: import parts and set up a process.', 4000);
  await v.untertitelAus();
}
