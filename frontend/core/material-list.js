// Materialliste: Herstellerangaben, Farbe und Art eines Materials, und das Speichern eines Prozess-Materials in die Liste.
// Reine Logik ohne Oberfläche; `state` und `byKey` werden übergeben.
import {makeMaterial, pick} from './profiles.js';
import {MANUFACTURERS} from './material-lists.js';

/** Text eines Wertes der Engine (Zeichenkette oder Liste mit einem Eintrag). */
export const text = value => String(Array.isArray(value) ? value[0] ?? '' : value ?? '').replace(/^"|"$/g, '').trim();
export const vendorOf = values => text(values?.filament_vendor);
export const typeOf = values => text(values?.filament_type);
export const colourOf = values => (/^#[0-9a-f]{6}$/i.test(text(values?.filament_colour)) ? text(values.filament_colour) : '');

const TYPES = ['PLA', 'PETG', 'PET', 'ABS', 'ASA', 'PC', 'PA', 'TPU', 'TPE', 'FLEX', 'PVA', 'HIPS', 'PP', 'PCTG', 'BVOH', 'PEI', 'PEEK', 'PPS', 'PPA', 'NYLON'];

/**
 * Hersteller aus einem Materialnamen: der Teil vor der Materialart („Prusament PLA @PG“ → Prusament, „Generic PETG“ → Generic).
 * Ohne erkennbare Art oder ohne Vorspann: „Sonstige“.
 */
export function manufacturerFromName(name) {
  const words = String(name || '').replace(/@.*$/, '').trim().split(/\s+/).filter(Boolean);
  const at = words.findIndex(w => TYPES.includes(w.toUpperCase().replace(/[^A-Z]/g, '')));
  const vendor = at > 0 ? words.slice(0, at).join(' ') : '';
  if (vendor) return vendor.replace(/^CR-3D\+$/, 'CR-3D');
  // Bekannter Hersteller irgendwo im Namen („TPu 85 CR3d natur“ → CR-3D)
  const flat = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const known = MANUFACTURERS.filter(m => m !== 'Sonstige' && m !== 'Generic').find(m => flat.includes(m.toLowerCase().replace(/\s*\(.*\)/, '').replace(/[^a-z0-9]/g, '')));
  return known || 'Sonstige';
}

/** Alle Filamentwerte eines Prozesses samt Hersteller, Art und Farbe als Materialangaben. */
export function materialRecord(values, byKey) {
  return {settings: pick(values, byKey, ['filament']), manufacturer: vendorOf(values), type: typeOf(values), colour: colourOf(values)};
}

/** Angaben für ein neues Material aus den Prozesswerten (für `makeMaterial`). */
export const materialExtra = values => ({manufacturer: vendorOf(values), type: typeOf(values), colour: colourOf(values)});

/**
 * Prozess-Material in die Materialliste speichern: vorhandenes Material aktualisieren (`existing`) oder unter `name` neu anlegen.
 * Das Material trägt danach alle Filamentwerte des Prozesses, Hersteller, Art und Farbe.
 * @returns {{material: object, created: boolean}}
 */
export function saveToList({state, values, byKey, existing = null, name = ''}) {
  const record = materialRecord(values, byKey);
  if (existing && existing.source_kind !== 'manufacturer') {
    Object.assign(existing, {manufacturer: record.manufacturer || existing.manufacturer || '', type: record.type || existing.type || '', colour: record.colour || existing.colour || '', settings: record.settings});
    return {material: existing, created: false};
  }
  const material = makeMaterial({name, values, byKey, taken: state.filaments.map(m => m.id), extra: materialExtra(values)});
  state.filaments.push(material);
  return {material, created: true};
}

/** Namen eines Prusa-Filamentprofils ohne Druckerzusatz („Prusament PLA @MK4 0.4“ → „Prusament PLA“). */
export const cleanProfileName = name => String(name || '').replace(/\s*@.*$/, '').trim();

/** Materialart aus dem Namen (erstes Wort, das eine bekannte Art ist), z. B. „PETG-schwarz“ → PETG, „Easy ABS-Sunlu“ → ABS. */
export function typeFromName(name) {
  const alias = {NYLON: 'PA', PET: 'PET'};
  for (const word of String(name || '').split(/[^A-Za-z]+/)) {
    const key = word.toUpperCase();
    if (TYPES.includes(key)) return alias[key] || key;
  }
  return '';
}

/**
 * Materialart eines Materials der Liste. Der Name zählt zuerst, denn übernommene ältere Materialien tragen oft die Vorgabe „PLA“
 * im Artfeld; erst danach kommen die Filamentwerte und das gespeicherte Feld.
 */
export const materialType = material => typeFromName(material?.name) || text(material?.settings?.filament_type) || text(material?.type) || 'Sonstige';
