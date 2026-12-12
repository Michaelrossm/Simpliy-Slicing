// Druckzeit und Material je Bahntyp aus den Vorschaudaten (gcode.rs: from/to, speed in mm/s, flow in mm³/s, role).
// Material ist genau (Volumen = Fluss × Länge / Geschwindigkeit = extrudierte Menge × Querschnitt).
// Zeit ist eine Verteilung: Länge / Geschwindigkeit je Bahn, anteilig auf die Gesamtzeit der Engine hochgerechnet
// (Leerfahrten, Beschleunigung und Pausen sind darin anteilig enthalten).

const cache = new WeakMap();

/** Sekunden aus „1d 2h 3m 4s“ (Engine-Angabe); null, wenn nichts lesbar ist. */
export function parseDuration(text) {
  const parts = String(text ?? '').match(/(\d+(?:\.\d+)?)\s*([dhms])/g);
  if (!parts) return null;
  return parts.reduce((sum, part) => {
    const [, value, unit] = part.match(/(\d+(?:\.\d+)?)\s*([dhms])/);
    return sum + Number(value) * {d: 86400, h: 3600, m: 60, s: 1}[unit];
  }, 0);
}

/** Zeile je Bahntyp: {role, seconds (geschätzte Rohzeit), volume (mm³), length (mm), timeShare, materialShare}. */
export function featureStats(preview) {
  const data = preview?.data;
  if (!data?.role || !data.from || !data.to) return [];
  if (cache.has(data)) return cache.get(data);
  const roles = preview.roles || [];
  const sums = new Map();
  const count = data.role.length;
  for (let i = 0; i < count; i++) {
    const k = 3 * i;
    const length = Math.hypot(data.to[k] - data.from[k], data.to[k + 1] - data.from[k + 1], data.to[k + 2] - data.from[k + 2]);
    if (!(length > 0)) continue;
    const speed = data.speed?.[i] ?? 0;
    const flow = data.flow?.[i] ?? 0;
    const id = data.role[i];
    const row = sums.get(id) || {role: roles[id] ?? String(id), seconds: 0, volume: 0, length: 0};
    row.length += length;
    if (speed > 0) {
      row.seconds += length / speed;
      row.volume += flow * length / speed;
    }
    sums.set(id, row);
  }
  const rows = [...sums.values()];
  const time = rows.reduce((s, r) => s + r.seconds, 0) || 1;
  const volume = rows.reduce((s, r) => s + r.volume, 0) || 1;
  for (const row of rows) { row.timeShare = row.seconds / time; row.materialShare = row.volume / volume; }
  rows.sort((a, b) => b.timeShare - a.timeShare);
  cache.set(data, rows);
  return rows;
}

/** Zeitdauer kurz: „1 h 05 min“, „12 min“, „40 s“. */
export function shortDuration(seconds) {
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}
