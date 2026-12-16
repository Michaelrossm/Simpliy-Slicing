// Materialauswahl mit Herstellerfilter, Suche und Schnellwahl (Datenbank-Dialog und Einrichtungsassistent teilen sie).
// Nur Darstellung. `names` legt fest, welche Daten- und Aktionsnamen die Elemente tragen.
import {esc} from './process-dialog.js';

/**
 * @param {{items: {id: string, name: string, manufacturer: string, type?: string, own?: boolean}[], selected: Set<string>, query: string, maker: string, loading?: boolean,
 *          names: {check: string, maker: string, all: string, none: string, live: string}}} p
 */
export function renderMaterialPicker({items, selected, query, maker, loading = false, names}) {
  const q = String(query || '').toLowerCase();
  // Häufige Hersteller zuerst (Prusa, Generic), der Rest alphabetisch
  const rank = name => { const i = ['prusa', 'generic'].findIndex(k => String(name).toLowerCase().startsWith(k)); return i < 0 ? 9 : i; };
  const byMaker = (a, b) => rank(a) - rank(b) || a.localeCompare(b);
  const makers = [...new Set(items.map(m => m.manufacturer))].sort(byMaker);
  const shown = items.filter(m => (!maker || m.manufacturer === maker) && (!q || `${m.name} ${m.type || ''} ${m.manufacturer}`.toLowerCase().includes(q)));
  const groups = new Map();
  for (const m of shown) (groups.get(m.manufacturer) || groups.set(m.manufacturer, []).get(m.manufacturer)).push(m);
  const rows = [...groups].sort(([a], [b]) => byMaker(a, b)).map(([name, list]) => `<h5 class="meta">${esc(name)} (${list.length})</h5><div class="check-grid">`
    + list.map(m => `<label class="check"><input type="checkbox" ${names.check}="${esc(m.id)}" ${selected.has(m.id) ? 'checked' : ''}> ${esc(m.name.replace(/^CR-3D\+\s*/, ''))}`
      + `${m.type && !m.name.toLowerCase().includes(String(m.type).toLowerCase()) ? ` <span class="meta">${esc(m.type)}</span>` : ''}${m.own ? ' <span class="tag ok">eigenes</span>' : ''}</label>`).join('') + '</div>').join('');
  const chips = [['', 'Alle Hersteller'], ...makers.map(m => [m, m])].map(([v, l]) => `<button class="${maker === v ? 'primary' : ''}" data-action="${names.maker}" data-maker="${esc(v)}">${esc(l)}</button>`).join('');
  return `<h4>Materialien <span class="meta">${selected.size} gewählt · ${items.length} verfügbar${loading ? ' · Prusa-Profile werden geladen …' : ''}</span></h4>
    <div class="row wrap maker-chips">${chips}</div>
    <div class="row"><input type="search" data-live="${names.live}" value="${esc(query || '')}" placeholder="Material suchen, z. B. PETG, CF, TPU, Generic" aria-label="Material suchen" autocomplete="off">
      <button data-action="${names.all}">Alle sichtbaren wählen</button><button data-action="${names.none}">Keine</button></div>
    ${rows || `<p class="hint">${loading ? 'Materialien werden geladen …' : 'Kein Treffer.'}</p>`}`;
}
