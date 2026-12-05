// Prüfung eines Druckauftrags auf auffällige Profilwerte. Reine Logik; die Meldungen warnen nur und sperren nichts.
import {temperatureCheck} from './material-check.js';
import {typeFromName} from './material-list.js';

const first = v => String((Array.isArray(v) ? v[0] : v) ?? '').split(/[;,]/)[0].replace(/^"|"$/g, '').trim();
const same = (a, b) => a === b || (a === 'PA' && b.startsWith('PA')) || b.startsWith(a);

/** Achsen: [Schlüssel, Name, üblicher Höchstwert in mm/s]. */
const AXES = [['machine_max_feedrate_x', 'X', 1500], ['machine_max_feedrate_y', 'Y', 1500], ['machine_max_feedrate_z', 'Z', 100]];

/** @param {{material: object|null, values: object}} p wirksame Werte des Hauptprozesses @returns {string[]} */
export function profileHints({material = null, values}) {
  const out = [];
  const declared = first(values.filament_type).toUpperCase();
  const named = typeFromName(material?.name);
  if (named && declared && !same(named, declared)) out.push(`Warnung: Das Material „${material.name}“ klingt nach ${named}, ist aber als ${declared} eingetragen. Kühlung und Regeln richten sich nach der Art; bitte im Material berichtigen.`);
  const settings = Object.fromEntries(['temperature', 'first_layer_temperature', 'bed_temperature', 'first_layer_bed_temperature'].map(k => [k, values[k]]));
  const check = temperatureCheck({name: material?.name || '', type: declared, settings: {...settings, filament_type: declared}});
  // Fehlende Angaben meldet schon die Materialprüfung der Einrichtung; hier zählen nur vorhandene Werte.
  const found = [...check.errors, ...check.warnings.filter(w => !w.includes('keine Temperatur'))];
  if (found.length) out.push(`Warnung: Temperaturen${material ? ` für „${material.name}“` : ''} prüfen: ${found.join('; ')}.`);
  const fast = AXES.filter(([key, , limit]) => Number(first(values[key])) > limit).map(([key, axis]) => `${axis} ${first(values[key])} mm/s`);
  if (fast.length) {
    const effect = first(values.machine_limits_usage) === 'emit_to_gcode' ? 'Diese Werte werden in den G-Code geschrieben.' : 'Sie beeinflussen die berechnete Druckzeit.';
    out.push(`Warnung: Ungewöhnlich hohes Achs-Höchsttempo im Druckerprofil (${fast.join(', ')}). ${effect} Bitte unter „Drucker“ mit den Daten der Maschine vergleichen.`);
  }
  return out;
}
