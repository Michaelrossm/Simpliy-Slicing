import {firmwareKind} from './flow-calibration.js';
// Hinweise für den Anwender: Sie sperren nichts, sie nennen nur, was vor dem Druck auffällt oder zu tun ist.

/** Prozess ohne Material des Druckers: gesliced wird trotzdem, mit den Werten im Prozess. */
export function materialWarning({process, printer, materials, values}) {
  if (!process?.values) return '';
  if (process.material_id && materials.some(m => m.id === process.material_id)) return '';
  const first = v => (Array.isArray(v) ? v[0] : v);
  const nozzle = Number(first(values.first_layer_temperature)), bed = Number(first(values.first_layer_bed_temperature));
  return `Warnung: Für den Prozess „${process.name}“${printer ? ` auf „${printer.name}“` : ''} ist kein Material hinterlegt. Gesliced wird mit den Werten im Prozess (erste Schicht: Düse ${Number.isFinite(nozzle) ? nozzle : '?'} °C, Heizbett ${Number.isFinite(bed) ? bed : '?'} °C). Bitte vor dem Druck prüfen.`;
}

/** Ungültige Schichthöhe sofort benennen, nicht erst beim Slicen. */
export function settingProblem(key, value, nozzle) {
  const label = {layer_height: 'Schichthöhe', first_layer_height: 'Erste Schichthöhe'}[key];
  if (!label) return '';
  const text = String(value?.value ?? value).trim().replace(',', '.');
  if (key === 'first_layer_height' && /^\d+(\.\d+)?%$/.test(text) && parseFloat(text) > 0) return '';
  const n = Number(text);
  if (!text || !Number.isFinite(n)) return `${label}: „${text}“ ist keine Zahl.`;
  if (n <= 0) return `${label}: Der Wert muss größer als 0 mm sein.`;
  const limit = Number(Array.isArray(nozzle) ? Math.min(...nozzle) : nozzle);
  return limit > 0 && n > limit + 1e-9 ? `${label}: ${n} mm ist größer als die Düse (${limit} mm).` : '';
}

/** Meldungen „schluessel: Grund“ mit dem Namen aus der Oberfläche. */
export const namedProblem = (text, label) => String(text).replace(/(^|, )([a-z][a-z0-9_]+):/, (all, lead, key) => (label(key) ? `${lead}${label(key)}:` : all));

/** Fläche (mm²) der nach unten zeigenden Dreiecke, steiler als 45° und über dem Bett. */
export function overhangArea(mesh, rows, offset) {
  const [a, b, c] = rows;
  const mirrored = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]) < 0;
  const {vertices: v, indices: f} = mesh;
  const at = i => rows.map((r, k) => r[0] * v[i * 3] + r[1] * v[i * 3 + 1] + r[2] * v[i * 3 + 2] + offset[k]);
  let area = 0;
  for (let t = 0; t + 2 < f.length; t += 3) {
    const p = at(f[t]), q = at(f[t + 1]), s = at(f[t + 2]);
    if (Math.max(p[2], q[2], s[2]) < 0.6) continue;
    const u = q.map((x, k) => x - p[k]), w = s.map((x, k) => x - p[k]);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const length = Math.hypot(...n);
    if (length > 0 && (mirrored ? -n[2] : n[2]) / length < -0.72) area += length / 2;
  }
  return area;
}

export const OVERHANG_AREA = 100;

export function overhangWarning(names) {
  return names.length ? `Hinweis: ${names.join(', ')} ${names.length > 1 ? 'haben' : 'hat'} Überhänge und keine Stützen. Falls nötig: Werkzeug „Stützen“ › „Automatische Stützen erzeugen“ oder das Teil anders ausrichten.` : '';
}

export const BLOCK_ADVICE = 'Abhilfe: Teil etwas anders drehen oder skalieren, im Werkzeug „Stützen“ eine andere Stützart wählen (z. B. Baum) oder die genannte Stelle von Hand ändern, dann neu slicen.';

/** Die Kalibrierdateien gibt es für RepRapFirmware, Marlin und Klipper (Lüfterwert, Pressure Advance und Meldung je Firmware). */
export const calibrationFirmwareWarning = flavor => (firmwareKind(flavor) ? ''
  : `Gesperrt: Dieser Drucker verwendet ${flavor ? `„${flavor}“` : 'keine bekannte Firmware'}. Kalibrierdateien gibt es für RepRapFirmware, Marlin und Klipper. Unter „Drucker verwalten“ die Firmware prüfen.`);

const FILLED = new Set(['hotendTemp', 'bedTemp', 'minX', 'minY', 'maxX', 'maxY', 'extruder0_temperature', 'bed0_temperature', 'build_min_x', 'build_min_y', 'build_max_x', 'build_max_y']);

/**
 * Grund, aus dem keine Kalibrierdatei entstehen darf, oder ''.
 * @param {{printer: boolean, flavor: string, hotend: unknown, bed: unknown, codes: string[]}} p
 */
export function calibrationProblem({printer, flavor, hotend, bed, codes}) {
  if (!printer) return 'Gesperrt: Bitte oben den Drucker wählen, damit die Firmware geprüft werden kann. Alle Werte bleiben von Hand änderbar.';
  const firmware = calibrationFirmwareWarning(flavor);
  if (firmware) return firmware;
  // Die Standard-Start-/Endcodes rufen Makros von RepRapFirmware auf (M98 P"0:/sys/…"); andere Firmware kennt sie nicht.
  if (firmwareKind(flavor) !== 'reprap' && codes.some(code => /^\s*M98\b/im.test(String(code || '')))) return 'Gesperrt: Start- oder Endcode ruft RepRapFirmware-Makros auf (M98). Unter „Start-/Endcode“ den Code vom Drucker übernehmen.';
  const within = (v, lo, hi) => String(v).trim() !== '' && Number(v) >= lo && Number(v) <= hi;
  if (!within(hotend, 150, 450)) return `Gesperrt: Hotend-Temperatur „${hotend}“ liegt nicht zwischen 150 und 450 °C.`;
  if (!within(bed, 0, 160)) return `Gesperrt: Bett-Temperatur „${bed}“ liegt nicht zwischen 0 und 160 °C.`;
  const open = new Set();
  for (const code of codes) {
    for (const line of String(code || '').split('\n')) {
      for (const m of line.split(';')[0].matchAll(/\{([^{}]*)\}|\[([A-Za-z_]\w*(?:\[[^\]]*\])?)\]/g)) if (!FILLED.has((m[1] ?? m[2]).trim())) open.add(m[0]);
    }
  }
  return open.size ? `Gesperrt: Start-/Endcode enthält Platzhalter, die nicht ersetzt werden: ${[...open].slice(0, 6).join(' ')}` : '';
}
