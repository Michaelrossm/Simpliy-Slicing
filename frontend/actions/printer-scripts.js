// Druckerskripte: Übernahme aus Prozessen und Materialien in die Drucker (siehe core/printer-scripts.js).
import {moveScriptsToPrinters} from '../core/printer-scripts.js';

const QUESTION = `Skripte (Start-, End-, Schicht-G-Code …) gehören zum Drucker. Jetzt werden alle Skripte, die in Prozessen, gespeicherten Prozessen und Materialien stehen, in die Drucker übernommen und dort entfernt:

• Je Drucker gilt das Skript des aktiven Prozesses, sonst das eines anderen Prozesses dieses Druckers.
• Auch andere Druckerwerte (z. B. G-Code-Variante, Düse), die ein Prozess trägt und die den Drucker überschreiben würden, wandern in den Drucker.
• Fremde Platzhalter ([bed0_temperature] …) werden auf Prusa-Platzhalter umgestellt, feste Zahlen im Startmakro-Aufruf durch Platzhalter ersetzt.
• Abweichende Fassungen und alles Entfernte bleiben gesichert (Arbeitsbereich: script_backup).

Fortfahren?`;

export function createPrinterScriptsActions(env) {
  const actions = {
    'printer-scripts-adopt': async () => {
      if (!await env.confirmRemove(QUESTION, {title: 'Skripte in die Drucker übernehmen', ok: 'Übernehmen', cancel: 'Abbrechen'})) return;
      const report = moveScriptsToPrinters(env.state, {isPrinterKey: key => env.catalogByKey.get(key)?.box === 'printer' || key === 'nozzle_diameter'});
      env.update();
      const conflicts = report.conflicts.length ? `; ${report.conflicts.length} abweichende Fassungen nur gesichert` : '';
      env.notify(report.moved.length
        ? `${report.moved.length} Skripte in Drucker übernommen, ${report.cleared} Einträge aus Prozessen und Materialien entfernt${conflicts}.`
        : `Keine Skripte in Prozessen gefunden; ${report.materials} Materialien bereinigt.`);
    },
  };
  return {actions};
}
