// Temperaturprüfung für Materialien in der Einrichtung. Reine Logik.
import {materialType} from './material-list.js';

/** Übliche Bereiche je Materialart: [Düse von, bis, Bett von, bis]. Abweichungen warnen nur. */
const USUAL = {PLA: [180, 240, 0, 70], PETG: [215, 270, 60, 100], ABS: [220, 280, 80, 120], ASA: [230, 280, 80, 120], PA: [235, 300, 60, 120], TPU: [200, 250, 0, 70], PC: [250, 320, 80, 130]};

const number = (...candidates) => {
  for (const value of candidates) {
    const raw = String((Array.isArray(value) ? value[0] : value) ?? '').split(/[;,]/)[0].trim();
    if (raw !== '') return Number(raw);
  }
  return null; // keine Angabe (im Unterschied zu einer unlesbaren: NaN)
};

/** @returns {{name, type, nozzle, firstNozzle, bed, firstBed, errors: string[], warnings: string[]}} */
export function temperatureCheck(material) {
  const s = material.settings || {};
  const nozzle = number(s.temperature, material.temperature), bed = number(s.bed_temperature, material.bed_temperature);
  const firstNozzle = number(s.first_layer_temperature, nozzle), firstBed = number(s.first_layer_bed_temperature, bed);
  const type = String(materialType(material) || '').toUpperCase();
  const errors = [], warnings = [], usual = USUAL[type];
  for (const [label, value, lo, hi, at] of [['Düse', nozzle, 150, 450, 0], ['Düse (erste Schicht)', firstNozzle, 150, 450, 0], ['Heizbett', bed, 0, 160, 2], ['Heizbett (erste Schicht)', firstBed, 0, 160, 2]]) {
    // Ohne Angabe gelten die Werte des Prozesses: warnen. Eine unbrauchbare Angabe sperrt.
    if (value === null) warnings.push(`${label}: keine Temperatur hinterlegt, es gelten die Werte des Prozesses`);
    else if (!(value >= lo && value <= hi)) errors.push(`${label}: ${value} °C liegt nicht zwischen ${lo} und ${hi} °C`);
    else if (usual && (value < usual[at] || value > usual[at + 1])) warnings.push(`${label}: ${value} °C ist für ${type} unüblich (${usual[at]}–${usual[at + 1]} °C)`);
  }
  return {name: material.name, type, nozzle, firstNozzle, bed, firstBed, errors, warnings};
}

/** Standardmaterialien für die Ersteinrichtung: die eigenen Einträge „PLA“ und „PETG“. */
export function starterMaterials(materials = []) {
  return ['PLA', 'PETG'].map(name => materials.find(m => m.name === name && m.source_kind !== 'manufacturer')?.id).filter(Boolean);
}
