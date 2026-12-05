// Auto-Konfigurationen: Menue, Kategorien, Optionen, Zuweisung der Einstellungen.
// Erzeugt aus dem frueheren Aktions-Schalter von app.js; Abhaengigkeiten kommen ausdruecklich ueber `env`.
import * as P from '../core/profiles.js';
import * as ML from '../core/material-list.js';

/** Eine Funktion fuer mehrere Aktionsnamen. */
const share = (names, fn) => Object.fromEntries(names.map((n) => [n, fn]));

/** env: siehe actionEnv in app.js. */
export function createAutoConfigActions(env) {
  // Ansicht dieses Moduls (frueher globale Variablen in app.js); app.js liest/schreibt sie ueber `view`.
  let autoMenu = '';
  let assignDraft = null;
  let assignFilter = '';
  /** Hersteller eines selbst angelegten Materials erfragen (Vorgabe: der Wert im Prozess); er wird mit dem Material gespeichert. */
  async function askVendor(proc) {
    const vendor = await env.askName('Hersteller des Materials (z. B. Generic, Prusament, CR-3D)', ML.vendorOf(proc.values));
    if (vendor) proc.values.filament_vendor = vendor;
  }

  /** Material als neuen Eintrag in den Materialkatalog aufnehmen (nach Bestätigung); es steht danach beim aktuellen Drucker bereit. */
  async function materialAddCatalogAction({proc}) {
    const current = env.autoList('material', proc).find((m) => m.id === proc.material_id) || null;
    const name = await env.askName('Name des neuen Katalog-Materials', current ? `${current.name} (Kopie)` : '');
    if (!name) return;
    await askVendor(proc);
    if (!(await env.confirmRemove(`Material „${name}“ mit den aktuellen Werten dieses Prozesses zum Materialkatalog hinzufügen?`, {title: 'Zum Materialkatalog hinzufügen', ok: 'Hinzufügen'}))) return;
    const {material} = ML.saveToList({state: env.state, values: proc.values, byKey: env.catalogByKey, name});
    const printer = env.printerOf(proc);
    if (printer) (printer.materials ??= []).push(material.id);
    proc.material_id = material.id;
    env.update();
    env.notify(`Material „${material.name}“ zum Materialkatalog hinzugefügt. Bei weiteren Druckern gibst du es unter „Drucker verwalten“ frei.`);
  }

  /** Eigene Fassung dieses Druckers verwerfen und die Werte des Katalogs in den Prozess übernehmen (nach Bestätigung). */
  async function materialResetCatalogAction({proc}) {
    const printer = env.printerOf(proc);
    const material = env.autoList('material', proc).find((m) => m.id === proc.material_id);
    if (!material) return env.notify('Bitte zuerst ein Material wählen.', true);
    if (!(await env.confirmRemove(`Die Werte von „${material.name}“ mit den Katalogeinstellungen überschreiben? ${printer?.material_values?.[material.id] ? `Die eigene Fassung für „${printer.name}“ geht verloren.` : 'Ungespeicherte Änderungen im Prozess gehen verloren.'}`, {title: 'Mit Katalogeinstellungen überschreiben', ok: 'Überschreiben'}))) return;
    if (printer?.material_values) delete printer.material_values[material.id];
    env.applyAuto(proc, 'material', material);
    env.update();
    env.notify(`„${material.name}“ nutzt wieder die Katalogeinstellungen.`);
  }

  async function storeMaterialAction({action, el, proc}) {
    const cat = action === 'store-material' ? 'material' : action === 'store-quality' ? 'quality' : el.dataset.kind;
    const label = env.catName(cat);
    const option = env.autoList(cat, proc).find((x) => x.id === proc[env.autoField[cat]]);
    if (option) {
      if (
        !(await env.confirmRemove(
          `„${option.name}“ (${label}) mit den ${env.controls(cat).size} zugewiesenen Einstellungen dieses Prozesses aktualisieren? Gespeicherte Prozesse bleiben unverändert.`,
        ))
      )
        return;
      env.storeAuto(proc, cat, option);
      env.update();
      env.notify(`${label} „${option.name}“ gespeichert.`);
    }
    const name = await env.askName(`Name der neuen ${label}-Option`, '');
    if (!name) return;
    if (cat === 'material') await askVendor(proc);
    const made = env.newAutoOption(proc, cat, name);
    env.update();
    env.notify(`${label} „${made.name}“ angelegt.`);
    return;
  }

  async function autoMenuAction({el}) {
    autoMenu = autoMenu === el.dataset.cat ? '' : el.dataset.cat;
    env.render();
  }

  async function autoAddCategoryAction() {
    const name = await env.askName('Name der neuen Auto-Konfiguration', '');
    if (!name) return;
    const id = `cat-${Date.now().toString(36)}`;
    env.state.auto_categories = [...P.autoCategories(env.state), {id, name}];
    env.update();
    env.notify(`Auto-Konfiguration „${name}“ angelegt. Über „…“ › Einstellungen zuweisen legst du fest, was sie steuert.`);
  }

  async function autoDeleteCategoryAction({el}) {
    autoMenu = '';
    const cat = el.dataset.cat,
      label = env.catName(cat),
      builtin = P.BUILTIN_AUTO.includes(cat);
    if (builtin) return env.render(); // Schaltfläche ist ausgegraut; Schutz, falls doch ausgelöst
    if (!(await env.confirmRemove(`Auto-Konfiguration „${label}“ mit allen Optionen löschen? Prozesse behalten ihre Werte.`))) return env.render();
    env.state.auto_categories = P.autoCategories(env.state).filter((c) => c.id !== cat);
    if (!builtin) env.state.presets = (env.state.presets || []).filter((p) => p.kind !== cat);
    for (const p of env.state.processes) delete p[`${cat}_id`];
    env.update();
  }

  async function autoNewAction({action, el, proc}) {
    const cat = el.dataset.cat,
      label = env.catName(cat),
      list = env.autoList(cat, proc);
    const option = list.find((x) => x.id === proc[env.autoField[cat]]);
    autoMenu = '';
    if (action === 'auto-new' && cat === 'nozzle') {
      const text = await env.askName('Neue Düsengröße in mm (z. B. 0,3)', '');
      if (!text) return env.render();
      const {option: made, existed, error} = P.addNozzleSize(env.state, text, P.valuesFrom(proc, env.controls(cat)));
      if (error) { env.notify(error, true); return env.render(); }
      env.applyAuto(proc, cat, made);
      env.notify(existed ? `Düse ${made.name} gibt es schon; sie ist jetzt gewählt.` : `Düse ${made.name} angelegt und gewählt.`);
    } else if (action === 'auto-new') {
      const name = await env.askName(`Name der neuen ${label}-Option`, '');
      if (name) {
        if (cat === 'material') await askVendor(proc);
        const made = env.newAutoOption(proc, cat, name);
        env.notify(`${label} „${made.name}“ aus diesem Prozess angelegt (${env.controls(cat).size} zugewiesene Einstellungen).`);
      }
    } else if (action === 'auto-label') {
      const name = await env.askName('Name der Kategorie', label);
      if (name) {
        env.state.auto_categories = P.autoCategories(env.state).map((c) => (c.id === cat ? {...c, name} : c));
      }
    } else if (!option) return env.render();
    else if (action === 'auto-rename') {
      if (cat === 'material' && option.source_kind === 'manufacturer') { env.notify('Herstellerprofile können nicht umbenannt werden. Bitte eine eigene Kopie speichern.', true); return env.render(); }
      const name = await env.askName('Neuer Name', option.name);
      if (name) option.name = name;
    } else if (action === 'auto-delete') {
      if (cat === 'material' && option.source_kind === 'manufacturer') { env.notify('Herstellerprofile können unter „Drucker verwalten“ entfernt werden.', true); return env.render(); }
      if (!(await env.confirmRemove(`${label}-Option „${option.name}“ löschen? Prozesse behalten ihre Werte.`))) return env.render();
      if (cat === 'material' && option.source_kind === 'printer') {
        const pr = env.printerOf(proc);
        pr.material_profiles = (pr.material_profiles || []).filter(x => x.id !== option.id);
        pr.materials = (pr.materials || []).filter(id => id !== option.id);
        if (pr.material_values) delete pr.material_values[option.id];
      } else if (cat === 'material') env.state.filaments = env.state.filaments.filter((x) => x !== option);
      else if (cat === 'quality') {
        const pr = env.printerOf(proc);
        pr.qualities = pr.qualities.filter((x) => x !== option);
      } else env.state.presets = env.state.presets.filter((x) => x !== option);
      delete proc[env.autoField[cat]];
    } else {
      // Verschieben innerhalb der Kategorie, auch wenn die Liste Optionen anderer Kategorien enthaelt.
      const all = cat === 'material' ? (option.source_kind === 'printer' ? env.printerOf(proc).material_profiles : env.state.filaments) : cat === 'quality' ? env.printerOf(proc).qualities : env.state.presets;
      const same = all.filter((x) => cat === 'material' || cat === 'quality' || x.kind === cat),
        i = same.indexOf(option),
        j = i + (action === 'auto-up' ? -1 : 1);
      if (j >= 0 && j < same.length) {
        const a = all.indexOf(same[i]),
          b = all.indexOf(same[j]);
        [all[a], all[b]] = [all[b], all[a]];
      }
    }
    env.update();
    return;
  }

  async function autoAssignAction() {
    autoMenu = '';
    assignFilter = '';
    assignDraft = Object.fromEntries(env.autoKeys().map((k) => [k, P.categoryOf(k, env.catalogByKey, env.state)]));
    env.openModal('auto-assign');
    env.render();
  }

  async function assignApplyAction() {
    env.state.auto_keys = {...assignDraft};
    assignDraft = null;
    env.closeModal();
    env.update();
    env.notify('Zuweisung gespeichert. Sie gilt beim nächsten Auswählen oder Speichern einer Option.');
  }

  async function assignCancelAction() {
    assignDraft = null;
    env.closeModal();
  }

  /** Aktionsname -> Funktion. */
  const actions = {
    ...share(['store-material', 'store-quality', 'store-preset'], storeMaterialAction),
    'material-add-catalog': materialAddCatalogAction,
    'material-reset-catalog': materialResetCatalogAction,
    'auto-menu': autoMenuAction,
    'auto-add-category': autoAddCategoryAction,
    'auto-delete-category': autoDeleteCategoryAction,
    ...share(['auto-new', 'auto-rename', 'auto-delete', 'auto-up', 'auto-down', 'auto-label'], autoNewAction),
    'auto-assign': autoAssignAction,
    'assign-apply': assignApplyAction,
    'assign-cancel': assignCancelAction,
  };
  return {
    actions,
    view: {
      get autoMenu() {
        return autoMenu;
      },
      set autoMenu(v) {
        autoMenu = v;
      },
      get assignDraft() {
        return assignDraft;
      },
      set assignDraft(v) {
        assignDraft = v;
      },
      get assignFilter() {
        return assignFilter;
      },
      set assignFilter(v) {
        assignFilter = v;
      },
    },
  };
}
