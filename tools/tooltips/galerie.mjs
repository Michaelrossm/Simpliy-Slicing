// Galerie aller Tooltips mit Standardwerten (Sichtprüfung der Texte und Grafiken).
// Aufruf: node tools/tooltips/galerie.mjs <Ausgabeordner> [Teile]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parameters} from '../../frontend/tooltips/parameters.js';
import {model, renderTooltip} from '../../frontend/tooltips/tooltip.js';

const hier = path.dirname(fileURLToPath(import.meta.url));
const css = fs.readFileSync(path.join(hier, '..', '..', 'frontend', 'tooltips', 'tooltip.css'), 'utf8');
const ziel = process.argv[2];
const teile = Number(process.argv[3] || 12);
fs.mkdirSync(ziel, {recursive: true});
const werte = Object.fromEntries(parameters.filter(p => p.default !== null && p.default !== undefined).map(p => [p.id, p.default]));
Object.assign(werte, {nozzle_diameter: 0.4, layer_height: 0.2, extrusion_width: 0.45});
const karten = parameters.map(p => {
  const m = model(p.id, {values: werte, reference: werte}, 'de');
  return `<aside class="ss-tooltip" style="position:static;display:block;max-width:none;width:420px">${renderTooltip(m)}<div style="font:10px monospace;opacity:.6">${p.id} · ${p.kind}</div></aside>`;
});
const je = Math.ceil(karten.length / teile);
for (let i = 0; i < teile; i++) {
  const seite = `<!doctype html><meta charset="utf-8"><style>${css} body{background:#1d1d20;margin:8px;display:grid;grid-template-columns:repeat(4,440px);gap:8px;align-items:start}</style>${karten.slice(i * je, (i + 1) * je).join('')}`;
  fs.writeFileSync(path.join(ziel, `teil-${String(i + 1).padStart(2, '0')}.html`), seite);
}
console.log(karten.length, 'Karten in', teile, 'Teilen');
