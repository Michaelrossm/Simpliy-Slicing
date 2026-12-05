// Kennzahlen für Erweiterungen mit der Berechtigung „gcode.read“: liest nur die geladene Vorschau, ändert nichts.

const number = text => { const n = parseFloat(String(text ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const de = (n, digits = 1) => n.toLocaleString('de-DE', {maximumFractionDigits: digits});

/** @returns {{rows: [string, string][], tables: {title: string, head: string[], rows: string[][]}[]} | null} */
export function gcodeReport(preview, metrics, settings = {}) {
  if (!preview?.layers?.length) return null;
  const data = preview.data || {}, summary = preview.summary || {}, rows = [], tables = [];
  const count = data.role?.length || 0;
  for (const metric of metrics) {
    if (metric === 'time') rows.push(['Druckzeit (laut G-Code)', summary.time || '–']);
    if (metric === 'layers') rows.push(['Schichten', String(preview.layers.length)]);
    if (metric === 'filamentLength') rows.push(['Materiallänge', summary.length || '–']);
    if (metric === 'filamentVolume') rows.push(['Materialvolumen', summary.volume || '–']);
    if (metric === 'filamentWeight') rows.push(['Materialgewicht', summary.weight || '–']);
    if (metric === 'cost') {
      const grams = number(summary.weight), price = number(settings.pricePerKg);
      rows.push(['Materialkosten', grams !== null && price !== null ? `${de(grams / 1000 * price, 2)} (bei ${de(price, 2)} je kg)` : '–']);
    }
    if (metric === 'segments') rows.push(['Druckbahnen', de(count, 0)]);
    if (metric === 'speed' && data.speed && count) {
      let max = 0, sum = 0;
      for (let i = 0; i < count; i++) { max = Math.max(max, data.speed[i]); sum += data.speed[i]; }
      rows.push(['Höchste Sollgeschwindigkeit', `${de(max)} mm/s`], ['Mittel über alle Bahnen', `${de(sum / count)} mm/s`]);
    }
    if (metric === 'roles' && count) {
      const length = new Map();
      for (let i = 0; i < count; i++) {
        const role = preview.roles?.[data.role[i]] ?? 'Weg';
        const step = data.from && data.to ? Math.hypot(data.to[i * 3] - data.from[i * 3], data.to[i * 3 + 1] - data.from[i * 3 + 1], data.to[i * 3 + 2] - data.from[i * 3 + 2]) : 0;
        length.set(role, (length.get(role) || 0) + step);
      }
      tables.push({title: 'Weglänge je Bahnart', head: ['Bahnart', 'Länge'], rows: [...length].sort((a, b) => b[1] - a[1]).map(([role, mm]) => [role, `${de(mm / 1000, 2)} m`])});
    }
    if (metric === 'layerSegments') {
      let before = 0;
      const sizes = preview.layers.map((layer, index) => { const size = layer.end - before; before = layer.end; return [index, size, layer.z]; });
      tables.push({title: 'Schichten mit den meisten Bahnen', head: ['Schicht', 'Z (mm)', 'Bahnen'], rows: sizes.sort((a, b) => b[1] - a[1]).slice(0, 5).map(([i, size, z]) => [String(i + 1), z === null || z === undefined ? '–' : de(z, 2), de(size, 0)])});
    }
  }
  return {rows, tables};
}
