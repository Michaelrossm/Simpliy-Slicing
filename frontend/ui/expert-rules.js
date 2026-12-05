// Expertenmodus für Herstellerregeln (Bambu, Orca): Anzeige. Reine Darstellung, aller Zustand kommt als Parameter.
import {esc} from './process-dialog.js';
import {ORIGINAL_RULES, describeChanges} from '../core/vendor-rules.js';

export const RULE_SECTIONS = [['defaults', 'Standardwerte'], ['variables', 'Variablenregeln'], ['orca', 'Orca-Tabellen'], ['substitutions', 'Variablenzuordnungen'], ['additions', 'Zusatzzeilen']];

const list = (items, cls = '') => (items.length ? `<ul class="${cls}">${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : '');

export function renderExpert({state, draft, message, test, marker, markerMaterial, materials, busy}) {
  const on = Boolean(state.ui?.expert_rules);
  const changes = describeChanges(state.vendor_rules);
  if (!on) {
    return `<div class="note-banner bad"><b>Achtung:</b> Der Expertenmodus ändert herstellerspezifische Regeln, nach denen Simpliy G-Code für Bambu-, Orca- und ähnliche Drucker zusammensetzt.
      Falsche Regeln können <b>fehlerhaften G-Code</b> erzeugen und <b>den Drucker beschädigen</b> (Düse in die Platte, Überhitzung, falsche Lüfter- oder Kammerbefehle). Die Regeln sind auf eine kleine, geprüfte Sprache begrenzt; Prüfungen von Simpliy und der Engine bleiben bestehen. Jeden G-Code vor dem Druck in der Vorschau prüfen und den ersten Druck beaufsichtigen.</div>
      <p>Der Expertenmodus ist <b>ausgeschaltet</b>. Es gelten ausschließlich die Originalregeln.${changes.length ? ` Gespeicherte Änderungen (${changes.length}) sind vorhanden, werden aber nicht angewendet.` : ''}</p>
      <div class="row"><button class="danger" data-action="expert-toggle">Expertenmodus einschalten…</button></div>`;
  }
  const detailsChanges = changes.length ? list(changes, 'meta') : '<p class="meta">Keine Änderungen: Es gelten die Originalregeln.</p>';
  const markerOptions = materials.map(m => `<option value="${esc(m.id)}" ${m.id === markerMaterial ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
  return `<div class="note-banner bad"><b>Expertenmodus aktiv.</b> Änderungen wirken auf jeden Export. Fehlerhafte Regeln können fehlerhaften G-Code erzeugen und den Drucker beschädigen. Ungültige Regeln werden nie angewendet; Simpliy fällt dann auf die Originalregeln zurück.</div>
    <div class="row"><button data-action="expert-toggle">Expertenmodus ausschalten</button><span class="meta">Änderungen bleiben gespeichert, wirken dann aber nicht.</span></div>
    <h3>Änderungen gegenüber dem Original (${changes.length})</h3>${detailsChanges}
    <h3>Regeln bearbeiten</h3>
    <p class="meta">Vollständiger Regelsatz als JSON (Original plus eigene Änderungen). Gespeichert wird nur, was vom Original abweicht. Erlaubt sind nur die hier vorhandenen Abschnitte und Regelarten (perTool, maxUsed, minUsed, plate, alias); es wird nichts anderes ausgeführt.</p>
    <textarea class="legal" rows="18" spellcheck="false" data-expert-draft>${esc(draft)}</textarea>
    <div class="row wrap"><button data-action="expert-validate">Prüfen</button><button data-action="expert-test" ${busy ? 'disabled' : ''}>Gegen Druckerprofile testen</button><button class="primary" data-action="expert-apply">Übernehmen</button>
      <button data-action="expert-reload">Editor auf gespeicherten Stand</button></div>
    ${message ? `<p class="${message.error ? 'bad' : 'ok'}">${esc(message.text)}</p>${list(message.details || [], 'meta')}` : ''}
    ${test ? `<p class="${test.ok ? 'ok' : 'bad'}">Test: ${test.checked} Profile geprüft, ${test.ok ? 'keine Probleme' : `${test.problems.length + test.errors.length} Probleme`}.</p>${list([...test.errors, ...test.problems], 'meta')}` : ''}
    <h3>Zurücksetzen</h3>
    <div class="row wrap">${RULE_SECTIONS.map(([id, label]) => `<button data-action="expert-reset-section" data-section="${id}" ${state.vendor_rules?.[id] ? '' : 'disabled'}>${esc(label)} zurücksetzen</button>`).join('')}
      <button class="danger" data-action="expert-reset-all" ${changes.length ? '' : 'disabled'}>Alles auf Originalwerte</button></div>
    <h3>Markierung testen</h3>
    <div class="row wrap"><input data-expert-marker value="${esc(marker)}" size="46" autocomplete="off" placeholder="@mat:overall_chamber_temperature@"><select data-expert-material>${markerOptions}</select><button data-action="expert-marker-test">Auswerten</button></div>
    ${message?.marker ? `<pre class="legal">${esc(message.marker)}</pre>` : ''}
    <h3>Export und Import</h3>
    <div class="row wrap"><button data-action="expert-export">Änderungen exportieren</button><button data-action="expert-import">Änderungen importieren…</button></div>
    <details><summary>Originalregeln (geschützt, nur lesen)</summary><pre class="legal">${esc(JSON.stringify(ORIGINAL_RULES, null, 2))}</pre></details>`;
}
