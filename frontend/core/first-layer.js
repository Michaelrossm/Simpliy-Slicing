// Schichtcode der ersten Schicht. Bambu Studio und Orca rufen before_layer_change_gcode und layer_change_gcode (bei Simpliy:
// before_layer_gcode und layer_gcode) für jede Schicht auf, auch für die erste. Die Prusa-Engine 3.0 ruft beide Felder erst ab der zweiten
// Schicht auf (gemessen: Test layer_num_probe_real_engine). Damit das Herstellerverhalten stimmt, wird der Code der ersten Schicht am Ende
// des Startcodes nachgebildet: mit den Werten der ersten Schicht (layer_num = 0, layer_z = Höhe der ersten Schicht). Die Reihenfolge
// bleibt wie beim Hersteller (erst before_layer, dann layer). Die Originalfelder bleiben unverändert und laufen ab Schicht 2 wie bisher.
// Die Nachbildung wird vor dem Auflösen der Markierungen und vor den Herstellerregeln angewendet, sie nutzt also dieselben Wege.
//
// Grenze: Die Engine führt den Startcode vor dem Wechsel zur ersten Schicht aus. Der nachgebildete layer_gcode läuft deshalb vor
// statt nach der Z-Bewegung der ersten Schicht. Die Zählung (layer_num) und die Werte stimmen.

/** Felder, die der Hersteller auch für die erste Schicht aufruft. */
export const FIRST_LAYER_FIELDS = ['before_layer_gcode', 'layer_gcode'];

const NAME = (name, flags = 'g') => new RegExp(`(?<![A-Za-z0-9_.@:])${name}(?![A-Za-z0-9_])`, flags);

/**
 * Skripttext für die erste Schicht: layer_num → 0, layer_z → first_layer_height (in Ausdrücken { } und als Platzhalter [ ]).
 * Andere Platzhalter bleiben (im Startcode gelten sie wie im Schichtcode, z. B. current_extruder, total_layer_count).
 */
export function firstLayerText(text) {
  const inBlocks = String(text).replace(/\{[^{}]*\}/g, block => block.replace(NAME('layer_num'), '0').replace(NAME('layer_z'), 'first_layer_height'));
  return inBlocks.replace(/\[layer_num\]/g, '0').replace(/\[layer_z\]/g, '[first_layer_height]');
}

/**
 * Nachbildung in die Druckereinstellungen eines Auftrags schreiben.
 * @param {object} config Auftragskonfiguration (configuration.printer_settings)
 * @param {string[]} fields Felder, die nachgebildet werden sollen
 * @returns {string[]} Meldungen
 */
export function emulateFirstLayer(config, fields = FIRST_LAYER_FIELDS) {
  const settings = config?.configuration?.printer_settings;
  if (!settings) return [];
  let block = '';
  for (const field of FIRST_LAYER_FIELDS.filter(f => fields.includes(f))) {
    const text = settings[field];
    if (typeof text !== 'string' || !text.trim()) continue;
    block += `; --- Erste Schicht: ${field} (nachgebildet) ---\n${firstLayerText(text)}${text.endsWith('\n') ? '' : '\n'}`;
  }
  if (block) {
    const start = typeof settings.start_gcode === 'string' ? settings.start_gcode : '';
    settings.start_gcode = `${start}${start && !start.endsWith('\n') ? '\n' : ''}${block}`;
  }
  return [];
}
