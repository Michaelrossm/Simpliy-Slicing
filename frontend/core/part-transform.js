// Drehen, Skalieren und Spiegeln eines oder mehrerer Teile.
// Jede Einheit (loses Teil oder Gruppe) bleibt mit ihrer Mitte am Platz und mit ihrer Unterkante auf derselben Höhe.
import {linear} from './geometry.js';

const RAD = Math.PI / 180;
const multiply = (a, b) => a.map(row => [0, 1, 2].map(c => row[0] * b[0][c] + row[1] * b[1][c] + row[2] * b[2][c]));
const transpose = m => [0, 1, 2].map(r => [m[0][r], m[1][r], m[2][r]]);
const apply = (m, p) => m.map(row => row[0] * p[0] + row[1] * p[1] + row[2] * p[2]);
const round = v => Math.round(v * 1e4) / 1e4 || 0;

export const rotationMatrix = rotation => linear({rotation});

/** Winkel (X, dann Y, dann Z) einer reinen Drehmatrix. */
export function eulerOf(m) {
  const flat = Math.abs(m[2][0]) > 1 - 1e-9;
  const y = Math.asin(Math.max(-1, Math.min(1, -m[2][0])));
  const x = flat ? Math.atan2(-m[1][2], m[1][1]) : Math.atan2(m[2][1], m[2][2]);
  const z = flat ? 0 : Math.atan2(m[1][0], m[0][0]);
  return [x, y, z].map(v => Math.round(v / RAD * 1e6) / 1e6 || 0);
}

/** Spiegelungen als Vorzeichenmatrix. */
const signs = model => {
  const s = (model.scale || [100, 100, 100]).map(v => (v < 0 ? -1 : 1));
  return [0, 1, 2].map(r => [0, 1, 2].map(c => (r === c ? s[r] : 0)));
};

function bounds(boxes) {
  const min = [0, 1, 2].map(a => Math.min(...boxes.map(b => b.min[a])));
  const max = [0, 1, 2].map(a => Math.max(...boxes.map(b => b.max[a])));
  return {min, max, centre: min.map((v, a) => (v + max[a]) / 2)};
}

/** Lose Teile einzeln, gruppierte gemeinsam. */
export function unitsOf(models) {
  const units = new Map();
  for (const m of models) {
    const key = m.group || m.id;
    units.set(key, [...(units.get(key) || []), m]);
  }
  return [...units.values()];
}

/**
 * @param targets betroffene Modelle, darunter `primary` (das Teil, dessen Werte angezeigt werden)
 * @param boxOf Lage eines Modells (placement) oder null, wenn sein Netz nicht geladen ist
 * @param change {rotation: [x, y, z] neu für primary} | {scale: [x, y, z] neu für primary} | {reset: 'rotation' | 'scale'}
 */
export function transformParts(targets, primary, boxOf, change) {
  const old = {rotation: [...(primary.rotation || [0, 0, 0])], scale: [...(primary.scale || [100, 100, 100])]};
  const rotating = change.rotation || change.reset === 'rotation';
  const wanted = rotating ? change.rotation || [0, 0, 0] : change.scale || [100, 100, 100].map((v, a) => (old.scale[a] < 0 ? -v : v));
  const factor = rotating ? null : wanted.map((v, a) => v / old.scale[a]);
  // Die Drehung des angezeigten Teils im Raum; alle anderen erhalten dieselbe.
  const mirror = signs(primary);
  const turn = rotating ? multiply(mirror, multiply(multiply(rotationMatrix(wanted), transpose(rotationMatrix(old.rotation))), mirror)) : null;

  for (const unit of unitsOf(targets)) {
    const parts = unit.map(model => ({model, box: boxOf(model)})).filter(p => p.box);
    if (!parts.length) continue;
    const before = bounds(parts.map(p => p.box));
    const alone = parts.length === 1;
    for (const part of parts) {
      const {model, box} = part;
      const arm = box.offset.map((v, a) => v - before.centre[a]);
      const moved = rotating ? apply(turn, arm) : arm.map((v, a) => v * factor[a]);
      part.origin = moved.map((v, a) => v + before.centre[a]);
      if (change.reset && alone) delete model[change.reset];
      else if (rotating) {
        const own = signs(model);
        const rotation = model === primary ? [...wanted] : eulerOf(multiply(multiply(own, multiply(turn, own)), rotationMatrix(model.rotation)));
        if (change.reset && rotation.every(v => Math.abs(v) < 1e-6)) delete model.rotation;
        else model.rotation = rotation;
      } else if (change.reset) delete model.scale;
      else model.scale = (model.scale || [100, 100, 100]).map((v, a) => v * factor[a]);
    }
    // Erst die Teile zueinander ausrichten, dann die ganze Einheit zurück an ihren Platz.
    for (const part of parts) {
      const flat = boxOf({...part.model, position: part.origin.slice(0, 2), bedZ: 0});
      const bottom = part.origin[2] - flat.offset[2];
      part.bottom = bottom;
      part.box = boxOf({...part.model, position: part.origin.slice(0, 2), bedZ: bottom});
    }
    const after = bounds(parts.map(p => p.box));
    const shift = [before.centre[0] - after.centre[0], before.centre[1] - after.centre[1], before.min[2] - after.min[2]];
    for (const {model, origin, bottom} of parts) {
      model.position = [round(origin[0] + shift[0]), round(origin[1] + shift[1])];
      const z = round(bottom + shift[2]);
      if (z || Number.isFinite(model.bedZ) || model.sink) {
        model.bedZ = z;
        delete model.sink;
      }
    }
  }
}
