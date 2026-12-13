// Reiter „Düse“, aufgebaut wie das Farbfenster: je Parameter ein eigener Offset, daneben Grundwert, Düsen-Offset (in Düsenfarbe), eigener
// Offset und Ergebnis. Der Düsen-Offset entsteht automatisch aus Hersteller- oder Durchschnittswerten.
import {esc} from './process-dialog.js';
import {NOZZLE_FIELDS, nozzleStepOf} from '../core/nozzle-sets.js';

const comma = v => String(v ?? '').replace('.', ',');
export const plainValue = v => {
  const one = [v].flat()[0];
  if (typeof one === 'boolean') return one ? 'Ja' : 'Nein';
  return comma(one && typeof one === 'object' ? `${one.value}${one.is_percent ? '%' : ''}` : one ?? '');
};
const signed = n => `${n < 0 ? '−' : '+'}${comma(Math.round(Math.abs(n) * 1000) / 1000)}`;
const parts = v => { const text = plainValue(v).replace(',', '.'); return /^-?\d*\.?\d+%?$/.test(text) ? {n: Number(text.replace('%', '')), percent: text.endsWith('%')} : null; };
const flagText = v => { const one = [v].flat()[0]; return [true, 1, '1', 'true'].includes(one) ? 'Ja' : [false, 0, '0', 'false'].includes(one) ? 'Nein' : plainValue(v); };

/** Die Düsenänderung als farbige Zahl; passt die Einheit nicht (mm/s gegen %), als „→ neuer Wert“. */
export function nozzleStep(base, target, flag = false) {
  const text = flag ? flagText : plainValue;
  if (text(base) === text(target)) return '';
  const a = parts(base), b = parts(target);
  const step = !flag && a && b && a.percent === b.percent ? signed(b.n - a.n) : `→ ${text(target)}`;
  return `<b class="nozzle-offset" title="Durch Düse geändert: Grundwert ${esc(text(base))} → ${esc(text(target))}">${esc(step)}</b>`;
}

const FROM = {hersteller: 'Herstellerwert der Düse', mittel: 'Richtwert für die Düsengröße', original: 'Originalprofil', eigen: 'selbst festgelegter Düsenwert', temperatur: 'Richtwert für die Düse auf die Materialtemperatur (mit Probedruck prüfen)'};

/** panel: {printer, size, current, sizes, auto, rows, own, isOriginal, derived, source, originalSize, originalChosen, automatic} */
export function renderNozzlePanel(panel) {
  if (!panel) return '';
  const {size, current, sizes, auto, rows} = panel;
  const options = sizes.map(s => `<option value="${s}" ${s === size ? 'selected' : ''}>${comma(s)} mm${s === current ? ' (aktiv im Prozess)' : ''}</option>`).join('');
  const row = ([key, label, unit]) => {
    const r = rows[key];
    if (!r) return '';
    const flag = unit === 'ja/nein';
    const text = flag ? flagText : plainValue;
    const step = nozzleStep(r.base, r.target, flag);
    const why = !auto ? 'Düsenwerte sind abgeschaltet' : r.from ? FROM[r.from] : r.kept ? `Bleibt: im Prozess gesetzt (${r.kept})` : 'Die Düse ändert diesen Wert nicht';
    // Im Feld steht, was die Düse und dein Offset zusammen am Grundwert ändern.
    const total = Math.round(((nozzleStepOf(r) ?? 0) + (r.offset || 0)) * 1000) / 1000;
    const control = flag
      ? `<select id="nz-${key}" class="num" data-nozzle-flag="${key}">${[['', 'Automatik'], ['1', 'Ja'], ['0', 'Nein']].map(([v, t]) => `<option value="${v}" ${v === String(panel.own[key] ?? '') ? 'selected' : ''}>${t}</option>`).join('')}</select>`
      : `<input type="text" id="nz-${key}" class="num" data-nozzle-key="${key}" value="${total ? esc(signed(total)) : '0'}" ${auto ? '' : 'disabled'} spellcheck="false" aria-label="${esc(label)} Düsen-Offset">`;
    const shownUnit = flag || unit.includes('/ %') || text(r.result).endsWith('%') ? '' : unit;
    const note = `<span class="offset-note calc" data-nozzle-result="${key}" data-value="${esc(text(r.result))}" title="${esc(why)}">${esc(text(r.base))}${step ? ` ${step}` : ''}${r.offset ? ` ${esc(signed(r.offset))}` : ''}${step || r.offset ? ` = <b>${esc(text(r.result))}</b>` : ''}${shownUnit ? ` ${esc(shownUnit)}` : ''}</span>`;
    return `<div class="s-row nozzle-row" title="${esc(why)}"><i class="src ${step ? 'nozzle' : r.offset ? 'process' : 'profile'}"></i><label for="nz-${key}">${label}</label><span class="s-value">${control}${note}</span></div>`;
  };
  const low = Number(String(plainValue(rows.min_layer_height?.result)).replace(',', '.')), high = Number(String(plainValue(rows.max_layer_height?.result)).replace(',', '.'));
  const layer = Number(String(plainValue(rows.layer_height?.result)).replace(',', '.'));
  const warning = auto && size === current && layer > 0 && (layer > high || layer < low) ? `<p class="bad">Die Schichthöhe ${comma(layer)} mm (von Hand gesetzt) liegt außerhalb von ${comma(low)}–${comma(high)} mm für diese Düse.</p>` : '';
  const explain = panel.isOriginal ? `${comma(size)} mm ist die Originaldüse: Hier ändert die Düse nichts. Eigene Offsets gelten trotzdem.`
    : panel.derived ? `Für „${esc(panel.printer)}“ gibt es keine Herstellerwerte: Der Düsen-Offset folgt festen Regeln für die Düsengröße, ausgehend von der Originaldüse ${comma(panel.originalSize)} mm. Bitte mit einem Probedruck prüfen.`
      : `Der Düsen-Offset kommt aus den ${esc(panel.source)} für „${esc(panel.printer)}“.`;
  return `<div class="nozzle-panel">
    <div class="offset-head"><label>Düse</label><select data-field="nozzle-size">${options}</select>
      <label class="check"><input type="checkbox" data-nozzle-auto ${auto ? 'checked' : ''}> Düsenwerte dieses Druckers beim Slicen verwenden</label>
      <button data-action="nozzle-values-reset" ${panel.changed ? '' : 'disabled'}>Eigene Offsets löschen</button></div>
    <div class="offset-head"><label for="nz-original">Originaldüse dieses Druckers</label><select id="nz-original" data-field="nozzle-original"><option value="">Automatisch (${comma(panel.automatic)} mm)</option>${sizes.map(s => `<option value="${s}" ${s === panel.originalChosen ? 'selected' : ''}>${comma(s)} mm</option>`).join('')}</select><span class="meta">Für diese Düse gilt das Originalprofil unverändert.</span></div>
    <p class="meta">${explain}</p>${warning}
    <div class="pd-groups flow">${NOZZLE_FIELDS.map(([name, fields]) => `<section class="s-group"><h4>${name}</h4><div class="s-box">${fields.map(row).join('')}</div></section>`).join('')}</div>
    <p class="hint">Ergebnis = Grundwert + <b class="nozzle-offset">Düsen-Offset</b> + dein Offset (danach Auto-Konfig- und Farb-Offsets). Was du im Prozess von Hand setzt, bleibt; Material und Auto-Konfigurationen gehen vor, außer bei Schichthöhen und Linienbreiten. Der Temperatur-Offset ist ein Richtwert auf die Materialtemperatur; passt dein Material schon zur Düse, gleiche ihn mit deinem Offset aus.</p>
  </div>`;
}
