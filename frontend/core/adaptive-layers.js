// Automatische Schichthöhe: flach geneigte Rundungen fein, senkrechte Wände grob.
// Die sichtbare Stufe an einer Fläche ist Schichthöhe × |Normale_z|; sie soll höchstens `cusp` mm betragen.
// Ergebnis sind gewöhnliche Höhenbereiche (`model.ranges`), die man von Hand weiter ändern kann.

export const LEVELS = {fine: 0.05, normal: 0.1, coarse: 0.16};
const SLAB = 1, STEP = 0.02, FLAT = 0.985;
const round = v => Math.round(v * 1000) / 1000;

/**
 * @param mesh {vertices, indices} im Netz-Koordinatensystem
 * @param placed Ergebnis von `placement` (rows, offset)
 * @param options {layer, min, max, cusp}; `layer` gilt außerhalb der Bereiche
 * @returns [{from, to, height}]
 */
export function adaptiveRanges(mesh, placed, {layer, min, max, cusp}) {
  const {vertices, indices} = mesh, {rows, offset} = placed;
  const world = i => rows.map((r, a) => r[0] * vertices[i * 3] + r[1] * vertices[i * 3 + 1] + r[2] * vertices[i * 3 + 2] + offset[a]);
  const slabs = [];
  let top = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [p, q, r] = [0, 1, 2].map(k => world(indices[t + k]));
    const u = q.map((v, a) => v - p[a]), w = r.map((v, a) => v - p[a]);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const length = Math.hypot(...n);
    const low = Math.max(0, Math.min(p[2], q[2], r[2])), high = Math.max(p[2], q[2], r[2]);
    top = Math.max(top, high);
    if (!length || high <= 0) continue;
    const slope = Math.abs(n[2]) / length;
    // Ebene Deckel und Böden zeigen keine Stufen.
    if (slope > FLAT) continue;
    const allowed = slope > 0 ? Math.min(max, Math.max(min, cusp / slope)) : max;
    for (let s = Math.floor(low / SLAB); s < Math.ceil(high / SLAB - 1e-9); s++) slabs[s] = Math.min(slabs[s] ?? max, allowed);
  }
  const ranges = [];
  for (let s = 0; s * SLAB < top - 1e-6; s++) {
    // Nach unten auf feste Stufen runden, damit nicht jeder Millimeter ein eigener Bereich wird.
    const height = round(Math.max(min, Math.floor((slabs[s] ?? max) / STEP + 1e-6) * STEP));
    const from = s * SLAB, to = round(Math.min(top, (s + 1) * SLAB));
    const last = ranges.at(-1);
    if (last && last.height === height) last.to = to;
    else ranges.push({from, to, height});
  }
  return ranges.filter(range => Math.abs(range.height - layer) > 1e-6);
}

/** Grenzen aus den Prozesswerten; 0 oder fehlend = aus der Düse abgeleitet. */
export function layerLimits(values) {
  const first = key => Number(String(Array.isArray(values?.[key]) ? values[key][0] : values?.[key] ?? '').split(/[;,]/)[0]);
  const nozzle = first('nozzle_diameter') || 0.4;
  const layer = first('layer_height') || 0.2;
  const min = first('min_layer_height') || round(nozzle * 0.2);
  const max = first('max_layer_height') || round(nozzle * 0.7);
  return {layer, min: Math.min(min, max), max};
}
