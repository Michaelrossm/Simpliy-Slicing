// Gemeinsame Abschnitte mehrerer Szenarien (Dateien mit „_“ am Anfang sind keine eigenen Videos).
// Texte nach dem Quellcode: ui/printer-wizard.js (Kacheln, Schritte, Zusammenfassung), ui/help-dialog.js (Engine-Seite), actions/wizard.js.
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const MODELL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'Sstützen-teststl', 'Stützen.stl');

/** Startseite zeigen und die Prusa-Engine über die Engine-Seite herunterladen und installieren (Download im Video gekürzt). */
export async function engineInstallieren(v) {
  v.kapitel('Startseite und Prusa-Engine', 'Start page and Prusa engine');
  await v.untertitel('Beim ersten Start zeigt Simpliy die Startseite mit vier Wegen.', 'On first start Simpliy shows a start page with four paths.', 4000);
  await v.zeige('[data-action=wizard-view][data-view=wizard]', 1200);
  await v.untertitel('Simpliy rechnet nicht selbst: Der G-Code kommt vom unveränderten PrusaSlicer im Hintergrund.', 'Simpliy does not slice by itself: the G-code comes from the unmodified PrusaSlicer running in the background.', 5500);
  await v.untertitel('Die Kachel „Prusa-Engine einrichten“ meldet: Fehlt noch.', 'The tile "Prusa-Engine einrichten" reports that the engine is still missing.', 3500);
  await v.klick('[data-action=wizard-view][data-view=engine]');
  await v.untertitel('Der Pfad zur Engine ist leer. Die Versionen holt Simpliy von GitHub.', 'The engine path is empty. Simpliy fetches the available versions from GitHub.', 4000);
  await v.zeige('[data-field=engine-path]', 1000);
  await v.klick('[data-action=list-engines]');
  await v.warteAuf('.engines tbody tr', 60000);
  await v.untertitel('Die neueste Version steht oben. „geprüft“ heißt: Simpliy hat sie getestet.', 'The newest version is listed first. "geprüft" means Simpliy has tested it.', 5000);
  await v.zeige('.engines tbody tr:first-child', 2000);
  await v.klick('.engines tbody tr:first-child [data-action=install-engine]', {pause: 800});
  // Ungeprüfte Versionen fragen vor dem Installieren nach: im Video einfach bestätigen
  if (await v.page.locator('[data-action=dlg-ok]').first().isVisible().catch(() => false)) await v.klick('[data-action=dlg-ok]');
  await v.untertitel('Der Download läuft. Im Video ist die Wartezeit gekürzt.', 'The download is running. The waiting time is shortened in this video.', 3500);
  await v.uebersprungen(() => v.warteBis(() => /engines/i.test(document.querySelector('[data-field=engine-path]')?.value || ''), null, 900000));
  await v.warteAuf('.engines tbody tr:first-child b:text("aktiv")', 60000);
  await v.untertitel('Fertig: Der Pfad ist eingetragen. Die Engine liegt nur in Simpliys eigenem Ordner.', 'Done: the path is filled in. The engine is stored only in Simpliy\'s own folder.', 5000);
  for (let i = 0; i < 3; i++) {
    await v.klick('[data-action=wizard-view][data-view=hub]', {pause: 800});
    if (await v.page.locator('[data-action=wizard-view][data-view=wizard]').first().isVisible().catch(() => false)) break;
  }
  await v.untertitel('Die Kachel zeigt jetzt „Installiert“.', 'The tile now says "Installiert".', 3000);
}

/** Ersten Drucker über den Assistenten einrichten (MK4S aus dem Katalog). */
export async function druckerEinrichten(v, {suche = 'MK4S', karte = ':has-text("Prusa MK4S")', name = 'Mein MK4S'} = {}) {
  v.kapitel('Ersten Drucker einrichten', 'Set up the first printer');
  await v.klick('[data-action=wizard-view][data-view=wizard]');
  await v.untertitel('Der Assistent führt in sechs Schritten zum Drucker. Zuerst das Modell aus dem Katalog.', 'The wizard sets up the printer in six steps. First pick the model from the catalog.', 5000);
  await v.tippe('[data-live=wizard-filter]', suche);
  await v.warte(800);
  await v.klick(`[data-action=wizard-pick]${karte}`);
  await v.untertitel('Der Name lässt sich frei ändern.', 'You can change the name freely.', 2500);
  await v.eingabe('[data-wiz=name]', name);
  const weiter = async (de, en) => { await v.untertitel(de, en, 4500); await v.klick('[data-action=wizard-next]'); };
  await weiter('Weiter geht es mit „Weiter“. Schritt 2 ist der Bauraum.', 'Continue with "Weiter". Step 2 is the build volume.');
  await weiter('Bauraum: Form und Größe kommen aus dem Katalog. Bei einem eigenen Drucker trägst du sie selbst ein.', 'Build volume: shape and size come from the catalog. For a custom printer you enter them yourself.');
  await weiter('Düse: Durchmesser und Anzahl der Werkzeuge.', 'Nozzle: diameter and number of tools.');
  await weiter('Material: Wähle, welche Materialien dieser Drucker anbietet. Das geht auch später.', 'Material: choose which materials this printer offers. You can also do this later.');
  await weiter('Verbindung: optional. G-Code direkt zum Drucker senden lässt sich später ergänzen.', 'Connection: optional. Sending G-code directly to the printer can be added later.');
  await v.untertitel('Die Zusammenfassung zeigt, was angelegt wird.', 'The summary shows what will be created.', 4000);
  await v.klick('[data-action=wizard-finish]', {pause: 1500});
  await v.untertitel('Der Drucker ist sofort aktiv.', 'The printer is active right away.', 3000);
}
