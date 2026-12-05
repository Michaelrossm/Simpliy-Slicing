// Oberflaeche der Profilverwaltung: Prozesskopf, Netzwerk, Drucker und Materialbibliothek.
import {MATERIAL_VARS} from '../core/material-variables.js';
import {formatAreas, formatPlates} from '../core/printer-extras.js';
import {PRINTER_SCRIPTS} from '../core/printer-scripts.js';
import {display} from '../core/engine-config.js';
import {nozzleOf, materialsFor, AUTO, autoCategories} from '../core/profiles.js';
import {materialType, manufacturerFromName} from '../core/material-list.js';
import {swatchStyle} from './color-swatch.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const option = (value, label, selected) => `<option value="${esc(value)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
export const HOSTS = [['prusalink', 'PrusaLink'], ['octoprint', 'OctoPrint'], ['duet', 'Duet / RepRapFirmware'], ['moonraker', 'Klipper (Moonraker)']];

/** Kopf des Prozessdialogs. */
export function modernHeader(ctx) {
  const {proc, printers, printer, materials, presets, library, dirty} = ctx;
  const select = (field, list, current, empty, extra = '') => `<select data-field="${field}" ${extra}>`
    + `${current ? '' : option('', empty, true)}${list.map(x => option(x.id, x.name, x.id === current)).join('')}</select>`;
  /** Materialauswahl nach Hersteller gegliedert (Gruppen), ohne Hersteller unter „Sonstige“. */
  const materialSelect = (field, list, current, empty, extra = '') => {
    const groups = new Map();
    for (const m of list) { const maker = m.manufacturer || manufacturerFromName(m.name); (groups.get(maker) || groups.set(maker, []).get(maker)).push(m); }
    return `<select data-field="${field}" ${extra}>${list.some(x => x.id === current) ? '' : option('', empty, true)}`
      + [...groups].sort(([a], [b]) => a.localeCompare(b, 'de')).map(([maker, items]) => `<optgroup label="${esc(maker)}">${items.map(x => option(x.id, x.name, x.id === current)).join('')}</optgroup>`).join('') + '</select>';
  };
  const categories = ctx.autoCats || [];
  const name = cat => categories.find(c => c.id === cat)?.name || AUTO[cat] || cat;
  const menu = (cat, list, current) => {
    const chosen = list.find(x => x.id === current);
    const item = (action, text, off = false) => `<button data-action="${action}" data-cat="${cat}" ${off ? 'disabled' : ''}>${esc(text)}</button>`;
    const fixed = cat === 'nozzle' || cat === 'material' || cat === 'quality';
    return `<div class="auto-menu" role="menu">
      ${item('auto-new', cat === 'nozzle' ? 'Eigene Düsengröße hinzufügen…' : `Neue ${name(cat)}-Option aus diesem Prozess…`)}
      ${item('auto-up', 'Option nach oben', !chosen)}${item('auto-down', 'Option nach unten', !chosen)}
      ${item('auto-rename', chosen ? `„${chosen.name}“ umbenennen…` : 'Option umbenennen…', !chosen)}
      ${item('auto-delete', chosen ? `„${chosen.name}“ löschen` : 'Option löschen', !chosen)}
      <hr>${item('auto-assign', 'Einstellungen zuweisen…')}${item('auto-label', `Kategorie „${name(cat)}“ umbenennen…`)}${item('auto-delete-category', `Kategorie „${name(cat)}“ löschen`, fixed)}
      ${cat === 'material' ? `<hr>${item('open-filaments', 'Materialbibliothek…')}` : cat === 'quality' ? `<hr>${item('open-printers', 'Qualitäten des Druckers verwalten…')}` : ''}
    </div>`;
  };
  const colorMenu = ctx => {
    const dot = color => `<span class="swatch ${color ? '' : 'none'}" ${color ? `style="${swatchStyle(color)}"` : ''}></span>`;
    const item = (action, inner, extra = '', off = false) => `<button data-action="${action}" ${extra} ${off ? 'disabled' : ''}>${inner}</button>`;
    return `<button class="dots color-btn" data-action="auto-menu" data-cat="color" title="Auto-Konfig Farbe: ${esc(ctx.colorName || 'Keine Farbe')}">${dot((ctx.colors || []).find(x => x.id === ctx.proc.color_id))} Farbe ▾</button>
      ${ctx.autoMenu === 'color' ? `<div class="auto-menu color-menu" role="menu">
        ${item('color-pick', `${dot('')} Keine Farbe${ctx.colorName ? '' : ' ✓'}`, 'data-id=""')}
        ${(ctx.colors || []).map(x => item('color-pick', `${dot(x)} ${esc(x.name)}${x.id === ctx.proc.color_id ? ' ✓' : ''}`, `data-id="${esc(x.id)}"`)).join('')}
        <hr>${item('color-add', '＋ Neue Farbe hinzufügen…')}${item('open-colors', 'Farb-Offsets bearbeiten…', '', !ctx.colorName)}
      </div>` : ''}`;
  };
  const auto = (cat, field, list, current, store, title, extra = '') => `<div class="pd-auto">
      <label>Auto-Konfiguration für ${esc(name(cat))}</label>
      <div class="pd-auto-box">${(cat === 'material' ? materialSelect : select)(field, list, current, '– keine –', extra)}
        <button class="dots" data-action="${store}" ${extra} title="${esc(title)}">💾</button>
        <button class="dots" data-action="auto-menu" data-cat="${cat}" title="Optionen bearbeiten, Einstellungen zuweisen">…</button>
        ${ctx.autoMenu === cat ? menu(cat, list, current) : ''}</div></div>`;
  // Die Düse braucht nur wenig Platz. Kein 💾: Speichern würde die Größe der gewählten Option überschreiben.
  // Ohne ausdrückliche Wahl zeigt das Feld die Option, die zur eingestellten Düse passt.
  const nozzles = () => presets.filter(p => p.kind === 'nozzle');
  const currentNozzle = () => { const own = nozzleOf(proc.values || {}); return own > 0 ? own : nozzleOf(printer?.settings || {}); }; // meist steht die Düse beim Drucker
  const shownNozzle = () => { const size = currentNozzle(), own = nozzles().find(p => p.id === proc.nozzle_id);
    return (own && !(Math.abs(Number(own.values?.nozzle_diameter) - size) > 1e-6) ? own : nozzles().find(p => Math.abs(Number(p.values?.nozzle_diameter) - size) < 1e-6))?.id; };
  const nozzleBox = () => `<div class="pd-auto compact"><label title="Auto-Konfiguration für ${esc(name('nozzle'))}">Düse</label>
      <div class="pd-auto-box">${select('proc-preset', nozzles(), shownNozzle(), currentNozzle() > 0 ? `${String(currentNozzle()).replace('.', ',')} mm` : '– keine –', 'data-kind="nozzle" aria-label="Düsendurchmesser"')}
        <button class="dots" data-action="auto-menu" data-cat="nozzle" title="Eigene Düsengröße hinzufügen, umbenennen, löschen">…</button>
        ${ctx.autoMenu === 'nozzle' ? menu('nozzle', nozzles(), shownNozzle()) : ''}</div></div>`;
  return `<div class="pd-line first">
      <label>Prozess Name</label>
      <input data-field="process-name" value="${esc(proc.name)}">
      <label>Einstellung finden</label>
      <div class="pd-search">
        <input type="search" id="setting-search" data-live="search" value="${esc(ctx.search)}" placeholder="Suche…" autocomplete="off">
        <div id="search-results">${ctx.searchResults}</div>
      </div>
    </div>
    <div class="pd-line">
      <label>Drucker</label>
      <span class="pd-auto-box flat">${select('proc-printer', printers, printers.some(p => p.id === proc.printer_id) ? proc.printer_id : '', 'Kein Drucker – bitte wählen')}<button class="dots" data-action="open-printers" title="Drucker verwalten: Druckereinstellungen, Qualitäten, Materialfreigaben, Import">…</button></span>
      <button data-action="import-prusa" title="PrusaSlicer-3.0-Konfiguration (.json, .3mf), 3.0-Preset (.yaml) oder Profil (.ini) in diesen Prozess laden. Nichts wird automatisch gespeichert.">Profil importieren…</button>
      <button data-action="import-config" title="Konfiguration laden: Simpliy-Konfiguration (.json) oder G-Code, den Simpliy Slicing erzeugt hat. Nichts wird automatisch gespeichert.">Konfiguration / G-Code laden…</button>
      <button data-action="export-config" title="Prozess, Drucker, Material und Auto-Konfig-Offsets als Datei sichern">Konfiguration exportieren…</button>
      <button data-action="reset-process" ${library.some(e => e.id === proc.library_id) ? '' : 'disabled'} title="Diesen Prozessentwurf auf den zuletzt gespeicherten Zustand zurücksetzen. Gespeicherte Prozesse, Materialien und Auto-Konfigurationen bleiben unverändert.">Prozess zurücksetzen</button>
      <button data-action="save-process" title="Den gespeicherten Prozess mit diesen Werten überschreiben">Prozess speichern${dirty ? ' •' : ''}</button>
      <button data-action="save-process-as">Als neuen Prozess speichern…</button>
    </div>
    <div class="pd-autos">
      ${categories.map(({id}) => id === 'material'
        ? auto('material', 'proc-material', materialsFor(printer, materials), proc.material_id, 'store-material', 'Zugewiesene Werte dieses Prozesses in das gewählte Material speichern')
          .replace(/<\/div><\/div>$/, `${colorMenu(ctx)}</div></div>`)
        : id === 'quality'
          ? auto('quality', 'proc-quality', printer?.qualities || [], proc.quality_id, 'store-quality', 'Zugewiesene Werte dieses Prozesses in die gewählte Qualität speichern')
        : id === 'nozzle' ? nozzleBox()
          : auto(id, 'proc-preset', presets.filter(p => p.kind === id), proc[`${id}_id`], 'store-preset',
            'Zugewiesene Werte dieses Prozesses in die gewählte Option speichern', `data-kind="${id}"`)).join('')}
      <button class="dots add" data-action="auto-add-category" title="Neue Auto-Konfiguration hinzufügen">+</button>
    </div>`;
}

/** Reiter Drucker, Seite Netzwerk: Verbindung des Druckers dieses Prozesses. */
export function networkPage({printer, secret, message}) {
  if (!printer) return '<p class="hint">Kein Drucker gewählt.</p>';
  return `<section class="s-group span"><h4>Netzwerkdrucker: ${esc(printer.name)}</h4><div class="s-box">
      <div class="s-row"><i></i><label>Verbindung</label><span class="s-value"><select data-printer-net="host_type">
        ${HOSTS.map(([v, l]) => option(v, l, (printer.host_type || 'prusalink') === v)).join('')}</select></span><i></i></div>
      <div class="s-row"><i></i><label>IP-Adresse oder URL</label><span class="s-value"><input type="text" class="txt" data-printer-net="web_url" value="${esc(printer.web_url || '')}" placeholder="z. B. 192.168.1.42" spellcheck="false"></span><i></i></div>
      <div class="s-row"><i></i><label>API-Schlüssel / Passwort</label><span class="s-value"><input type="password" class="txt" data-printer-net="secret" value="${esc(secret)}" autocomplete="off" title="Wird nur bis zum Programmende im Speicher gehalten, nicht gespeichert"></span><i></i></div>
      <div class="s-row net-buttons"><i></i><label></label><span class="s-value"><button data-action="printer-net-test">Verbindung testen</button> <button data-action="open-printer-web">Weboberfläche öffnen</button></span><i></i></div>
      ${message ? `<p class="${message.error ? 'error' : 'hint'}" id="net-message">${esc(message.text)}</p>` : ''}
      <p class="hint">Gilt für den Drucker, nicht nur für diesen Prozess. „Zum Drucker senden“ verwendet diese Verbindung.</p>
    </div></section>`;
}

/** Werte einer Box als Liste, gruppiert wie der Engine-Katalog. */
function editor(values, byKey, keys, attr) {
  const groups = new Map();
  for (const key of keys) {
    const spec = key === 'nozzle_diameter' ? {label: 'Düsendurchmesser', group: 'Extruder', type: 'Float', unit: 'mm'} : byKey.get(key);
    if (!spec) continue;
    const group = spec.group || 'Weitere';
    if (!groups.has(group)) groups.set(group, []);
    const value = values[key];
    const text = value === undefined ? '' : typeof value === 'object' ? display(value, spec) : String(value);
    const input = spec.multiline || /gcode$/.test(key)
      ? `<textarea data-${attr}="${esc(key)}" rows="3" spellcheck="false">${esc(text.replace(/\\n/g, '\n'))}</textarea>`
      : spec.type === 'Enum' && spec.options?.length
        ? `<select data-${attr}="${esc(key)}">${spec.options.some(o => o.value === text) ? '' : option(text, `${text} (ungültig)`, true)}${spec.options.map(o => option(o.value, o.label, o.value === text)).join('')}</select>`
      : spec.type === 'Bool'
        ? `<input type="checkbox" data-${attr}="${esc(key)}" data-type="bool" ${[true, 1, '1', 'true'].includes(Array.isArray(value) ? value[0] : value) ? 'checked' : ''}>`
        : `<input type="text" class="txt" data-${attr}="${esc(key)}" value="${esc(text)}" spellcheck="false">`;
    groups.get(group).push(`<div class="s-row" title="${esc(`${spec.tip || ''}\nSchlüssel: ${key}`)}"><i></i><label>${esc(spec.label || key)}</label>`
      + `<span class="s-value">${input}<span class="unit">${esc(spec.unit || '')}</span></span><i></i></div>`);
  }
  return [...groups].map(([title, rows]) => `<section class="s-group"><h4>${esc(title)}</h4><div class="s-box">${rows.join('')}</div></section>`).join('');
}

export function renderPrinterManager({printers, printer, materials, byKey, filter, matFilter = '', matSort = 'type', tools = 1}) {
  const keys = Object.keys(printer?.settings || {}).filter(k => !filter || `${k} ${byKey.get(k)?.label || ''}`.toLowerCase().includes(filter.toLowerCase())).sort((a, b) =>
    String(byKey.get(a)?.group).localeCompare(String(byKey.get(b)?.group)) || (byKey.get(a)?.order ?? 0) - (byKey.get(b)?.order ?? 0));
  const list = printers.map(p => `<button class="edit-entry ${p.id === printer?.id ? 'active' : ''}" data-action="choose-printer" data-id="${esc(p.id)}">${esc(p.name)}<div class="meta">${esc(p.manufacturer || p.model || '')}</div></button>`).join('');
  const qualities = (printer?.qualities || []).map(q => `<div class="row"><input data-quality-name="${esc(q.id)}" value="${esc(q.name)}">`
    + `<span class="meta">${Object.keys(q.values).length} Werte</span><button data-action="quality-default" data-id="${esc(q.id)}" ${printer.default_quality === q.id ? 'disabled' : ''}>Standard</button>`
    + `<button class="danger" data-action="quality-remove" data-id="${esc(q.id)}">Löschen</button></div>`).join('');
  const allowed = new Set(!printer?.materials_explicit && !(printer?.materials || []).length ? materials.map(m => m.id) : (printer?.materials || []));
  const disabled = new Set(printer?.disabled_materials || []);
  const q = String(matFilter || '').toLowerCase();
  const shown = materials.filter(m => allowed.has(m.id) && (!q || `${m.name} ${m.type || ''} ${m.manufacturer || ''}`.toLowerCase().includes(q)));
  const groups = new Map();
  for (const m of shown) { const key = matSort === 'manufacturer' ? (m.manufacturer || 'Ohne Hersteller') : materialType(m).toUpperCase(); (groups.get(key) || groups.set(key, []).get(key)).push(m); }
  const mats = [...groups].sort(([a], [b]) => a.localeCompare(b, 'de')).map(([type, list]) => `<section class="printer-material-group"><h5>${esc(type)} <span>${list.length}</span></h5>`
    + list.sort((a,b) => a.name.localeCompare(b.name, 'de')).map(m => `<div class="printer-material-row"><label class="check"><input type="checkbox" data-printer-material="${esc(m.id)}" ${!disabled.has(m.id) ? 'checked' : ''}><span><strong>${esc(m.name)}</strong><small>${esc([m.manufacturer, materialType(m)].filter(Boolean).join(' · '))} · ${disabled.has(m.id) ? 'Deaktiviert' : 'Aktiviert'}</small></span></label><button data-action="printer-material-remove" data-id="${esc(m.id)}" title="Vom Drucker entfernen">Entfernen</button></div>`).join('') + '</section>').join('');
  const matTools = `<div class="printer-material-tools"><input type="search" data-live="printer-material-filter" value="${esc(matFilter || '')}" placeholder="Material oder Hersteller suchen" aria-label="Material suchen" autocomplete="off">
      <label>Gruppieren nach <select data-printer-material-sort>${option('type', 'Materialtyp', matSort !== 'manufacturer')}${option('manufacturer', 'Hersteller', matSort === 'manufacturer')}</select></label><button class="primary" data-action="open-cr3d-materials" title="Materialien für diesen Drucker hinzufügen">+ Hinzufügen …</button></div><div class="printer-material-actions"><button data-action="printer-materials-all" data-query="${esc(matFilter || '')}">Sichtbare aktivieren</button><button data-action="printer-materials-none" data-query="${esc(matFilter || '')}">Sichtbare deaktivieren</button><span class="meta">Entfernen löscht die Zuordnung zum Drucker; das Material bleibt in der Bibliothek.</span></div>`;
  return `<div class="printer-grid">
    <div class="printer-list"><h3 class="section-title">Meine Drucker</h3>${list}
      <div class="editor-tools"><button class="primary" data-action="new-printer" title="Geführt: Modell, Bauraum, Düse und Verbindung">+ Drucker (Assistent)</button><button data-action="new-printer-empty" title="Leeren Drucker ohne Assistenten anlegen">Leer anlegen</button><button data-action="clone-printer">Duplizieren</button>
      <button class="danger" data-action="remove-printer">Löschen</button><button data-action="import-printer">Prusa-Drucker importieren…</button><button data-action="import-printer-config" title="Drucker aus einer Simpliy-Konfiguration (.json) laden">Drucker laden…</button><button data-action="export-printer" title="Diesen Drucker als Datei sichern">Drucker exportieren</button></div></div>
    <div class="editor-col">${printer ? `
      <div class="form-grid">
        <div class="form-field"><label>Druckername</label><input data-printer-field="name" value="${esc(printer.name)}"></div>
        <div class="form-field"><label>Druckermodell</label><input data-printer-field="model" value="${esc(printer.model || '')}"></div>
        <div class="form-field"><label>Hersteller</label><input data-printer-field="manufacturer" value="${esc(printer.manufacturer || '')}"></div>
        <div class="form-field"><label>Anzahl Werkzeuge (Extruder)</label>
          <select data-printer-engine>${[1, 2, 3, 4, 5, 6, 7, 8].map(n => option(n, `${n} Werkzeug${n > 1 ? 'e' : ''}`, n === tools)).join('')}</select>
          <span class="meta">Kein Druckermodell als Grundlage: Die Engine bekommt nur eine neutrale Konfiguration, alle Werte kommen aus Simpliy.</span></div>
      </div>
      <div class="printer-material-heading"><div><h4>Materialien dieses Druckers</h4><span class="meta">${allowed.size ? `${allowed.size - [...disabled].filter(id => allowed.has(id)).length} aktiv · ${allowed.size} zugeordnet` : 'Keine Materialien zugeordnet'}</span></div></div>${matTools}<div class="printer-material-list">${mats || '<p class="hint">Keine zugeordneten Materialien gefunden. Über „Hinzufügen“ auswählen.</p>'}</div>
      <div class="form-field"><label>Standardmaterial</label><select data-printer-field="default_material">${option('', '– keines –', !printer.default_material)}${materials.filter(m => allowed.has(m.id) && !disabled.has(m.id)).map(m => option(m.id, m.name, m.id === printer.default_material)).join('')}</select></div>
      ${(printer.first_layer_scripts || []).length ? `<div class="form-field"><label class="check"><input type="checkbox" data-printer-field="first_layer_emulation" ${printer.first_layer_emulation === false ? '' : 'checked'}> Schichtcode der ersten Schicht nachbilden</label><span class="meta">Der Hersteller ruft ${esc(printer.first_layer_scripts.join(' und '))} auch für die erste Schicht auf, die Engine erst ab der zweiten. Simpliy hängt die Zeilen der ersten Schicht ans Ende des Startcodes.</span></div>` : ''}
      <div class="form-field"><label>Druckplatten</label><textarea rows="3" data-printer-list="plates" placeholder="eine Platte je Zeile">${esc(formatPlates(printer.plates))}</textarea><span class="meta">Skripte, die je Platte verschieden arbeiten, lesen die gewählte Platte. Ohne Auswahl ist dann kein Export möglich.</span></div>
      ${(printer.plates || []).length ? `<div class="form-field"><label>Gewählte Druckplatte</label><select data-printer-field="bed_type">${option('', '– bitte wählen –', !printer.bed_type)}${printer.plates.map(p => option(p, p, p === printer.bed_type)).join('')}</select></div>` : ''}
      <div class="form-field"><label>Sperrflächen</label><textarea rows="3" data-printer-list="exclude_areas" placeholder="minX, minY, maxX, maxY (mm), eine je Zeile">${esc(formatAreas(printer.exclude_areas))}</textarea><span class="meta">Modelle in diesen Bereichen werden gemeldet und nicht exportiert.</span></div>
      <details class="printer-scripts"><summary>Skripte des Druckers (Start-, End-, Schicht-, Werkzeugwechsel-G-Code)</summary>
        <p class="hint">Skripte gehören zum Drucker und gelten nur für ihn, nicht für andere Drucker. Prozesse und Materialien tragen keine eigenen Druckerskripte.</p>
        ${PRINTER_SCRIPTS.map(([key, label]) => `<div class="form-field"><label>${esc(label)} <span class="meta">${esc(key)}</span></label><textarea rows="${key === 'start_gcode' || key === 'end_gcode' ? 8 : 3}" spellcheck="false" data-printer-setting="${key}" data-type="script">${esc(printer.settings?.[key] ?? '')}</textarea></div>`).join('')}
        <div class="row"><button data-action="printer-scripts-adopt" title="Skripte, die in Prozessen, gespeicherten Prozessen oder Materialien stehen, in die Drucker übernehmen und dort entfernen">Skripte aus Prozessen und Materialien in die Drucker übernehmen…</button></div>
      </details>
      <div class="note-banner">Alle Druckwerte (auch Bauraum, Skripte und Maschinengrenzen) werden im Prozess eingestellt.</div>` : ''}
    </div></div>`;
}

export function renderMaterialLibrary({materials, database = [], material, byKey, filter, maker = ''}) {
  const keys = Object.keys(material?.settings || {}).filter(k => !filter || `${k} ${byKey.get(k)?.label || ''}`.toLowerCase().includes(filter.toLowerCase())).sort((a, b) =>
    String(byKey.get(a)?.group).localeCompare(String(byKey.get(b)?.group)) || (byKey.get(a)?.order ?? 0) - (byKey.get(b)?.order ?? 0));
  const extra = database.filter(d => !materials.some(m => m.id === d.id));
  const makers = [...new Set([...materials, ...extra].map(m => m.manufacturer || 'Eigene / unbekannt'))].sort((a,b) => a.localeCompare(b, 'de'));
  const sorted = materials.filter(m => !maker || (m.manufacturer || 'Eigene / unbekannt') === maker).slice().sort((a,b) => (a.manufacturer || 'Eigene / unbekannt').localeCompare(b.manufacturer || 'Eigene / unbekannt', 'de') || a.name.localeCompare(b.name, 'de'));
  const list = sorted.map(m => `<button class="edit-entry ${m.id === material?.id ? 'active' : ''}" data-action="choose-filament" data-id="${esc(m.id)}">`
    + `<span class="swatch" style="${swatchStyle(m)}"></span>${esc(m.name)}<div class="meta">${esc([m.manufacturer, m.type].filter(Boolean).join(' · '))}</div></button>`).join('');
  return `<div class="printer-grid">
    <div class="printer-list"><h3 class="section-title">Materialbibliothek</h3><label>Hersteller <select data-material-maker><option value="">Alle Hersteller</option>${makers.map(m => option(m, m, maker === m)).join('')}</select></label>
      <div class="editor-tools"><button data-action="new-filament">+ Material</button><button data-action="open-cr3d-materials" title="CR-3D- und Prusa-Materialien in die Materialverwaltung übernehmen und bei gewählten Druckern freigeben">Materialdatenbank (CR-3D, Prusa)…</button><button data-action="clone-filament">Duplizieren</button>
      <button class="danger" data-action="remove-filament">Löschen</button><button data-action="import-material">Importieren…</button><button data-action="export-material">Exportieren</button></div>${list}
      ${extra.filter(m => !maker || (m.manufacturer || 'Eigene / unbekannt') === maker).sort((a,b) => (a.manufacturer || '').localeCompare(b.manufacturer || '', 'de') || a.name.localeCompare(b.name, 'de')).map(m => `<button class="edit-entry" data-action="open-cr3d-materials" title="In der Materialdatenbank hinzufügen">${esc(m.name)}<div class="meta">${esc(m.manufacturer || 'Eigene / unbekannt')} · Datenbank – hinzufügen</div></button>`).join('')}</div>
    <div class="editor-col">${material ? `
      <div class="form-grid">
        <div class="form-field"><label>Materialname</label><input data-filament-field="name" value="${esc(material.name)}"></div>
        <div class="form-field"><label>Hersteller</label><input data-filament-field="manufacturer" value="${esc(material.manufacturer || '')}"></div>
        <div class="form-field"><label>Materialtyp</label><input data-filament-field="type" value="${esc(material.type || '')}"></div>
        <div class="form-field"><label title="Herstellerskripte (z. B. Snapmaker U1) richten Kühlung und Reinigung danach aus. Leer: Wert der Materialfamilie aus den Orca-Grundprofilen.">Verglasungstemperatur</label><div class="row"><input type="number" data-filament-field="temperature_vitrification" value="${esc(material.temperature_vitrification ?? '')}" placeholder="aus Materialtyp"><span class="muted">°C</span></div></div>
        <div class="form-field"><label title="Zusatzlüfter in Herstellerskripten. Leer: Wert der Materialfamilie aus den Orca-Grundprofilen.">Zusatzlüfter</label><div class="row"><input type="number" data-filament-field="additional_cooling_fan_speed" value="${esc(material.additional_cooling_fan_speed ?? '')}" placeholder="aus Materialtyp"><span class="muted">%</span></div></div>
        <div class="form-field"><label>Farbe</label><input type="color" data-filament-field="colour" value="${esc(/^#[0-9a-f]{6}$/i.test(material.colour || '') ? material.colour : '#ffffff')}"></div>
      </div>
      <div class="row wrap"><label class="check"><input type="checkbox" data-material-appearance="dual" ${material.colour2 && !material.rainbow ? 'checked' : ''}> Dual</label>
        ${material.colour2 && !material.rainbow ? `<label>Zweite Farbe <input type="color" data-material-appearance="colour2" value="${esc(/^#[0-9a-f]{6}$/i.test(material.colour2) ? material.colour2 : '#1e88e5')}"></label>` : ''}
        <label class="check"><input type="checkbox" data-material-appearance="rainbow" ${material.rainbow ? 'checked' : ''}> Regenbogen</label><label class="check"><input type="checkbox" data-material-appearance="transparent" ${material.transparent ? 'checked' : ''}> Transparent</label>
        <label class="check"><input type="checkbox" data-material-appearance="neon" ${material.neon ? 'checked' : ''}> Neon</label><label class="check"><input type="checkbox" data-material-appearance="glow" ${material.glow ? 'checked' : ''}> Leuchtet im Dunkeln</label>
        <span class="swatch" style="${swatchStyle(material)}" title="Farbvorschau"></span></div>
      <p class="hint">Die Darstellung kennzeichnet das Filament; sie erzeugt keinen Farbwechsel im G-Code.</p>
      ${(material.colors || []).length ? `<h4>Gespeicherte Farben (${material.colors.length})</h4><div class="row">${material.colors.map(c => `<span><span class="swatch" style="${swatchStyle(c)}"></span> ${esc(c.name)}</span>`).join('')}</div><p class="hint">Farben und Farb-Offsets werden im Prozessdialog bearbeitet.</p>` : ''}
      <h4>Herstellerwerte</h4><p class="hint">Werte, die Herstellerskripte (Kammer, Lüfter, Spülen) aus dem Material lesen. Leer = nicht gesetzt.</p>
      <div class="form-grid">${MATERIAL_VARS.map(([key, label, unit]) => `<div class="form-field"><label>${esc(label)}</label><div class="row"><input type="number" data-filament-var="${key}" value="${esc(material.vars?.[key] ?? '')}" placeholder="–"><span class="muted">${esc(unit)}</span></div></div>`).join('')}</div>
      <h4>Materialeinstellungen (${keys.length})</h4>
      <input type="search" data-live="material-filter" placeholder="Einstellung filtern…" value="${esc(filter || '')}">
      <div class="pd-groups">${editor(material.settings, byKey, keys, 'material-setting')}</div>
      <div class="note-banner">Die Bibliothek ist die Vorlage. Prozesse erhalten beim Auswählen eine eigene Kopie, gespeicherte Prozesse ändern sich hier nicht.</div>` : ''}
    </div></div>`;
}

/** Einstellungen zuweisen: welche Auto-Konfiguration steuert welche Einstellung. */
export function renderAssign({rows, draft, filter, categories = []}) {
  const words = (filter || '').toLowerCase().split(/\s+/).filter(Boolean);
  const shown = rows.filter(r => words.every(w => `${r.label} ${r.key} ${r.tab}`.toLowerCase().includes(w)));
  const choices = [['', 'Keiner'], ...categories.map(c => [c.id, c.name])];
  const body = shown.map(r => `<tr><td>${esc(r.label)}<small>${esc(r.tab)} · ${esc(r.key)}</small></td>
    <td><select data-assign-key="${esc(r.key)}">${choices.map(([v, l]) => option(v, l, (draft[r.key] || '') === v)).join('')}</select></td></tr>`).join('');
  const counts = categories.map(c => `${c.name}: ${rows.filter(r => draft[r.key] === c.id).length}`).join(' · ');
  return `<p>Wählen Sie für jede Einstellung, welche Auto-Konfiguration sie steuern soll. „Keiner“, wenn die Einstellung nur im Prozess gilt.
      Auswählen einer Option setzt genau die zugewiesenen Einstellungen, 💾 speichert genau diese.</p>
    <div class="row"><label>Filtereinstellungen</label><input type="search" data-live="assign-filter" value="${esc(filter || '')}" placeholder="Filter…" autocomplete="off" style="flex:1"></div>
    <p class="meta">${esc(counts)} · ${shown.length} von ${rows.length} angezeigt</p>
    <div class="assign-list"><table><thead><tr><th>Einstellung</th><th style="width:210px">Auto-Konfigurationskategorie</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
