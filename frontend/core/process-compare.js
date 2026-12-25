// Zwei Prozesse vergleichen: nur die abweichenden Werte, einzeln übernehmbar und zurücknehmbar.
import {display} from './engine-config.js';

const text = (values, key, byKey) => (Object.hasOwn(values || {}, key) ? display(values[key], byKey.get(key) || {}) : null);

/** Schlüssel, deren Anzeige sich unterscheidet (null = im Prozess nicht gesetzt). */
export function differences(a, b, byKey) {
  const keys = new Set([...Object.keys(a?.values || {}), ...Object.keys(b?.values || {})]);
  return [...keys].filter(key => text(a.values, key, byKey) !== text(b.values, key, byKey));
}

export const shownValue = (proc, key, byKey) => text(proc.values, key, byKey);

/** Wert von `source` in `target` übernehmen. Liefert den alten Stand für `restoreValue`. */
export function adoptValue(source, target, key) {
  const before = {
    had: Object.hasOwn(target.values, key),
    value: structuredClone(target.values[key]),
    origin: target.origins?.[key],
  };
  restoreValue(target, key, {had: Object.hasOwn(source.values, key), value: source.values[key], origin: 'Manuell'});
  return before;
}

export function restoreValue(target, key, {had, value, origin}) {
  target.origins ??= {};
  if (had) target.values[key] = structuredClone(value);
  else delete target.values[key];
  if (had && origin) target.origins[key] = origin;
  else delete target.origins[key];
}
