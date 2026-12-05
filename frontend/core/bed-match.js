// Eigene oder importierte Prusa-Drucker dem Katalog zuordnen: für die Herstellergrafik der Platte und als Hinweis auf abweichende Bettmaße.
import {bedBox} from './calibration-from-printer.js';

const words = text => String(text || '').toLowerCase().replace(/[_-]+/g, ' ');
// Modellkennungen, längste zuerst, damit „MK3.9S“ nicht als „MK3“ gilt.
const KEY = /(core one indx|core one l|core one|signature oak|mk4s|mk4|mk3\.9s|mk3\.9|mk3\.5s|mk3\.5|mk3s\+?|mk3|mk2\.5s|mk2\.5|mk2s|mini\+?|xl\+?)(?![a-z0-9.])/;
const keysOf = model => words(model).replace(/^prusa /, '').split('&').map(part => part.replace(/\b(mmu\w*|\d+t)\b/g, '').trim());

/** Katalogeintrag eines Prusa-Druckers oder null. Fremde Hersteller werden nie zugeordnet. */
export function prusaEntry(printer, catalog) {
  if (!printer) return null;
  const maker = words(printer.manufacturer);
  const generic = !maker || maker === 'benutzerdefiniert';
  if (!generic && !maker.includes('prusa')) return null;
  const own = printer.catalog_id && catalog.find(e => e.id === printer.catalog_id);
  if (own) return /prusa/i.test(own.maker) ? own : null;
  // Der Name ist genauer als das Modellfeld („MK3S-Reprap“ bei Modell „MK3“).
  for (const text of [printer.name, printer.model]) {
    if (generic && !/prusa|\bmk\d/.test(words(text))) continue;
    const found = KEY.exec(words(text));
    if (!found) continue;
    const key = found[1];
    const list = catalog.filter(e => /prusa/i.test(e.maker) && !/mmu/i.test(e.model));
    const plain = key.replace(/\+$/, '');
    const hit = [key, plain, `${plain}+`].map(k => list.find(e => keysOf(e.model).includes(k))).find(Boolean);
    if (hit) return hit;
  }
  return null;
}

/** Weicht das eingestellte Bett vom Katalogdrucker ab: dessen Maße, sonst null. */
export function bedDifference(entry, values) {
  const box = entry && bedBox(values?.bed_shape);
  if (!box) return null;
  const x = box.maxX - box.minX, y = box.maxY - box.minY, z = Number(values.max_print_height);
  if (Math.abs(x - entry.x) < 0.5 && Math.abs(y - entry.y) < 0.5) return null;
  return {x: entry.x, y: entry.y, z: entry.z, now: [x, y, Number.isFinite(z) ? z : null], model: entry.model};
}

/** Herstellermaße in das Druckerprofil schreiben. */
export function applyBed(printer, size) {
  printer.settings ??= {};
  printer.settings.bed_shape = `0x0, ${size.x}x0, ${size.x}x${size.y}, 0x${size.y}`;
  printer.settings.max_print_height = size.z;
  Object.assign(printer, {bed_x: size.x, bed_y: size.y, bed_z: size.z});
}
