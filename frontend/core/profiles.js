// Profilverwaltung: Drucker, Materialbibliothek, Qualitaet je Drucker,
// benannte Voreinstellungen und eigenstaendige Prozesse. Reine Logik ohne Oberflaeche.
//
// Werte fuer die Engine (je Slicing neu zusammengesetzt, nichts aus frueheren Auftraegen):
//   Engine-Geruest (nur Struktur) <- Drucker.settings <- Prozess.values
// Prozess.values ist vollstaendig: Material, Qualitaet und Voreinstellungen wurden beim Auswaehlen hineinkopiert.
// Vorrang beim Auswaehlen: Qualitaet setzt nur Druckwerte, Material nur Filamentwerte, damit gibt es keine
// Ueberschneidung. Ergaenzungen und Prozessaenderungen setzen danach ihre Werte, eigene Eingaben zuletzt.

export const SCHEMA = 2;
/**
 * Neutrale Engine-Grundlage von Simpliy (eigenes Engine-Paket ohne Druckermodell und Herstellerwerte).
 * Sie legt nur die Werkzeuganzahl fest; alle Werte kommen beim Slicen aus Simpliy.
 */
export function neutralSkeleton(tools = 1) {
  const n = Math.min(8, Math.max(1, Math.round(Number(tools) || 1)));
  const names = Array(n).fill('Neutral').join(', ');
  return {printer: n === 1 ? `Simpliy ${names}` : `Simpliy ${n}T ${names}`, print: 'Simpliy', tool: 'Simpliy', filament: 'Simpliy', tools: n};
}
/** Werkzeuganzahl einer (auch alten Prusa-)Grundlage, z. B. „Prusa XL 2T 0.4, 0.4“ = 2. */
export function toolsOf(engine) {
  if (Number(engine?.tools) >= 1) return Math.round(engine.tools);
  const m = /\b(\d+)T\b/.exec(engine?.printer || '');
  return m ? Number(m[1]) : 1;
}
export const DEFAULT_SKELETON = neutralSkeleton(1);
export const QUALITY_NAMES = ['Entwurf', 'Schnell', 'Standard', 'Fein', 'Hochpräzision'];
const QUALITY_LAYERS = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.8]; // je Düse: zwischen 15 % und 80 % des Düsendurchmessers
export const PRESET_KINDS = {extras: 'Ergänzungen', change: 'Prozessänderung'};

const clone = value => (value === undefined ? undefined : structuredClone(value));
const newId = (prefix, taken) => {
  let n = taken.length + 1;
  while (taken.includes(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
};

/** Schluessel einer Box aus flachen Werten. `box`: 'printer' | 'print' | 'filament'. */
export function pick(values, byKey, boxes) {
  const out = {};
  for (const [key, value] of Object.entries(values || {})) {
    const box = key === 'nozzle_diameter' ? 'printer' : byKey.get(key)?.box;
    if (boxes.includes(box)) out[key] = clone(value);
  }
  return out;
}

/** Was von den Werten an der Engine vorbei geht (unbekannt in 3.0). */
export function unknownKeys(values, byKey) {
  return Object.keys(values || {}).filter(key => key !== 'nozzle_diameter' && !key.startsWith('simpliy.') && !byKey.get(key)?.box);
}

/** Qualitaeten fuer einen neuen Drucker: aus dem Geruest abgeleitet, je Stufe Schichthoehe und Geschwindigkeit. */
/**
 * Auto-Konfiguration Schichthoehe: eigene Simpliy-Standards je Schichthoehe (nicht aus importierten Profilen).
 * Decklagen aus Mindeststaerken, Geschwindigkeiten aus Grundwerten, begrenzt durch einen Volumenfluss von 12 mm³/s.
 */
export function layerHeightValues(layer, nozzle = 0.4) {
  const width = nozzle * 1.125;
  const cap = speed => Math.round(Math.min(speed, 12 / (layer * width)));
  const fine = layer <= 0.12 ? 0.8 : 1;
  const speeds = {perimeter_speed: 45, external_perimeter_speed: 30, infill_speed: 80, solid_infill_speed: 60, top_solid_infill_speed: 40,
    small_perimeter_speed: 25, gap_fill_speed: 30, bridge_speed: 25};
  const values = {
    layer_height: layer,
    first_layer_height: Math.round(Math.min(nozzle * 0.75, Math.max(0.2, layer)) * 100) / 100,
    top_solid_layers: Math.ceil(0.8 / layer - 1e-9),
    bottom_solid_layers: Math.ceil(0.6 / layer - 1e-9),
    top_solid_min_thickness: 0.7,
    bottom_solid_min_thickness: 0.5,
    perimeters: 2,
    first_layer_speed: 20,
    travel_speed: 150,
  };
  for (const [key, v] of Object.entries(speeds)) values[key] = cap(v * fine);
  return values;
}
export const layerName = layer => `${layer.toFixed(2).replace('.', ',')} mm`;
export function defaultQualities(base = {}) {
  const nozzle = Number(String(base.nozzle_diameter ?? 0.4).split(/[;,]/)[0]) || 0.4;
  const layers = QUALITY_LAYERS.filter(l => l <= nozzle * 0.8 + 1e-9 && l >= nozzle * 0.15 - 1e-9);
  return layers.map(layer => ({id: `layer-${Math.round(layer * 100)}`, name: layerName(layer), values: layerHeightValues(layer, nozzle), generated: true}));
}

/** Neuer Drucker mit vollstaendigen Druckerwerten aus dem Geruest und Standard-Qualitaeten. */
export function makePrinter({name, base, byKey, skeleton = DEFAULT_SKELETON, taken = []}) {
  return {
    id: newId('printer', taken), name: name || 'Neuer Drucker', model: '', manufacturer: 'Benutzerdefiniert',
    engine: {...skeleton}, settings: pick(base, byKey, ['printer']),
    qualities: defaultQualities(base), default_quality: 'layer-20', materials: [], materials_explicit: true, default_material: '', material_values: {},
    host_type: 'prusalink', web_url: '',
  };
}

export function makeMaterial({name, values, byKey, taken = [], extra = {}}) {
  const settings = pick(values, byKey, ['filament']);
  return {
    id: newId('material', taken), name: name || 'Neues Material', manufacturer: extra.manufacturer || '',
    type: extra.type || String(settings.filament_type ?? '').replace(/^\[?"?|"?\]?$/g, '') || '', colour: extra.colour || '',
    settings,
  };
}

/** Materialien, die ein Drucker anbietet. Keine Freigabe = alle. */
export function materialsFor(printer, materials) {
  const allowed = printer?.materials || [];
  // Jeder Drucker verwaltet seine Materialien selbst: Die Liste gilt genau. Nur Drucker aus älteren Ständen (noch ohne Kennzeichen) und
  // ohne Liste bieten alle an; die Übernahme setzt für sie einmalig die Liste (`makeMaterialsExplicit`).
  const pool = [...(printer?.material_profiles || []), ...(materials || [])].filter((m, i, all) => all.findIndex(x => x.id === m.id) === i);
  const assigned = printer?.materials_explicit || allowed.length ? pool.filter(m => allowed.includes(m.id)) : pool;
  const disabled = new Set(printer?.disabled_materials || []);
  return assigned.filter(m => !disabled.has(m.id));
}

/** Übernimmt nur eindeutig gekennzeichnete ältere Datenbankeinträge. Unzugeordnete Einträge bleiben unangetastet. */
export function migrateManufacturerMaterials(state, database = []) {
  let moved = 0;
  for (const material of [...(state.filaments || [])]) {
    const matched = !material.source_kind && database.some(item => {
      const id = item.id?.startsWith('prusa:') ? `prusa-${item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : item.id;
      return material.id === id && material.name === item.name;
    });
    if (material.source_kind !== 'manufacturer' && !matched) continue;
    const printers = (state.printers || []).filter(p => (p.materials || []).includes(material.id) || (!(p.materials || []).length && !p.materials_explicit) || (state.processes || []).some(proc => proc.printer_id === p.id && proc.material_id === material.id));
    if (!printers.length) continue;
    for (const printer of printers) {
      printer.material_profiles ??= [];
      if (!printer.material_profiles.some(m => m.id === material.id)) printer.material_profiles.push({...structuredClone(material), source_kind:'manufacturer'});
    }
    state.filaments = state.filaments.filter(m => m !== material);
    moved++;
  }
  return moved;
}

/** Einmalig: Drucker mit leerer Liste („alle“) bekommen alle bisherigen Materialien ausdrücklich eingetragen, dann gilt die Liste genau. */
export function makeMaterialsExplicit(state) {
  let changed = false;
  for (const printer of state.printers || []) {
    if (printer.materials_explicit) continue;
    if (!(printer.materials || []).length) printer.materials = (state.filaments || []).map(m => m.id);
    printer.materials_explicit = true;
    changed = true;
  }
  return changed;
}

/** Werte, die ein Drucker für ein Material abweichend vom Material speichert. */
export const printerMaterialValues = (printer, materialId) => printer?.material_values?.[materialId] || {};

function mark(proc, keys, origin) {
  proc.origins ??= {};
  for (const key of keys) proc.origins[key] = origin;
}

/** Material in den Prozess kopieren. Nur Filamentwerte, der Prozess besitzt danach eine eigene Kopie. */
export function applyMaterial(proc, material, byKey) {
  const own = pick(material.settings, byKey, ['filament']);
  Object.assign(proc.values, clone(own));
  mark(proc, Object.keys(own), `Material: ${material.name}`);
  proc.material_id = material.id;
  proc.color_id = '';
  return Object.keys(own);
}

/** Qualitaet in den Prozess kopieren. Nur Druckwerte, Materialwerte bleiben unberuehrt. */
export function applyQuality(proc, quality, byKey) {
  const own = pick(quality.values, byKey, ['print']);
  Object.assign(proc.values, clone(own));
  mark(proc, Object.keys(own), `Qualität: ${quality.name}`);
  proc.quality_id = quality.id;
  return Object.keys(own);
}

/** Ergaenzung oder Prozessaenderung: alle ihre Werte, auch unbekannte (bleiben sichtbar). */
export function applyPreset(proc, preset) {
  Object.assign(proc.values, clone(preset.values));
  mark(proc, Object.keys(preset.values), `${PRESET_KINDS[preset.kind] || 'Voreinstellung'}: ${preset.name}`);
  proc[`${preset.kind}_id`] = preset.id;
  return Object.keys(preset.values);
}

export function setValue(proc, key, value) {
  proc.values[key] = value;
  mark(proc, [key], 'Manuell');
}

/** Wirksame Werte eines Prozesses und ihre Herkunft. */
export function effective(proc, printer) {
  const values = {...clone(printer?.settings || {}), ...clone(proc.values || {})};
  const sources = {};
  for (const key of Object.keys(printer?.settings || {})) sources[key] = 'Drucker';
  for (const key of Object.keys(proc.values || {})) sources[key] = proc.origins?.[key] || 'Prozess';
  return {values, sources};
}

/** Material aus dem Prozess zentral speichern (bewusste Aktion). */
export function materialFromProcess(material, proc, byKey) {
  material.settings = pick(proc.values, byKey, ['filament']);
  return material;
}

// Prozessbibliothek: dauerhaft gespeicherte Prozesse. Laden kopiert, Speichern kopiert zurueck.

const STORED = ['printer_id', 'values', 'origins', 'material_id', 'color_id', 'zone', 'quality_id', 'extras_id', 'change_id', 'tool'];

export function storedProcess(proc) {
  const data = {};
  for (const key of STORED) if (proc[key] !== undefined) data[key] = clone(proc[key]);
  return data;
}

export function saveToLibrary(library, proc, {asNew = false, name, overwrite = false, now = new Date().toISOString()} = {}) {
  let entry = !asNew && library.find(e => e.id === proc.library_id);
  if (!entry) {
    const same = library.find(e => e.name === (name || proc.name));
    // Gleichnamiger gespeicherter Prozess: nur nach ausdruecklicher Bestaetigung ueberschreiben.
    if (same && !overwrite) {
      const error = new Error(`Ein gespeicherter Prozess „${name || proc.name}“ existiert bereits.`);
      error.existing = same.id;
      throw error;
    }
    if (same) entry = same;
  }
  if (!entry) {
    entry = {id: newId('saved', library.map(e => e.id)), name: name || proc.name};
    library.push(entry);
  }
  entry.data = storedProcess(proc);
  entry.saved_at = now;
  proc.library_id = entry.id;
  if (name) proc.name = name;
  return entry;
}

export function loadFromLibrary(proc, entry) {
  for (const key of STORED) delete proc[key];
  delete proc.pending;
  delete proc.variant; // ein geladener Stand ist ein eigener Prozess
  Object.assign(proc, clone(entry.data));
  proc.library_id = entry.id;
  proc.name = entry.name;
  proc.values ??= {};
  return proc;
}

/** Unterscheidet sich der Prozess vom gespeicherten Stand? */
export function unsaved(proc, library) {
  const entry = library.find(e => e.id === proc.library_id);
  // Noch nicht gespeicherte Importe (proc.pending) zaehlen als ungespeichert.
  if (proc.pending && Object.keys(proc.pending).length) return true;
  return !entry || JSON.stringify(storedProcess(proc)) !== JSON.stringify(entry.data);
}

// Prusa-Import: in den geoeffneten Prozess (nicht gespeichert), Drucker getrennt zur Entscheidung.

/**
 * @param imported Antwort von `prusa_import` ({config} oder {presets})
 * @returns {printer: {name, settings, skeleton}|null, process: values, material: {name, values}|null, unknown: string[], notes}
 */
export function translateImport(imported, byKey, flatten) {
  const notes = [...(imported.notes || [])];
  let printer = null;
  let material = null;
  const process = {};
  const collect = (values, boxes) => Object.assign(process, pick(values, byKey, boxes));
  const unknown = new Set();
  const take = values => {
    for (const key of unknownKeys(values, byKey)) {
      unknown.add(key);
      process[key] = values[key];
    }
  };
  if (imported.config) {
    const flat = flatten(imported.config);
    const name = imported.config.preset?.hw_config?.config_name || 'Importierter Drucker';
    printer = {name, settings: pick(flat, byKey, ['printer']), skeleton: null};
    collect(flat, ['print', 'filament']);
    material = {name: String(flat.filament_settings_id || 'Importiertes Material'), values: pick(flat, byKey, ['filament'])};
    take(flat);
  }
  for (const preset of imported.presets || []) {
    const values = {...(preset.base ? flatten(preset.base) : {}), ...preset.values};
    if (preset.kind === 'printer') {
      printer = {name: preset.name || 'Importierter Drucker', settings: pick(values, byKey, ['printer']), skeleton: preset.skeleton || null};
    } else if (preset.kind === 'filament') {
      material = {name: preset.name || 'Importiertes Material', values: pick(values, byKey, ['filament'])};
      collect(values, ['filament']);
    } else if (preset.kind === 'print') {
      collect(values, ['print']);
    } else {
      // Einzelne Konfiguration ohne Abschnitt: alles, Druckerwerte gehen an den Drucker.
      const own = pick(values, byKey, ['printer']);
      if (Object.keys(own).length) printer = {name: preset.name || 'Importierter Drucker', settings: own, skeleton: null};
      collect(values, ['print', 'filament']);
      if (Object.keys(pick(values, byKey, ['filament'])).length) material = {name: 'Importiertes Material', values: pick(values, byKey, ['filament'])};
    }
    take(preset.values);
  }
  return {printer, process, material, unknown: [...unknown].sort(), notes};
}

// Migration aus Schema 1 (gemeinsame Profile mit Auto-Konfigurationen). Nichts wird geloescht.

/**
 * @param resolveOld (process) => flache Werte des alten Systems (Profil + Auswahl + Ueberschreibungen)
 * @param base flache Werte des Engine-Geruests (vollstaendig)
 */
/** Der Demo-Drucker bietet von Anfang an nur „PLA – Demo“ an (einmalig; spätere Änderungen des Nutzers bleiben). */
export function fixDemoPrinter(state) {
  const demo = (state.printers || []).find(p => p.id === 'demo-printer');
  if (!demo || demo.demo_materials_set) return false;
  demo.demo_materials_set = true;
  if ((demo.materials || []).length || !(state.filaments || []).some(m => m.id === 'demo-pla')) return false;
  demo.materials = ['demo-pla'];
  return true;
}

export function migrate(state, {byKey, base, resolveOld, skeleton}) {
  fixDemoPrinter(state);
  makeMaterialsExplicit(state);
  if (state.profile_schema >= SCHEMA) return [];
  const done = [];
  state.presets ??= [];
  state.process_library ??= [];
  state.filaments ??= [];
  state.printers ??= [];
  const takenMaterials = () => state.filaments.map(m => m.id);

  for (const printer of state.printers) {
    if (printer.settings) continue;
    printer.engine ??= neutralSkeleton(toolsOf(skeleton));
    printer.settings = pick(base, byKey, ['printer']);
    const x = Number(printer.bed_x), y = Number(printer.bed_y);
    if (x > 0 && y > 0) printer.settings.bed_shape = `0x0, ${x}x0, ${x}x${y}, 0x${y}`;
    if (Number(printer.bed_z) > 0) printer.settings.max_print_height = Number(printer.bed_z);
    if (Number(printer.nozzle) > 0) printer.settings.nozzle_diameter = Number(printer.nozzle);
    printer.qualities ??= defaultQualities({...base, ...printer.settings});
    printer.default_quality ??= 'quality-3';
    printer.materials ??= [];
    done.push(`Drucker „${printer.name}“: vollständige Druckerwerte angelegt`);
  }
  for (const material of state.filaments) {
    if (material.settings) continue;
    material.settings = pick(base, byKey, ['filament']);
    if (Number(material.temperature) > 0) Object.assign(material.settings, {temperature: material.temperature, first_layer_temperature: material.temperature});
    if (material.bed_temperature != null && material.bed_temperature !== '') Object.assign(material.settings, {bed_temperature: material.bed_temperature, first_layer_bed_temperature: material.bed_temperature});
    if (Number(material.diameter) > 0) material.settings.filament_diameter = material.diameter;
  }

  // Auto-Konfigurationen der alten Profile: Material -> Bibliothek, Qualitaet -> Drucker, Rest -> Voreinstellungen.
  const converted = new Map();
  // Gepruefte Profile zuerst. Ein gesperrter Entwurf legt nichts Neues an, er wird ueber die Namen zugeordnet.
  const draft = bundle => bundle.manifest.source?.kind === 's3d-fff-partial-port';
  const bundles = [...(state.profiles || [])].sort((a, b) => draft(a) - draft(b));
  for (const bundle of bundles) {
    const printer = state.printers.find(p => p.id === bundle.manifest.profile_id)
      || state.printers.find(p => p.id === state.active_printer_id);
    for (const cat of bundle.profile.categories || []) {
      const kind = /material/i.test(cat.name) ? 'material' : /qualit/i.test(cat.name) ? 'quality' : /erg[aä]nz/i.test(cat.name) ? 'extras' : 'change';
      for (const option of cat.options || []) {
        const key = `${bundle.manifest.profile_id}|${cat.id}|${option.id}`;
        if (kind === 'material') {
          const made = makeMaterial({name: option.name, values: {...pick(base, byKey, ['filament']), ...option.assignments}, byKey, taken: takenMaterials()});
          // Materialwerte, die Prusa beim Drucker fuehrt (z. B. Einzug), bleiben im Material erhalten.
          Object.assign(made.settings, pick(option.assignments, byKey, ['print', 'printer']));
          // Dasselbe Material aus einem zweiten Profil (z. B. Entwurf und Kopie) nur einmal.
          let material = state.filaments.find(m => m.name === option.name && (draft(bundle) || JSON.stringify(m.settings) === JSON.stringify(made.settings)));
          if (!material) {
            material = made;
            material.migrated_from = key;
            state.filaments.push(material);
          }
          converted.set(key, {kind, id: material.id});
        } else if (kind === 'quality' && printer) {
          const same = printer.qualities.find(q => q.name === option.name && (draft(bundle) || JSON.stringify(q.values) === JSON.stringify(option.assignments)));
          const id = same?.id || `quality-${bundle.manifest.profile_id}-${option.id}`;
          if (!same) printer.qualities.push({id, name: option.name, values: clone(option.assignments)});
          converted.set(key, {kind, id});
        } else {
          const presetKind = kind === 'quality' ? 'change' : kind;
          const same = state.presets.find(p => p.kind === presetKind && p.name === option.name && (draft(bundle) || JSON.stringify(p.values) === JSON.stringify(option.assignments)));
          const id = same?.id || `preset-${bundle.manifest.profile_id}-${option.id}`;
          if (!same) state.presets.push({id, kind: presetKind, name: option.name, values: clone(option.assignments)});
          converted.set(key, {kind: presetKind, id});
        }
      }
    }
  }

  // Druckerwerte gehoeren zum Drucker: Der Prozess, dessen Profil zum Drucker gehoert, gibt sie zuerst ab.
  // Andere Prozesse behalten nur Abweichungen davon. Die wirksamen Werte bleiben gleich.
  const own = proc => state.printers.some(p => p.id === proc.profile_id);
  const ordered = [...(state.processes || [])].sort((a, b) => own(b) - own(a));
  const claimed = new Set();
  for (const proc of ordered) {
    if (proc.values) continue;
    const old = resolveOld(proc);
    proc.printer_id ??= own(proc) ? proc.profile_id : state.active_printer_id;
    const printer = state.printers.find(p => p.id === proc.printer_id);
    const hardware = pick(old, byKey, ['printer']);
    if (printer && !claimed.has(printer.id)) {
      Object.assign(printer.settings, clone(hardware));
      claimed.add(printer.id);
    }
    const kept = {...clone(old)};
    for (const [key, value] of Object.entries(hardware)) {
      if (printer && JSON.stringify(printer.settings[key]) === JSON.stringify(value)) delete kept[key];
    }
    proc.values = {...pick(base, byKey, ['print', 'filament']), ...kept};
    proc.origins = {};
    for (const key of Object.keys(kept)) proc.origins[key] = 'Übernommen';
    // Ohne eigene Auswahl galt im alten System die Vorauswahl der Kategorie.
    const bundle = (state.profiles || []).find(b => b.manifest.profile_id === proc.profile_id);
    const chosen = Object.fromEntries((bundle?.profile.categories || []).map(cat => [cat.id, proc.selections?.[cat.id] || cat.selected]).filter(([, opt]) => opt));
    for (const [catId, optId] of Object.entries(chosen)) {
      const hit = converted.get(`${proc.profile_id}|${catId}|${optId}`);
      if (!hit) continue;
      if (hit.kind === 'material') proc.material_id = hit.id;
      else if (hit.kind === 'quality') proc.quality_id = hit.id;
      else proc[`${hit.kind}_id`] = hit.id;
    }
    done.push(`Prozess „${proc.name}“: eigene vollständige Werte`);
  }
  state.profile_schema = SCHEMA;
  return done;
}

// Zuweisung: Jede Einstellung gehoert hoechstens einer Auto-Konfiguration.
// Auswaehlen setzt genau diese Einstellungen, Speichern (💾) uebernimmt genau diese aus dem Prozess.

export const BUILTIN_AUTO = ['nozzle', 'material', 'quality'];
export const AUTO = {nozzle: 'Düsendurchmesser', material: 'Material', quality: 'Schichthöhe', extras: 'Ergänzungen', change: 'Prozessänderung'};

/** Sichtbare Auto-Konfigurationen in ihrer Reihenfolge: [{id, name}]. Eigene Kategorien haben Optionen in state.presets. */
export function autoCategories(state) {
  const list = [...(state.auto_categories || Object.keys(AUTO).map(id => ({id})))];
  // „Düsendurchmesser“, „Material“ und „Schichthöhe“ gehören fest dazu; fehlen sie (versehentlich gelöscht), kommen sie an ihren Platz zurück
  BUILTIN_AUTO.forEach((id, i) => { if (!list.some(c => c.id === id)) list.splice(Math.min(i, list.length), 0, {id}); });
  // Die Düse steht immer unmittelbar vor dem Material.
  const [nozzle] = list.splice(list.findIndex(c => c.id === 'nozzle'), 1);
  list.splice(list.findIndex(c => c.id === 'material'), 0, nozzle);
  return list.map(c => ({id: c.id, name: c.name || state.auto_labels?.[c.id] || AUTO[c.id] || c.id}));
}
/**
 * Auto-Konfiguration „Düsendurchmesser“: Optionen 0,25 … 1 mm, steuert nur `nozzle_diameter` (Linienbreite folgt automatisch, Schichthöhen
 * wählt die Auto-Konfiguration „Schichthöhe“). Einmalig angelegt, nichts Vorhandenes wird verändert; eigene Zuweisung von nozzle_diameter bleibt.
 */
export const NOZZLE_SIZES = [0.25, 0.4, 0.5, 0.6, 0.8, 1];
export function ensureNozzleAuto(state) {
  state.presets ??= [];
  // Einmal angelegt; danach nur wiederhergestellt, wenn keine Düse mehr da ist oder die Zuweisung fehlt (früher war die Kategorie löschbar).
  const empty = !state.presets.some(p => p.kind === 'nozzle');
  if (state.nozzle_scheme >= 1 && !empty && state.auto_keys?.nozzle_diameter === 'nozzle') return false;
  state.auto_categories = autoCategories(state).map(c => ({id: c.id, name: c.name}));
  state.auto_keys = {...(state.auto_keys || {}), nozzle_diameter: 'nozzle'};
  if (!(state.nozzle_scheme >= 1) || empty) for (const size of NOZZLE_SIZES) {
    if (state.presets.some(p => p.kind === 'nozzle' && Number(p.values?.nozzle_diameter) === size)) continue;
    state.presets.push(nozzlePreset(size, `nozzle-${Math.round(size * 100)}`, true));
  }
  state.nozzle_scheme = 1;
  return true;
}
const nozzlePreset = (size, id, generated, extra = {}) => ({id, kind: 'nozzle', name: `${String(size).replace('.', ',')} mm`, values: {...extra, nozzle_diameter: size}, ...(generated ? {generated: true} : {})});
/** Eigene Düsengröße anlegen (Eingabe wie „0,3“); eine vorhandene Größe wird nicht doppelt angelegt. */
export function addNozzleSize(state, text, extra = {}) {
  const raw = String(text ?? '').trim().replace(/\s*mm$/i, '').replace(',', '.');
  const size = /^\d*\.?\d+$/.test(raw) ? Math.round(Number(raw) * 1000) / 1000 : NaN;
  if (!(size >= 0.05 && size <= 5)) return {error: 'Bitte eine Düsengröße zwischen 0,05 und 5 mm eingeben, z. B. 0,3.'};
  state.presets ??= [];
  const same = state.presets.find(p => p.kind === 'nozzle' && Number(p.values?.nozzle_diameter) === size);
  if (same) return {option: same, existed: true};
  let id = `nozzle-${Math.round(size * 100)}`;
  while (state.presets.some(p => p.id === id)) id += 'x';
  // Eigene ID außerhalb des Musters ist erlaubt: die Größe kommt aus den Werten der Option.
  const option = nozzlePreset(size, id, false, extra);
  const larger = state.presets.findIndex(p => p.kind === 'nozzle' && Number(p.values?.nozzle_diameter) > size);
  state.presets.splice(larger < 0 ? state.presets.length : larger, 0, option);
  return {option, existed: false};
}

export const QUALITY_KEYS = ['layer_height', 'first_layer_height', 'perimeters', 'top_solid_layers', 'bottom_solid_layers',
  'top_solid_min_thickness', 'bottom_solid_min_thickness', 'perimeter_speed', 'external_perimeter_speed', 'infill_speed', 'solid_infill_speed',
  'top_solid_infill_speed', 'travel_speed', 'first_layer_speed', 'small_perimeter_speed', 'gap_fill_speed', 'bridge_speed'];
/** Materialabhaengige Prozesswerte (Einzug), zusaetzlich zu allen Filamentwerten. */
export const MATERIAL_KEYS = ['retract_length', 'retract_speed', 'deretract_speed', 'retract_restart_extra'];
/** Ergaenzungen: Skirt/Brim und Raft. */
const EXTRAS_KEY = /^(brim_|skirt|min_skirt_length|raft_)/;

/** Ohne eigene Zuweisung: wie bisher (Voreinstellungen, Qualitaeten, Filamentwerte, uebernommene Materialwerte). */
export function defaultCategory(key, byKey, state) {
  // Feste, sinnvolle Standard-Zuordnung. Was ein importiertes Profil zufaellig enthaelt, bestimmt sie nicht.
  void state;
  if (byKey.get(key)?.box === 'filament' || MATERIAL_KEYS.includes(key)) return 'material';
  if (QUALITY_KEYS.includes(key)) return 'quality';
  if (EXTRAS_KEY.test(key)) return 'extras';
  return '';
}

export function categoryOf(key, byKey, state) {
  const own = state.auto_keys?.[key];
  const found = own !== undefined ? own : defaultCategory(key, byKey, state);
  // Eine geloeschte oder ausgeblendete Kategorie steuert nichts mehr.
  return found && !autoCategories(state).some(c => c.id === found) ? '' : found;
}

/** Alle Einstellungen einer Auto-Konfiguration. */
export function controlled(category, keys, byKey, state) {
  return new Set(keys.filter(key => categoryOf(key, byKey, state) === category));
}

/** Werte einer Option aus dem Prozess (nur die zugewiesenen Einstellungen). */
export function valuesFrom(proc, controls) {
  return Object.fromEntries([...controls].filter(k => Object.hasOwn(proc.values, k)).map(k => [k, clone(proc.values[k])]));
}

/** Option anwenden: nur zugewiesene Einstellungen, die die Option kennt. */
export function applyControlled(proc, values, controls, origin) {
  const keys = Object.keys(values || {}).filter(k => controls.has(k));
  for (const key of keys) proc.values[key] = clone(values[key]);
  mark(proc, keys, origin);
  return keys;
}

/**
 * Auto-Konfig-Offset: Ist in einer Auto-Konfiguration eine bestimmte Option gewaehlt, wird ein Zahlenwert verschoben
 * (z. B. Schichthoehe 0,10 mm aktiv: Duesentemperatur +5). Gilt beim Slicen, der eingestellte Wert bleibt unveraendert.
 */
export function shift(value, delta) {
  if (Array.isArray(value)) return value.map(v => shift(v, delta));
  if (value && typeof value === 'object' && 'value' in value) return {...value, value: shift(value.value, delta)};
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^[-+]?\d+([.,]\d+)?$/.test(value.trim()) ? Number(value.replace(',', '.')) : NaN;
  return Number.isFinite(n) ? Math.round((n + delta) * 10000) / 10000 : value;
}
/** Eine Regel hat mehrere Parameter (`items`); aeltere Regeln mit einem Parameter (`key`, `delta`) gelten weiter. */
// `enabled` fehlt in aelteren Regeln = aktiv. Deaktivierte Regeln/Parameter zaehlen als 0, ihre Werte bleiben gespeichert.
// Erweiterung für düsenabhängige Regeln: jeder Parameter hat einen Modus (mode: 'delta' = Abweichung, Standard wie bisher; 'factor' = Faktor;
// 'fixed' = fester Ersatzwert; delta ist der jeweilige Betrag) und optional einen Gültigkeitsbereich (scope: printer, material, layerMin, layerMax).
// Je Parameter gilt nur die spezifischste passende Regel (Ausnahmen ersetzen die Standardregel); alles wird erst beim Slicen aus den unveränderten Werten berechnet.
export const OFFSET_MODES = ['delta', 'factor', 'fixed'];
export const modeOf = it => (OFFSET_MODES.includes(it?.mode) ? it.mode : 'delta');
const itemActive = it => it.key && it.enabled !== false && (modeOf(it) === 'delta' ? Number(it.delta) : modeOf(it) === 'factor' ? Number(it.delta) > 0 && Number(it.delta) !== 1 : String(it.delta ?? '').trim() !== '');
export const offsetItems = o => (o.enabled === false ? [] : (o.items || [{key: o.key, delta: o.delta}]).filter(itemActive));
export const scopeSize = scope => ['printer', 'material'].filter(k => scope?.[k]).length + (Number(scope?.layerMin) > 0 || Number(scope?.layerMax) > 0 ? 1 : 0);
/** Gilt der Gültigkeitsbereich für diesen Prozess (Drucker, Material, Schichthöhe)? */
export function scopeMatches(scope, proc, values) {
  if (!scope) return true;
  if (scope.printer && proc?.printer_id !== scope.printer) return false;
  if (scope.material && proc?.material_id !== scope.material) return false;
  const layer = Number(String(Array.isArray(values?.layer_height) ? values.layer_height[0] : values?.layer_height).replace(',', '.'));
  if (Number(scope.layerMin) > 0 && !(layer >= Number(scope.layerMin) - 1e-9)) return false;
  if (Number(scope.layerMax) > 0 && !(layer <= Number(scope.layerMax) + 1e-9)) return false;
  return true;
}
/** Düsendurchmesser des Prozesses (erster Extruder). */
export const nozzleOf = values => Number(String(Array.isArray(values?.nozzle_diameter) ? values.nozzle_diameter[0] : values?.nozzle_diameter).split(/[;,]/)[0].replace(',', '.'));
/** Düsengröße einer Option der Auto-Konfiguration „Düsendurchmesser“ (resolve liefert sie, sonst aus der Kennung nozzle-40). */
export function optionNozzle(optionId, resolve = null) {
  const own = Number(resolve?.(optionId));
  if (own > 0) return own;
  const m = /^nozzle-(\d+)$/.exec(optionId || '');
  return m ? Number(m[1]) / 100 : null;
}
/**
 * Vorbelegung der Standard-Temperaturoffsets (immer deaktiviert): die kleinste Schichthoehe beginnt bei -2 °C,
 * jede groessere Option bekommt 2 °C mehr (-2, 0, +2, +4 …). Nur ein Startwert, der Nutzer kann ihn aendern.
 */
export function defaultOffset(cat, options, optionId, key) {
  if (cat !== 'quality' || !DEFAULT_QUALITY_ITEMS.some(d => d.key === key)) return 0;
  const height = o => {
    const raw = o.values?.layer_height;
    const v = Array.isArray(raw) ? raw[0] : raw;
    return parseFloat(String(v?.value ?? v ?? '').replace(',', '.'));
  };
  // Gleiche Schichthoehen (z. B. Import-Kopien) zaehlen als eine Stufe.
  const heights = [...new Set(options.map(height).filter(h => h > 0))].sort((a, b) => a - b);
  const mine = height(options.find(o => o.id === optionId) || {});
  const i = heights.indexOf(mine);
  return i < 0 ? 0 : -2 + 2 * i;
}
/** Standardparameter jeder Schichthoehen-Option (immer sichtbar, solange nicht angelegt: deaktiviert, Offset 0). */
export const DEFAULT_QUALITY_ITEMS = [
  {key: 'first_layer_temperature', label: 'Düsentemperatur – erste Schicht'},
  {key: 'temperature', label: 'Düsentemperatur – ab Schicht 2'},
];
export function activeOffsets(proc, offsets = [], values = null, resolve = null) {
  // Düsen-Regeln gelten für die tatsächliche Düse des Prozesses (nicht nur für die gewählte Option), alle anderen wie bisher für die gewählte Option.
  const size = values ? nozzleOf(values) : NaN;
  return offsets.filter(o => o.cat && o.option && (o.cat === 'nozzle' && Number.isFinite(size) ? Math.abs((optionNozzle(o.option, resolve) ?? -1) - size) < 1e-6 : proc?.[`${o.cat}_id`] === o.option));
}
/**
 * Automatische Linienbreite (Standard: an): alle Extrusionsbreiten = Prozent der Düse (Standard 120 %, Prusa bezieht % auf den Düsendurchmesser).
 * `simpliy.auto_width` = {enabled:false} schaltet ab (dann gelten die Einzelwerte); {percent} ändert den Faktor. Gilt nur beim Slicen.
 */
export const AUTO_WIDTH_KEYS = ['extrusion_width', 'first_layer_extrusion_width', 'perimeter_extrusion_width', 'external_perimeter_extrusion_width',
  'infill_extrusion_width', 'solid_infill_extrusion_width', 'top_infill_extrusion_width', 'support_material_extrusion_width'];
export const AUTO_WIDTH_PERCENT = 120;
/** Einstellungen der automatischen Linienbreite: `simpliy.auto_width` (an/aus, Standard an) und `simpliy.auto_width_percent`. */
export const AUTO_WIDTH_SPECS = [
  {key: 'simpliy.auto_width', box: 'simpliy', type: 'Bool', default: true, label: 'Linienbreite automatisch', unit: '', tip: 'Alle Extrusionsbreiten werden beim Slicen aus dem Düsendurchmesser berechnet (Faktor unten). Ausschalten: die einzelnen Breiten gelten.'},
  {key: 'simpliy.auto_width_percent', box: 'simpliy', type: 'Float', default: AUTO_WIDTH_PERCENT, label: 'Faktor (% der Düse)', unit: '%', min: 50, max: 300, tip: 'Breite in Prozent des Düsendurchmessers, z. B. 120 % bei 0,4 mm = 0,48 mm.'},
];
/**
 * Coasting (experimentell, standardmäßig aus): Einstellungen als eigene Simpliy-Werte (gehen nicht an die Engine); die Umsetzung ist eine
 * G-Code-Nachbearbeitung in Rust (src-tauri/src/coasting.rs), weil die Prusa-Engine kein Coasting kennt.
 */
export const COASTING_SPECS = [
  {key: 'simpliy.coasting', box: 'simpliy', type: 'Bool', default: false, label: 'Coasting verwenden (experimentell)', unit: '', tip: 'Die letzten Millimeter einer Extrusionsbahn werden ohne Vorschub gefahren. Experimentell, standardmäßig aus; erst mit einem Probedruck beurteilen. Braucht relative Extrusion (M83); Bahnen mit Bögen bleiben unverändert.'},
  {key: 'simpliy.coasting_distance', box: 'simpliy', type: 'Float', default: 0.2, label: 'Coasting-Strecke', unit: 'mm', min: 0.05, max: 3, tip: 'Länge am Bahnende, die ohne Vorschub gefahren wird.'},
  {key: 'simpliy.coasting_min_length', box: 'simpliy', type: 'Float', default: 2, label: 'Mindestlänge der Bahn', unit: 'mm', min: 0.5, max: 100, tip: 'Kürzere Bahnen bleiben unverändert (mindestens das Doppelte der Coasting-Strecke).'},
  {key: 'simpliy.coasting_external', box: 'simpliy', type: 'Bool', default: true, label: 'Außenwände', unit: '', tip: 'Coasting an Außenwänden (External perimeter).'},
  {key: 'simpliy.coasting_internal', box: 'simpliy', type: 'Bool', default: true, label: 'Innenwände', unit: '', tip: 'Coasting an Innenwänden (Perimeter).'},
  {key: 'simpliy.coasting_infill', box: 'simpliy', type: 'Bool', default: false, label: 'Füllung', unit: '', tip: 'Coasting an Füllung und massiven Flächen.'},
];
const off = v => [false, 0, '0', 'false'].includes(v);
/** Coasting-Auftrag für den G-Code (Rust). Ohne gesetzten Schalter: aus. */
export function coastingOf(values) {
  const on = [true, 1, '1', 'true'].includes(values?.['simpliy.coasting']);
  const num = (key, fallback) => { const n = Number(String(values?.[key]).replace(',', '.')); return n > 0 ? n : fallback; };
  const roles = [];
  if (values?.['simpliy.coasting_external'] === undefined || !off(values['simpliy.coasting_external'])) roles.push('External perimeter');
  if (values?.['simpliy.coasting_internal'] === undefined || !off(values['simpliy.coasting_internal'])) roles.push('Perimeter');
  if ([true, 1, '1', 'true'].includes(values?.['simpliy.coasting_infill'])) roles.push('Internal infill', 'Solid infill', 'Top solid infill');
  return {enabled: on, distance: num('simpliy.coasting_distance', 0.2), minLength: num('simpliy.coasting_min_length', 2), roles};
}
export function autoWidth(values) {
  const on = values?.['simpliy.auto_width'];
  const percent = Number(values?.['simpliy.auto_width_percent']);
  return {enabled: ![false, 0, '0', 'false'].includes(on), percent: percent > 0 ? percent : AUTO_WIDTH_PERCENT};
}
export function withAutoWidth(values) {
  const {enabled, percent} = autoWidth(values);
  const out = {...values};
  if (!enabled) return out;
  for (const key of AUTO_WIDTH_KEYS) out[key] = `${percent}%`;
  return out;
}

/** Wirksame Regeln je Parameter: nur die spezifischste Gruppe (Ausnahmen vor Standardregeln). Rückgabe: Map key -> [{mode, amount}]. */
export function effectiveRules(proc, offsets, values, resolve = null) {
  const found = new Map();
  for (const rule of activeOffsets(proc, offsets, values, resolve)) {
    for (const it of offsetItems(rule)) {
      const scope = it.scope || rule.scope;
      if (!scopeMatches(scope, proc, values)) continue;
      const size = scopeSize(scope);
      const best = found.get(it.key);
      if (!best || size > best.size) found.set(it.key, {size, list: [{mode: modeOf(it), amount: it.delta}]});
      else if (size === best.size) best.list.push({mode: modeOf(it), amount: it.delta});
    }
  }
  return new Map([...found].map(([key, v]) => [key, v.list]));
}
/** Wert mit Faktor multiplizieren (Zahl, Liste, {value}); Nicht-Zahlen bleiben. */
export function scale(value, factor) {
  if (Array.isArray(value)) return value.map(v => scale(v, factor));
  if (value && typeof value === 'object' && 'value' in value) return {...value, value: scale(value.value, factor)};
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^[-+]?\d+([.,]\d+)?$/.test(value.trim()) ? Number(value.replace(',', '.')) : NaN;
  return Number.isFinite(n) ? Math.round(n * factor * 10000) / 10000 : value;
}
function fixedLike(old, amount) {
  const text = String(amount).trim().replace(',', '.');
  const n = Number(text);
  if (Array.isArray(old)) return old.map(v => fixedLike(v, amount));
  if (old && typeof old === 'object' && 'value' in old) return {...old, value: Number.isFinite(n) ? n : old.value};
  return typeof old === 'number' ? (Number.isFinite(n) ? n : old) : (Number.isFinite(n) && /^[-+]?\d+([.,]\d+)?$/.test(String(old).trim()) ? String(n) : text);
}

/** Grenzen, die nur mit tatsächlicher Wirkung gedruckt werden dürfen: eine Regel darauf, die nicht wirkt, sperrt das Slicen. */
export const SAFETY_RULE_KEYS = new Set(['filament_max_volumetric_speed', 'max_volumetric_speed', 'max_print_speed', 'temperature', 'first_layer_temperature', 'bed_temperature', 'first_layer_bed_temperature']);
const numeric = v => (Array.isArray(v) ? v.length > 0 && v.every(numeric) : v && typeof v === 'object' && 'value' in v ? numeric(v.value) : typeof v === 'number' ? Number.isFinite(v) : typeof v === 'string' && /^[-+]?\d+([.,]\d+)?$/.test(v.trim()));
/**
 * Grundwert eines Parameters, auf den eine Regel wirkt: der Prozesswert, sonst der Grundwert der Engine-Konfiguration (`defaults(key)`).
 * Fehlt beides, kann die Regel nicht wirken.
 */
function ruleBase(out, key, defaults) {
  if (key in out) return {found: true, value: out[key]};
  const value = typeof defaults === 'function' ? defaults(key) : undefined;
  return value === undefined || value === null ? {found: false} : {found: true, value: structuredClone(value)};
}
/**
 * Regeln, die beim Slicen nicht wirken können: Parameter unbekannt oder Faktor/Abweichung auf einen Wert, der keine Zahl ist.
 * Rückgabe: [{key, mode, reason, safety}] – `safety`: Sicherheitsgrenze, dann darf nicht gesliced werden.
 */
export function unappliedRules(values, proc, offsets = [], resolve = null, defaults = null) {
  const out = withAutoWidth(values || {}), found = [];
  for (const [key, list] of effectiveRules(proc, offsets, values || {}, resolve)) {
    const base = ruleBase(out, key, defaults);
    for (const r of list) {
      let reason = '';
      if (!base.found) reason = 'Parameter ist im Prozess und in der Engine-Konfiguration nicht vorhanden';
      else if (r.mode === 'fixed' && !Number.isFinite(Number(String(r.amount).trim().replace(',', '.'))) && numeric(base.value)) reason = `Ersatzwert „${r.amount}“ ist keine Zahl`;
      else if (r.mode !== 'fixed' && !numeric(base.value)) reason = `Wert „${Array.isArray(base.value) ? base.value.join(',') : base.value}“ ist keine Zahl, ${r.mode === 'factor' ? 'Faktor' : 'Abweichung'} nicht anwendbar`;
      if (reason) found.push({key, mode: r.mode, reason, safety: SAFETY_RULE_KEYS.has(key)});
    }
  }
  return found;
}
/** Meldungstext zu `unappliedRules`. */
export function unappliedText(list, processName = '') {
  if (!list.length) return '';
  const head = list.some(x => x.safety) ? 'Sicherheitsgrenze aus einer Auto-Konfigurationsregel wirkt nicht; Slicen gesperrt' : 'Auto-Konfigurationsregeln ohne Wirkung';
  return `${head}${processName ? ` (Prozess „${processName}“)` : ''}: ${list.map(x => `${x.key} (${x.mode === 'fixed' ? 'Ersatzwert' : x.mode === 'factor' ? 'Faktor' : 'Abweichung'}): ${x.reason}`).join('; ')}.`;
}

export function withOffsets(values, proc, offsets = [], colors = null, resolve = null, defaults = null) {
  const out = withAutoWidth(values);
  // Je Parameter: erst Ersatzwert, dann Faktor, dann alle Abweichungen addieren (Auto-Konfig + Farbe), einmal runden und auf den Prusa-Bereich begrenzen.
  // Fehlt der Parameter im Prozess, wirkt die Regel auf den Grundwert der Engine-Konfiguration; fehlt auch der, meldet unappliedRules sie.
  const total = new Map();
  for (const [key, list] of effectiveRules(proc, offsets, values, resolve)) {
    const base = ruleBase(out, key, defaults);
    if (!base.found) continue;
    out[key] = base.value;
    for (const r of list.filter(r => r.mode === 'fixed')) out[key] = fixedLike(out[key], r.amount);
    for (const r of list.filter(r => r.mode === 'factor')) out[key] = scale(out[key], Number(r.amount));
    const delta = list.filter(r => r.mode === 'delta').reduce((sum, r) => sum + Number(r.amount), 0);
    if (delta) total.set(key, delta);
  }
  const color = colors && activeColor(proc, colors.list);
  if (color) for (const [key, delta] of colorOffsetItems(color)) total.set(key, (total.get(key) || 0) + delta);
  for (const [key, delta] of total) {
    if (!delta) continue;
    if (!(key in out)) { const base = ruleBase(out, key, defaults); if (!base.found) continue; out[key] = base.value; }
    out[key] = colors?.byKey ? shiftClamped(out[key], delta, colors.byKey.get(key)) : shift(out[key], delta);
  }
  if (color && /^#[0-9a-f]{6}$/i.test(color.colour || '')) out.filament_colour = color.colour;
  return out;
}

// ---- Farben eines Materials: Farb-Offsets -------------------------------------------------------------------------
// Farben gehoeren zum Material (`material.colors`), der Prozess waehlt hoechstens eine (`proc.color_id`, leer = keine Farbe).
// Offsets sind absolute Aenderungen: bei Prozentwerten (Luefter) Prozentpunkte, sonst in der Einheit des Parameters.
export const COLOR_KEYS = [
  ['Temperaturen', ['temperature', 'first_layer_temperature', 'bed_temperature', 'first_layer_bed_temperature']],
  ['Extrusion', ['extrusion_multiplier', 'filament_max_volumetric_speed', 'pressure_advance_value']],
  ['Kühlung', ['min_fan_speed', 'max_fan_speed', 'bridge_fan_speed', 'overhang_fan_speed_0', 'overhang_fan_speed_1', 'overhang_fan_speed_2', 'overhang_fan_speed_3',
    'disable_fan_first_layers', 'full_fan_speed_layer', 'fan_below_layer_time', 'slowdown_below_layer_time', 'min_print_speed']],
];
export const activeColor = (proc, colors = []) => (proc?.color_id ? colors.find(c => c.id === proc.color_id) || null : null);
export const colorOffsetItems = color => Object.entries(color?.offsets || {}).map(([k, d]) => [k, Number(d)]).filter(([, d]) => d);
export const colorOffsetMap = color => new Map(colorOffsetItems(color));
export function makeColor({name = 'Neue Farbe', colour = '#e53935', taken = []} = {}) {
  return {id: newId('color', taken), name, colour, offsets: {}};
}
/** Wie `shift`, begrenzt aber auf den gueltigen Bereich der Engine (min/max der Einstellung). */
export function shiftClamped(value, delta, spec) {
  const out = shift(value, delta);
  const clamp = v => (typeof v === 'number' ? Math.min(spec?.max ?? Infinity, Math.max(spec?.min ?? -Infinity, spec?.type === 'Int' ? Math.round(v) : v)) : v);
  return Array.isArray(out) ? out.map(clamp) : clamp(out);
}
/** Lesbare Darstellung der Farbe als Text: Farbe plus Kontur bei sehr hellen oder dunklen Farben. */
export function colorTextStyle(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return '';
  const [r, g, b] = [m[1], m[2], m[3]].map(x => parseInt(x, 16));
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const outline = lum > 0.7 ? '#000' : lum < 0.25 ? '#fff' : '';
  return `color:${hex};${outline ? `text-shadow:-1px 0 ${outline},1px 0 ${outline},0 -1px ${outline},0 1px ${outline};` : ''}`;
}

/** Reihenfolge einer Liste aendern (Option nach oben oder unten). */
export function move(list, id, step) {
  const i = list.findIndex(x => x.id === id), j = i + step;
  if (i < 0 || j < 0 || j >= list.length) return false;
  [list[i], list[j]] = [list[j], list[i]];
  return true;
}

// ---- Konfiguration exportieren / aus G-Code zurueckholen ---------------------------------------------------------

export const CONFIG_FORMAT = 'SimpliyConfig';
const GCODE_MARK = '; G-Code generated by Simpliy Slicing';
const GCODE_BEGIN = '; simpliy_config_begin';
const GCODE_LINE = '; simpliy_config = ';
const GCODE_END = '; simpliy_config_end';

/** Paket mit Prozess, Drucker, Material und Auto-Konfig-Offsets (jeder Teil optional). */
export function configBundle({proc = null, printer = null, material = null, auto = [], offsets = [], color = null, app = '', withOrigins = true} = {}) {
  const process = proc ? {name: proc.name, data: storedProcess(proc)} : null;
  if (process && !withOrigins) delete process.data.origins;
  return {
    format: CONFIG_FORMAT, version: 2, app, created: new Date().toISOString(),
    // `auto`: je Auto-Konfiguration nur die verwendete Option samt ihren Parametern (nicht die ganze Liste).
    process, printer: clone(printer) || null, material: clone(material) || null, auto: clone(auto) || [], auto_offsets: clone(offsets) || [],
    // Gewaehlte Farbe des Materials samt Farb-Offsets (nur diese eine Farbe).
    ...(color ? {color: clone(color)} : {}),
  };
}

const stable = value => JSON.stringify(value, (key, x) =>
  (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
export const sameValues = (a, b) => stable(a ?? {}) === stable(b ?? {});

/**
 * Option einer Auto-Konfiguration uebernehmen, ohne Vorhandenes zu veraendern.
 * Gleicher Name und gleiche Werte: die vorhandene Option wird verwendet. Sonst wird eine neue Option angelegt
 * (bei gleichem Namen mit dem Zusatz „(Import)“). `valuesOf(option)` liefert die Werte der Option.
 * @returns {{option, status: 'same'|'new'|'copy', added: object|null}}
 */
export function adoptOption(list, option, valuesOf) {
  const mine = valuesOf(option);
  const same = list.find(o => o.name === option.name && sameValues(valuesOf(o), mine));
  if (same) return {option: same, status: 'same', added: null};
  let name = option.name;
  if (list.some(o => o.name === name)) {
    name = `${option.name} (Import)`;
    const twin = list.find(o => o.name === name && sameValues(valuesOf(o), mine));
    if (twin) return {option: twin, status: 'same', added: null};
    for (let n = 2; list.some(o => o.name === name); n++) name = `${option.name} (Import ${n})`;
  }
  const added = {...clone(option), id: newId('import', list.map(o => o.id)), name};
  delete added.generated;
  return {option: added, status: name === option.name ? 'new' : 'copy', added};
}

export function readConfig(object) {
  if (!object || object.format !== CONFIG_FORMAT) throw new Error('Das ist keine Simpliy-Konfiguration.');
  if (Number(object.version) > 2) throw new Error('Diese Konfiguration stammt aus einer neueren Simpliy-Version.');
  if (!object.process && !object.printer && !object.material && !(object.auto || []).length) throw new Error('Die Konfiguration enthält nichts zum Übernehmen.');
  return object;
}

const toBase64 = text => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
const fromBase64 = text => new TextDecoder().decode(Uint8Array.from(atob(text), c => c.charCodeAt(0)));

/** Zeilen fuer den G-Code-Kopf: die genauen Werte, kurze Kommentarzeilen (Firmware-sicher). */
export function gcodeConfigLines(bundle) {
  const payload = toBase64(JSON.stringify(bundle));
  const lines = [`${GCODE_BEGIN} ${bundle.version}`];
  if (bundle.color) {
    // Lesbar im Kopf; massgeblich bleibt das genaue Paket darunter.
    const offs = Object.entries(bundle.color.offsets || {}).map(([k, d]) => `${k}=${d > 0 ? '+' : ''}${d}`).join(' ');
    lines.push(`; simpliy_color = ${String(bundle.color.name).replace(/[\r\n]/g, ' ')} ${bundle.color.colour} ${offs || '(keine Offsets)'}`.slice(0, 380));
  }
  for (let i = 0; i < payload.length; i += 160) lines.push(GCODE_LINE + payload.slice(i, i + 160));
  lines.push(GCODE_END);
  return lines;
}

/**
 * Konfiguration aus Simpliy-G-Code lesen. Nur Simpliy-G-Code wird akzeptiert (sonst null).
 * `exact`: genaues Paket aus dem G-Code; `summary`: nur die Einstellungsuebersicht (aeltere Dateien, Werte als Text).
 */
export function readGcodeConfig(text) {
  const lines = String(text).split(/\r?\n/);
  if (!lines[0]?.startsWith(GCODE_MARK)) return null;
  const info = {app: lines[0].slice(GCODE_MARK.length).replace(/^\s*Version\s*/i, '').trim(), when: (lines[1] || '').replace(/^;\s*/, '')};
  const at = lines.findIndex(l => l.startsWith(GCODE_BEGIN));
  if (at >= 0) {
    const end = lines.findIndex((l, i) => i > at && l.startsWith(GCODE_END));
    if (end < 0) throw new Error('Die gespeicherte Konfiguration im G-Code ist unvollständig.');
    const payload = lines.slice(at + 1, end).filter(l => l.startsWith(GCODE_LINE)).map(l => l.slice(GCODE_LINE.length).trim()).join('');
    try { return {kind: 'exact', info, bundle: readConfig(JSON.parse(fromBase64(payload)))}; }
    catch (error) { throw new Error(`Die gespeicherte Konfiguration im G-Code ist beschädigt: ${error.message}`); }
  }
  const start = lines.findIndex(l => l.trim() === '; Settings Summary');
  if (start < 0) return null;
  const entries = [];
  for (let i = start + 1; i < lines.length && lines[i].startsWith(';   '); i++) {
    const row = lines[i].slice(4), comma = row.indexOf(',');
    if (comma > 0) entries.push([row.slice(0, comma), row.slice(comma + 1).split('\\n').join('\n')]);
  }
  return {kind: 'summary', info, entries};
}
