// Einrichtungsassistent: neuen Drucker in wenigen Schritten anlegen (auch als geführte Ersteinrichtung).
// Nur Darstellung; Logik in core/printer-setup.js, Ablauf und Programmzustand in actions/wizard.js.
import {esc} from './process-dialog.js';
import {HOSTS} from './profile-ui.js';
import {renderEngineBox} from './help-dialog.js';
import {FIRMWARES, STEPS, filterCatalog} from '../core/printer-setup.js';
import {renderMaterialPicker} from './material-picker.js';

export const WIZ_NAMES = {check: 'data-wiz-material', maker: 'wizard-mat-maker', all: 'wizard-mat-all', none: 'wizard-mat-none', live: 'wizard-mat-filter'};

const field = (key, label, value, {type = 'text', unit = '', placeholder = '', attrs = ''} = {}) =>
  `<div class="form-field"><label for="wiz-${key}">${label}</label><div class="row"><input id="wiz-${key}" type="${type}" data-wiz="${key}" value="${esc(value)}" placeholder="${esc(placeholder)}" ${attrs} autocomplete="off"><span class="muted">${unit}</span></div></div>`;

const select = (key, label, options, current) =>
  `<div class="form-field"><label for="wiz-${key}">${label}</label><select id="wiz-${key}" data-wiz="${key}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(current) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;

/** Standardmaterial und Temperaturen der gewählten eigenen Materialien. */
function materialChecks({answers: a, checks = [], standard = '', materialItems = []}) {
  const picked = a.materials || [];
  if (!picked.length) return '';
  const names = new Map(materialItems.map(m => [m.id, m.name]));
  const temp = v => (Number.isFinite(v) ? v : '?'); // null und NaN: unbekannt
  const rows = checks.map(c => `<tr><th>${esc(c.name)}</th><td>Düse ${temp(c.firstNozzle)} / ${temp(c.nozzle)} °C, Heizbett ${temp(c.firstBed)} / ${temp(c.bed)} °C${[...c.errors, ...c.warnings].map(t => `<br><span class="bad">${esc(t)}</span>`).join('')}</td></tr>`).join('');
  return `<div class="form-field"><label for="wiz-defaultMaterial">Standardmaterial (wird sofort eingestellt)</label><select id="wiz-defaultMaterial" data-wiz="defaultMaterial">${picked.map(id => `<option value="${esc(id)}" ${id === standard ? 'selected' : ''}>${esc(names.get(id) || id)}</option>`).join('')}</select></div>
    ${rows ? `<table class="wizard-summary">${rows}</table><p class="hint">Temperaturen: erste Schicht / weitere Schichten. Bitte mit der Angabe auf der Spule vergleichen.</p>` : ''}
    ${picked.length > checks.length ? '<p class="hint">Materialien aus der Datenbank werden beim Anlegen geladen; ihre Temperaturen nennt die Abschlussmeldung.</p>' : ''}`;
}

/** Inhalt des Dialogs (ohne Rahmen). `model`: {step, answers, first, error, test}. */
/** Startseite: drei Wege (neuen Drucker einrichten, vorhandene verwalten, Prusa-Engine). */
function renderHub(model) {
  const engineOk = Boolean(model.engine?.state?.engine_path);
  const tile = (action, title, text, extra = '') => `<button class="wizard-card wizard-tile" data-action="${action}"><b>${title}</b><div class="meta">${text}</div>${extra}</button>`;
  return `<p>${model.first ? 'Willkommen bei Simpliy Slicing. ' : ''}Was möchtest du tun?</p>
    <div class="wizard-cards wizard-hub">
      ${tile('wizard-view" data-view="wizard', 'Drucker einrichten', `Neuen Drucker aus dem Katalog${model.catalog?.length ? ` (${model.catalog.length} Modelle)` : ''} oder von Hand anlegen: Bauraum, Düse, Verbindung.`)}
      ${tile('open-printers', 'Drucker verwalten und Materialien zuweisen', model.printerCount ? `${model.printerCount} vorhandene Drucker bearbeiten, löschen, Materialien freigeben.` : 'Noch keine eigenen Drucker. Hier lassen sich Drucker und ihre Materialien später verwalten.')}
      ${tile('wizard-view" data-view="engine', 'Prusa-Engine einrichten', engineOk ? 'Installiert. Version wechseln, neu installieren oder nach Updates suchen.' : '<b class="bad">Fehlt noch.</b> PrusaSlicer-Engine herunterladen und installieren.')}
      ${tile('open-filaments', 'Materialbibliothek verwalten', 'Materialien ansehen, importieren und exportieren.')}
    </div>`;
}

export function renderWizard(model) {
  if (model.view === 'hub') return renderHub(model);
  if (model.view === 'engine') return `<h4>Prusa-Slicing-Engine</h4>${model.engine ? renderEngineBox(model.engine) : ''}`;
  const {step, answers: a, first, error, test} = model;
  const dots = `<ol class="wizard-steps">${STEPS.map((label, i) => `<li class="${i === step ? 'active' : i < step ? 'done' : ''}">${i + 1}. ${label}</li>`).join('')}</ol>`;
  let body = '';
  if (step === 0) {
    const makers = [...new Set((model.catalog || []).map(c => c.maker))];
    const hits = filterCatalog(model.catalog || [], model.query, model.maker);
    const shown = hits.slice(0, 80);
    const chips = [['', 'Alle'], ...makers.map(m => [m, m])].map(([v, l]) => `<button class="${model.maker === v ? 'primary' : ''}" data-action="wizard-maker" data-maker="${esc(v)}">${esc(l)}</button>`).join('');
    const cards = shown.map(c => `<button class="wizard-card ${a.catalog === c.id ? 'primary' : ''}" data-action="wizard-pick" data-id="${esc(c.id)}">${esc(c.model)}<div class="meta">${esc(c.maker)} · ${c.x} × ${c.y} × ${c.z} mm${c.tools > 1 ? ` · ${c.tools} Werkzeuge` : ''}${c.compat?.level === 'eingeschraenkt' ? ' · <b title="Nicht alle Herstellerfunktionen übernommen">eingeschränkt</b>' : ''}</div></button>`).join('');
    body = `${first ? '<p>Willkommen bei Simpliy Slicing. In wenigen Schritten richten wir deinen Drucker ein. Alles lässt sich später unter „Drucker verwalten“ ändern.</p>' : ''}
      <h4>Drucker suchen <span class="meta">${(model.catalog || []).length} im Katalog</span></h4>
      <div class="row wrap maker-chips"><input type="search" data-live="wizard-filter" value="${esc(model.query || '')}" placeholder="Hersteller oder Modell, z. B. MK4, XL, I655" aria-label="Drucker suchen" autocomplete="off">${chips}</div>
      <div class="wizard-cards">${cards}
      <button class="wizard-card ${a.catalog === '' ? 'primary' : ''}" data-action="wizard-pick" data-id="">Eigener Drucker<div class="meta">Werte selbst eingeben</div></button></div>
      ${hits.length > shown.length ? `<p class="hint">${hits.length - shown.length} weitere Treffer. Suche eingrenzen.</p>` : hits.length ? '' : '<p class="hint">Kein Treffer. Du kannst „Eigener Drucker“ wählen.</p>'}
      <div class="form-grid">${field('name', 'Druckername', a.name, {placeholder: 'z. B. Mein Drucker'})}${select('fw', 'Firmware', FIRMWARES.map(f => [f.id, f.label]), a.fw)}</div>
      <p class="hint">${esc(FIRMWARES.find(f => f.id === a.fw)?.hint || '')}</p>`;
  } else if (step === 1) {
    const round = a.bedKind === 'round';
    const size = round
      ? `${field('x', 'Durchmesser', a.x, {type: 'number', unit: 'mm', attrs: 'min="1" step="any"'})}${field('z', 'Höhe (Z)', a.z, {type: 'number', unit: 'mm', attrs: 'min="1" step="any"'})}`
      : `${field('x', 'Breite (X)', a.x, {type: 'number', unit: 'mm', attrs: 'min="1" step="any"'})}${field('y', 'Tiefe (Y)', a.y, {type: 'number', unit: 'mm', attrs: 'min="1" step="any"'})}${field('z', 'Höhe (Z)', a.z, {type: 'number', unit: 'mm', attrs: 'min="1" step="any"'})}`;
    const ratio = round ? 1 : Number(a.x) > 0 && Number(a.y) > 0 ? Number(a.x) / Number(a.y) : 1;
    body = `<p>Form und Größe des Druckbereichs. Zu finden im Datenblatt oder in der Firmware (Marlin: X_BED_SIZE, Y_BED_SIZE, Z_MAX_POS; Delta: DELTA_PRINTABLE_RADIUS).</p>
      <div class="form-grid">${select('bedKind', 'Bettform', [['rect', 'Rechteckig'], ['round', 'Rund (Delta)']], a.bedKind)}${size}</div>
      ${round ? `<label class="check"><input type="checkbox" data-wiz="originCenter" ${a.originCenter !== false ? 'checked' : ''}> Nullpunkt in der Mitte des Betts (bei Delta-Druckern üblich)</label>` : ''}
      <div class="wizard-bed" aria-hidden="true"><div style="aspect-ratio:${ratio};max-width:220px;max-height:180px;${round ? 'border-radius:50%' : ''}"></div></div>`;
  } else if (step === 2) {
    const sizes = (a.nozzles || []).length > 1 ? `<div class="form-field"><label>Übliche Düsen dieses Modells</label><div class="row">${a.nozzles.map(n => `<button class="${Number(a.nozzle) === n ? 'primary' : ''}" data-action="wizard-nozzle" data-size="${n}">${n} mm</button>`).join('')}</div></div>` : '';
    body = `${sizes}<div class="form-grid">${field('nozzle', 'Düsendurchmesser', a.nozzle, {type: 'number', unit: 'mm', attrs: 'min="0.1" max="2" step="0.05"'})}
      ${select('tools', 'Anzahl Werkzeuge (Extruder)', [1, 2, 3, 4, 5, 6, 7, 8].map(n => [n, `${n} Werkzeug${n > 1 ? 'e' : ''}`]), a.tools)}</div>
      <p class="hint">Normale Drucker haben ein Werkzeug. Mehrere Werkzeuge gibt es bei IDEX-, Toolchanger- und Multimaterial-Systemen.</p>
      ${a.multiSlot ? '<p class="note-banner">Dieses Profil hat einen Düsenkopf mit Mehrfarbsystem. Das Profil nennt die Zahl der Materialplätze nicht: Stelle hier die Zahl der Plätze ein, die du tatsächlich angeschlossen hast (1 = nur ein Material). Alle Plätze teilen sich eine Düse.</p>' : ''}`;
  } else if (step === 3) {
    const chosen = new Set(a.materials || []);
    body = `<p>Welche Materialien soll dieser Drucker anbieten? Deine eigenen Materialien und die Materialdatenbank (CR-3D, Prusa) stehen zur Auswahl. Herstellerprofile werden für diesen Drucker übernommen; deine Materialbibliothek bleibt unverändert.</p>
      <p class="hint">${chosen.size ? `${chosen.size} gewählt.` : 'Nichts gewählt: Der Drucker bietet zunächst keine Materialien an (später unter „Drucker verwalten“ oder über die Materialdatenbank).'}</p>
      ${materialChecks(model)}
      ${renderMaterialPicker({items: model.materialItems || [], selected: chosen, query: model.matQuery, maker: model.matMaker || '', loading: model.dbLoading, names: WIZ_NAMES})}`;
  } else if (step === 4) {
    body = `<p>Mit einer Verbindung kann Simpliy G-Code direkt zum Drucker senden. Das ist optional und lässt sich später ergänzen.</p>
      <label class="check"><input type="checkbox" data-wiz="connect" ${a.connect ? 'checked' : ''}> Drucker jetzt verbinden</label>
      ${a.connect ? `<div class="form-grid">${select('host', 'Verbindungsart', HOSTS, a.host)}${field('address', 'IP-Adresse oder URL', a.address, {placeholder: 'z. B. 192.168.1.42'})}
        <div class="form-field"><label for="wiz-secret">API-Schlüssel / Passwort</label><input id="wiz-secret" type="password" data-wiz="secret" value="${esc(a.secret)}" autocomplete="off" title="Wird nur bis zum Programmende im Speicher gehalten, nicht gespeichert"></div></div>
        <div class="row"><button data-action="wizard-test">Verbindung testen</button></div>${test ? `<p class="${test.error ? 'bad' : 'hint'}">${esc(test.text)}</p>` : ''}` : ''}`;
  } else {
    const fw = FIRMWARES.find(f => f.id === a.fw);
    body = `<p>Das wird angelegt:</p><table class="wizard-summary">
      <tr><th>Name</th><td>${esc(a.name)}</td></tr><tr><th>Firmware</th><td>${esc(fw?.label || '')}</td></tr>
      <tr><th>Bauraum</th><td>${a.bedKind === 'round' ? `rund, Ø ${esc(a.x)} × ${esc(a.z)} mm${a.originCenter !== false ? ', Nullpunkt in der Mitte' : ''}` : `${esc(a.x)} × ${esc(a.y)} × ${esc(a.z)} mm`}</td></tr><tr><th>Düse</th><td>${esc(a.nozzle)} mm, ${esc(a.tools)} Werkzeug${Number(a.tools) > 1 ? 'e' : ''}</td></tr>
      ${Object.keys(a.params || {}).length ? `<tr><th>Hersteller-Werte</th><td>${Object.keys(a.params).length} Maschinenwerte aus dem Originalprofil (${esc(a.source)})</td></tr>` : ''}
      ${(a.compat?.disabled || []).length ? `<tr><th>Abgeschaltet</th><td>${esc(a.compat.disabled.join(', '))}: von Simpliy nicht unterstützt, im Skript deaktiviert (ein Dateiname kann sie nicht einschalten)</td></tr>` : ''}
      <tr><th>Herstellerskripte</th><td>${Object.values(a.scripts || {}).some(Boolean) ? `${Object.values(a.scripts).filter(Boolean).length} Skripte (Start, Ende, Schicht …) in die Schreibweise der Prusa-Engine übertragen` : 'keine'}</td></tr>
      ${Object.keys(a.process || {}).length ? `<tr><th>Rückzug/Hub</th><td>${Object.keys(a.process).length} Vorgaben des Herstellers werden auf den aktiven Prozess gelegt</td></tr>` : ''}
      <tr><th>Materialien</th><td>${(a.materials || []).length ? `${a.materials.length} freigegeben` : 'keine'}</td></tr>
      <tr><th>Verbindung</th><td>${a.connect ? esc(a.address) : 'später'}</td></tr></table>
      ${a.compat?.level === 'eingeschraenkt' ? `<div class="note-banner" role="alert"><b>Nur eingeschränkt übernommen:</b><ul>${(a.compat.notes || []).concat(a.catalogNotes || []).map(n => `<li>${esc(n)}</li>`).join('')}</ul>
        <label class="check"><input type="checkbox" data-wiz="ackLimited" ${a.ackLimited ? 'checked' : ''}> Ich habe das gelesen und lege den Drucker trotzdem an.</label></div>` : (a.compat ? '<p class="hint">Alle Skripte des Herstellers wurden übernommen.</p>' : '')}
      <p class="hint">Der Drucker wird sofort aktiv. Schichthöhen und Materialien findest du danach im Prozess.${Object.keys(a.params || {}).length && !a.scripts?.start_gcode ? ' Start- und Endcode des Herstellers sind nicht enthalten (sie nutzen fremde Variablen); bei Bedarf unter „Drucker verwalten“ eintragen.' : ''}</p>`;
  }
  return `${dots}${body}${error ? `<p class="bad" role="alert">${esc(error)}</p>` : ''}`;
}

/** Schaltflächen am Dialogfuß. */
export function wizardFoot({step, first, view}) {
  if (view === 'hub') return first ? '<button data-action="wizard-skip">Später einrichten</button>' : '<button data-action="wizard-close">Schließen</button>';
  if (view === 'engine') return '<button class="primary" data-action="wizard-view" data-view="hub">Zurück zur Startseite</button>';
  const last = step === STEPS.length - 1;
  return `${first ? '<button data-action="wizard-skip">Später einrichten</button>' : ''}
    ${step > 0 ? '<button data-action="wizard-back">Zurück</button>' : '<button data-action="wizard-view" data-view="hub">Startseite</button>'}
    <button class="primary" data-action="${last ? 'wizard-finish' : 'wizard-next'}">${last ? 'Drucker anlegen' : 'Weiter'}</button>`;
}
