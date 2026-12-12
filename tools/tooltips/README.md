# Simpliy Slicing – kontextabhängige Parameterhilfe

## Umfang und Stand (2026-12-08, eingebaut)
406 Einträge: 357 Prozessparameter (356 Engine-Katalogeinträge + Düse), 48 Einstellungen des eigenen Stützengenerators (neu gegenüber dem gelieferten Paket: `optimizeGoal`, `gussetReach`, `fanArea`, `repairFloating`), 1 Texthilfe zur Werkzeugkopfauswahl. Texte zweisprachig, Grafiken schematisch (eigene SVG, nicht maßstabsgetreu). Das gelieferte Paket beruhte auf einem älteren Code-Stand (29.11.2026); Abweichungen wurden am aktuellen Code geprüft und korrigiert (Stützenaufbau, Kontaktlagen, englische Stützentexte, Programmname, deutsche Auswahlwerte und Einheiten, eigene Bilder für Fächer, Knotenblech, Gemischt, Mini, Kante, Tiefpunkt).

## Dateien
- Quelle der Texte: `help-source.txt` (`key|de|en|kind|descDe|descEn`), Schlüssellisten `engine-snapshot.txt`, `support-snapshot.txt`.
- Erzeugen: im Ordner `tools/tooltips` **`python build.py`** (nicht mit `-I`, sonst fehlt das Modul `templates`). Schreibt `frontend/tooltips/parameters.js` und prüft Anzahl und Schlüssel-Fingerabdrücke.
- Laufzeit: `frontend/tooltips/` (`parameters.js`, `graphics.js`, `tooltip.js`, `integration.js`, `tooltip.css`), angemeldet in `frontend/app.js` (`mountSimpliyTooltips`, 500 ms Verzögerung).
- Sichtprüfung: `node tools/tooltips/galerie.mjs <Ordner> 14` schreibt Galerieseiten aller Hilfen.
- Tests: `tests/tooltips.test.mjs` (jeder Katalog- und Stützenschlüssel hat Hilfe; Einheiten, Grenzen, Auswahlwerte gegen den Katalog; zweisprachig; ohne Fremdmarken; Darstellung de/en ohne `undefined`/`NaN`; sechs unterschiedliche Stilbilder), EXE-Test `tools/e2e/tooltips.mjs` (in der Gesamtregression).

## Integration in Simpliy Slicing
Kopiere `parameters.js`, `graphics.js`, `tooltip.js`, `integration.js`, `tooltip.css` in einen eigenen Frontend-Ordner. Importiere die CSS-Datei in die bestehende Anwendung. Einmalig das delegierte Tooltip-System am dauerhaften Dialog-Container oder `document.body` anmelden. Es reagiert auf `data-setting`, `data-row`, `data-support-setting`, `data-support-style` und `data-tooltip`. Für die reine Werkzeugkopfauswahl kann `data-tooltip="ui:tool"` ergänzt werden. Alle vorhandenen Eingabefelder und Engine-Aufrufe bleiben unverändert.

```js
import { mountSimpliyTooltips } from './tooltips/integration.js';
import { settingState } from './ui/process-dialog.js';
// Die folgenden vier Getter an die realen Zustandsvariablen deiner Anwendung binden.
const tips = mountSimpliyTooltips(document.body, {
  settingState,
  getProcessContext: () => currentProcessDialogContext,
  getSupportContext: () => ({ settings: currentSupportSettings }),
  getLanguage: () => currentLanguage, // 'de' oder 'en'
  getTheme: () => currentTheme,       // 'dark' oder 'light'
  delay: 500,
});
// Bei Sprach-, Profil-, Werkzeug- oder Materialwechsel:
tips.refresh();
// Bei Deinitialisierung:
// tips.destroy();
```
Die Getter-Namen im Beispiel sind Platzhalter; sie müssen in den tatsächlichen App-Lebenszyklus eingebunden werden. Der Adapter nutzt `settingState(key,ctx).raw`, `ctx.values`, `ctx.base` und optional `ctx.effective`. Immer den Kontext des aktuell ausgewählten Werkzeugs liefern, nicht pauschal das erste Arrayelement verwenden. Maschinenlimit-Arrays werden als Liste gezeigt. Für den eigenen Stützengenerator `settings` aus dem vorhandenen Support-State liefern. `toolNumber` optional über den Prozesskontext. In Simpliy eingebaut und in der EXE geprüft (siehe Tests oben).

### Dynamische Kontextdaten
- `values` bzw. `effective`: aktuelle Werte je Schlüssel, einschließlich Bool, Strings, Zahlen, Arrays und `{value,is_percent}`.
- `reference`: tatsächlich hinterlegte Profilreferenz. Im Adapter wird `base` als Referenz übernommen; bei Bedarf mit echter Werkzeug-/Materialreferenz überschreiben.
- `ranges`: nur verifizierte Profilbereiche als `[min,max]`, nicht ausgedachte Standardwerte. Schema-Grenzen werden gesondert behandelt, sind keine Garantie für Druckbarkeit.
- `resolved`: tatsächlich aufgelöste absolute Werte (z.B. automatische Extrusionsbreite). Ohne belastbare Auflösung bleibt Automatik als solche beschriftet.
- `percentBases`: durch Engine/Host bestätigte Bezugsgröße je Schlüssel. Kein universeller Prozentbezug wird angenommen.
- `printableBonus`: optional vom Stützengenerator berechneter Zusatzwinkel.

Keine Veränderung an Profilen, G-Code, Prusa-Engine, Druckersteuerung oder GitHub-Repository. Alle Berechnungen dienen der Anzeige. Die Werte werden niemals von der Hilfe zurückgeschrieben. Ein Tooltip ist kein Validator für Drucksicherheit.

## Dateien und Prüfungen
- `parameters.js`: generierter zweisprachiger Katalog, `help-source.txt` und `templates.py`: editierbare Originaltexte.
- `engine-snapshot.txt`, `support-snapshot.txt`: Inventar der abgeglichenen Parameter; `build.py` prüft die Schlüssel-Fingerprints und erzeugt Katalog und CSV.
- `graphics.js`: dynamische SVG-Familien; `tooltip.js`: Modell und Tooltip; `integration.js`: Adapter; `tooltip.css`: orange Gestaltung.
- `index.html`, `demo.js`, `offline.py`, `Demo-offline.html`: Demo und Reproduktionsquellen.
- `node test.mjs`: 804 Sprach-/Parameterkombinationen, Schlüsselgleichheit und ausgewählte Berechnungen.
- `python browser-test.py`: Chromium-Test der eingebetteten Offline-HTML, Hover, dynamische Änderung, Sprache, helles Design, Suche, Stützgrafik und Werkzeugauswahl; erfordert Python Playwright und Chromium. In der Testumgebung war file:// administrativ blockiert, deshalb wurde der unveränderte HTML-Inhalt direkt geladen.
- Die fachliche und visuelle Einzelabnahme sämtlicher 329 Grafikzuordnungen steht noch aus. Manche Enum-Werte werden als technische Auswahlbezeichner angezeigt, nicht als vollständig übersetzte Optionslisten.

Neu erzeugen: `python build.py && python offline.py && node test.mjs`.
