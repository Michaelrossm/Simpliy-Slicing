// Untergrenzen für alles, was Auto-Konfigurationen verändern (Düsenwerte, Offsets, Farben, Material und eigene Auto-Konfigurationen):
// Kein Wert wird dadurch negativ, und die Düsentemperatur fällt dadurch nicht unter die Mindesttemperatur. Von Hand Eingetragenes bleibt.

export const MIN_AUTO_TEMP = 185;
const TEMPERATURES = ['temperature', 'first_layer_temperature'];
// Diese Werte dürfen absichtlich negativ sein.
const SIGNED = new Set(['z_offset', 'xy_size_compensation', 'xy_inner_size_compensation', 'xy_outer_size_compensation', 'retract_restart_extra',
  'retract_restart_extra_toolchange', 'extra_loading_move', 'extruder_offset']);

export const minAutoTemp = value => {
  const n = Number(String(value ?? '').replace(',', '.'));
  return String(value ?? '').trim() !== '' && n >= 0 && n <= 500 ? n : MIN_AUTO_TEMP;
};

/** Kommt der Wert des Prozesses aus einer Auto-Konfiguration? */
export const fromAutoConfig = origin => origin === 'Farbe' || (String(origin || '').includes(': ') && !/^(Hersteller|Import|Prusa)/.test(origin));

const number = v => {
  const raw = v && typeof v === 'object' ? v.value : v;
  const text = String(raw ?? '').trim().replace(',', '.');
  return /^[-+]?\d*\.?\d+%?$/.test(text) ? Number(text.replace('%', '')) : null;
};
const put = (old, n) => (old && typeof old === 'object' ? {...old, value: n} : typeof old === 'number' ? n : String(n) + (String(old).trim().endsWith('%') ? '%' : ''));

function limit(key, before, after, auto, minTemp) {
  if (Array.isArray(after)) return after.map((v, i) => limit(key, Array.isArray(before) ? before[i] ?? before[0] : before, v, auto, minTemp));
  const result = number(after), base = number(before);
  if (result === null || (!auto && result === base)) return after;
  if (TEMPERATURES.includes(key)) {
    if (result === 0 && (base === 0 || base === null)) return after; // 0 heißt „nicht verwendet“
    // Eine von Hand niedriger gewählte Temperatur wird nicht angehoben, aber auch nicht weiter gesenkt.
    const floor = auto || !(base > 0) ? minTemp : Math.min(minTemp, base);
    return result < floor ? put(after, floor) : after;
  }
  if (result >= 0 || SIGNED.has(key)) return after;
  const floor = !auto && base < 0 ? base : 0;
  return result < floor ? put(after, floor) : after;
}

/**
 * @param before Prozesswerte vor Düsenwerten und Offsets
 * @param after Werte, die an die Engine gehen
 * @param materialTemp Nenntemperatur des gewählten Materials (0: unbekannt)
 */
export function limitAuto(before, after, proc, minTemp = MIN_AUTO_TEMP, materialTemp = 0) {
  const out = {...after};
  // Materialabhängig: Verarbeitet das Material laut seinem Profil kälter als die allgemeine Grenze, gilt dessen Nenntemperatur als Untergrenze.
  if (materialTemp > 0 && materialTemp < minTemp) minTemp = materialTemp;
  for (const key of Object.keys(out)) {
    const limited = limit(key, before?.[key], out[key], fromAutoConfig(proc?.origins?.[key]), minTemp);
    if (JSON.stringify(limited) !== JSON.stringify(out[key])) out[key] = limited;
  }
  return out;
}
