// Dialog „CR-3D-Materialien laden“. Abhängigkeiten kommen über `env`.
import * as P from '../core/profiles.js';
import {loadMaterials} from '../core/cr3d-load.js';
import {manufacturerFromName, typeFromName} from '../core/material-list.js';
import {renderCr3dDialog} from '../ui/cr3d-materials.js';

/** env: state, catalogByKey, notify, render, update, openModal, closeModal, shell, fetchJson, getModal */
export function createCr3dActions(env) {
  const model = {maker: '', prusa: [], prusaLoading: false, opening: false, materials: [], selected: new Set(), printers: new Set(), query: '', message: '', error: false, returnModal: ''};

  /** Alle Materialien der Datenbank (CR-3D-Paket und Prusa-Profile) mit Hersteller; die Herkunft ist für die Anzeige unwichtig. */
  const list = () => [...model.materials, ...model.prusa].map(m => ({...m, manufacturer: m.manufacturer || manufacturerFromName(m.name)}));

  function markReleased() {
    const printer = env.state.printers.find(p => model.printers.has(p.id));
    if (!printer) return;
    const available = [...env.state.filaments, ...(printer.material_profiles || [])].filter(f => (printer.materials || []).includes(f.id) || (!(printer.materials || []).length && !printer.materials_explicit));
    for (const item of list()) {
      const id = item.id.startsWith('prusa:') ? `prusa-${item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : item.id;
      if (available.some(f => f.id === id && f.source_kind === 'manufacturer')) model.selected.add(item.id);
    }
  }

  const visible = () => {
    const q = model.query.toLowerCase();
    return list().filter(m => (!model.maker || m.manufacturer === model.maker) && (!q || `${m.name} ${m.type} ${m.manufacturer}`.toLowerCase().includes(q)));
  };

  async function loadPrusa() {
    if (model.prusa.length || model.prusaLoading) return;
    model.prusaLoading = true;
    env.render();
    try {
      model.prusa = (await env.prusaMaterials()).map(m => ({id: `prusa:${m.name}`, name: m.name, type: typeFromName(m.name), preset: m.preset}));
      if (!model.prusa.length) { model.message = 'Keine Prusa-Materialien gefunden. Ist die Prusa-Engine installiert?'; model.error = true; }
    } catch (err) {
      model.message = `Prusa-Materialien konnten nicht geladen werden: ${err}`;
      model.error = true;
    }
    model.prusaLoading = false;
    markReleased();
    env.render();
  }

  async function open() {
    model.message = '';
    model.error = false;
    model.selected = new Set();
    model.maker = '';
    model.query = '';
    model.returnModal = ['printers', 'filaments'].includes(env.getModal?.()) ? env.getModal() : '';
    model.printers = new Set([(model.returnModal === 'printers' ? env.selectedLibraryPrinter?.() : env.state.active_printer_id)].filter(Boolean));
    model.opening = true;
    env.openModal('cr3d-materials');
    env.render();
    const prusaRequest = loadPrusa();
    if (!model.materials.length) {
      try {
        model.materials = await env.fetchJson('./cr3d-materials.json');
      } catch {
        model.message = 'Die CR-3D-Materialliste konnte nicht geladen werden.';
        model.error = true;
      }
      env.render();
    }
    await prusaRequest;
    markReleased();
    model.opening = false;
    env.render();
  }

  /** Prusa-Materialien mit den Ids: Werte aus der Engine holen, dann wie CR-3D-Materialien laden. */
  async function prusaChosen(ids) {
    const out = [];
    for (const item of model.prusa.filter(m => ids.has(m.id))) {
      const settings = await env.prusaMaterialValues(item.preset);
      out.push({id: `prusa-${item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name: item.name, manufacturer: manufacturerFromName(item.name), type: String(settings.filament_type || ''), colour: '', settings});
    }
    return out;
  }

  /** Materialien der Datenbank mit diesen Ids in die Materialverwaltung laden und den Druckern freigeben. */
  async function loadIds(ids, printerIds, explicit = []) {
    const set = new Set(ids);
    const own = model.materials.filter(m => set.has(m.id));
    const fromPrusa = await prusaChosen(set);
    return loadMaterials({state: env.state, materials: [...own, ...fromPrusa], printerIds, byKey: env.catalogByKey, pick: P.pick, explicit});
  }

  /** Datenbank (CR-3D und Prusa) vollständig laden und als Liste liefern. */
  async function database() {
    if (!model.materials.length) {
      try { model.materials = await env.fetchJson('./cr3d-materials.json'); } catch { model.materials = []; }
    }
    await loadPrusa();
    return list();
  }

  async function load() {
    if (!model.selected.size) return say('Bitte mindestens ein Material wählen.', true);
    if (![...model.printers].some(id => env.state.printers.some(p => p.id === id))) return say('Kein gültiger Drucker ausgewählt. Bitte zuerst einen Drucker auswählen.', true);
    let result;
    try { result = await loadIds(model.selected, [...model.printers]); } catch (err) { return say(`Werte konnten nicht gelesen werden: ${err}`, true); }
    const {added, skipped, released} = result;
    env.update();
    say(`${added.length} Material${added.length === 1 ? '' : 'ien'} geladen und bei ${released} Drucker${released === 1 ? '' : 'n'} freigegeben.${skipped.length ? ` Schon vorhanden (nur freigegeben): ${skipped.join(', ')}.` : ''}`);
    env.notify(`Materialien geladen: ${added.length} neu.`);
  }

  function say(message, error = false) {
    Object.assign(model, {message, error});
    env.render();
  }

  const actions = {
    'open-cr3d-materials': open,
    'cr3d-maker': ({el}) => { model.maker = el.dataset.maker; env.render(); },
    'cr3d-all': () => { for (const m of visible()) model.selected.add(m.id); env.render(); },
    'cr3d-none': () => { model.selected.clear(); env.render(); },
    'cr3d-load': load,
    'cr3d-back': () => { if (model.returnModal) { env.openModal(model.returnModal); env.render(); } else env.closeModal(); },
  };

  /** Kontrollkästchen des Dialogs; true, wenn es dazu gehört. */
  function change(el) {
    const material = el.dataset?.cr3dMaterial, printer = el.dataset?.cr3dPrinter;
    if (material === undefined && printer === undefined) return false;
    if (printer !== undefined) {
      model.printers = new Set([printer]); // immer nur ein Drucker (das Kästchen des gewählten bleibt angehakt)
    } else if (el.checked) model.selected.add(material); else model.selected.delete(material);
    model.message = '';
    env.render();
    return true;
  }

  const render = () => env.shell('Materialdatenbank', 'Materialien für den ausgewählten Drucker hinzufügen', model.opening ? '<p role="status">Materialdatenbank wird geladen …</p>' : renderCr3dDialog({model: {...model, materials: list()}, printers: env.state.printers}),
    `<button data-action="cr3d-back">Zurück</button><button class="primary" data-action="cr3d-load" ${model.opening ? 'disabled' : ''}>Ausgewählte hinzufügen</button>`);

  return {actions, change, render, model, database, loadIds};
}
