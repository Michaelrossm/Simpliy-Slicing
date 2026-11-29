// Materialdatenbank (CR-3D-Paket und Prusa-Filamentprofile), nach Hersteller gegliedert, in die Materialverwaltung übernehmen.
// Nur Darstellung; die Ladelogik liegt in core/cr3d-load.js.
import {esc} from './process-dialog.js';
import {renderMaterialPicker} from './material-picker.js';

export const CR3D_NAMES = {check: 'data-cr3d-material', maker: 'cr3d-maker', all: 'cr3d-all', none: 'cr3d-none', live: 'cr3d-filter'};

/** Dialog-Inhalt. model: {materials (mit manufacturer), selected: Set, printers: Set (genau ein Drucker), query, maker, prusaLoading}. */
export function renderCr3dDialog({model, printers}) {
  const printer = printers.find(p => model.printers.has(p.id));
  return `<p>Materialien nach Hersteller (Generic, Prusament, CR-3D …). Ausgewählte Materialien werden in die Materialverwaltung übernommen und für <b>${esc(printer?.name || 'keinen Drucker')}</b> freigegeben.</p>
    ${renderMaterialPicker({items: model.materials, selected: model.selected, query: model.query, maker: model.maker, loading: model.prusaLoading, names: CR3D_NAMES})}
    ${model.message ? `<p class="${model.error ? 'bad' : 'hint'}" role="status">${esc(model.message)}</p>` : ''}
    <p class="hint">Die Werte stammen aus dem CR-3D-Profilpaket (umgesetzt auf Simpliys Filamentfelder, Druckvorsteuerung je Düse) und aus den Filamentprofilen der Prusa-Engine. Hersteller, Art und Farbe werden mit dem Material gespeichert.</p>`;
}
