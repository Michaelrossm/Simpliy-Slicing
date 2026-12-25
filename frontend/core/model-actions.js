// Alles, was ein Modell im Arbeitsbereich veraendert, mit Rueckgaengig.
import {bestOrientation} from './orientation.js';
import {placement, arrange, rotationToBed, overlapping, insideBed} from './geometry.js';
import {transformParts} from './part-transform.js';
import {withGroups} from './selection.js';
import {asVolume} from './model-type.js';

const copy = value => structuredClone(value);
const numberOr = (value, fallback) => {
  const n = Number(value);
  return value === '' || !Number.isFinite(n) ? fallback : n;
};

/**
 * @param env {state, selected, mesh, meshes, bed, id, notify, marked?}: Zugriffe auf den aktuellen Zustand
 */
export function createModelActions(env) {
  const history = [];
  const future = []; // Rückgängig gemachte Zustände, für „Wiederholen“

  const snapshot = () => {
    const state = env.state();
    return JSON.stringify({models: state.models, plates: state.plates, active: state.ui.active_plate});
  };
  const restore = text => {
    const {models, plates, active} = JSON.parse(text);
    const state = env.state();
    state.models = models;
    if (plates) {
      state.plates = plates;
      state.ui.active_plate = active;
    }
  };
  // `extra` {undo, redo}: was außer Modellen und Platten zu diesem Schritt gehört (z. B. ein dabei angelegter Prozess).
  const remember = extra => {
    history.push({text: snapshot(), extra});
    future.length = 0; // Eine neue Änderung beendet die Wiederholen-Kette
    if (history.length > 30) history.shift();
  };
  const withModel = change => (...args) => {
    const model = env.selected();
    if (!model) {
      env.notify('Bitte zuerst ein Modell auswählen.', true);
      return false;
    }
    remember();
    change(model, ...args);
    return true;
  };

  function boxOf(model) {
    const mesh = env.meshes().get(model.path);
    return mesh ? placement(model, mesh, env.bed()) : null;
  }

  /** Neuer Platz nahe der Bettmitte, ohne die vorhandenen Teile zu verschieben. */
  function placeFree(model, boxFor = boxOf) {
    const box = boxFor(model);
    if (!box) return;
    const others = env.state().models.filter(m => m !== model && m.plate === model.plate && m.enabled !== false).map(m => boxFor(m)).filter(Boolean);
    const bed = env.bed();
    const cx = (bed.minX + bed.maxX) / 2;
    const cy = (bed.minY + bed.maxY) / 2;
    const spots = [];
    for (let x = bed.minX; x <= bed.maxX; x += 5) for (let y = bed.minY; y <= bed.maxY; y += 5) spots.push([x, y]);
    spots.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy));
    for (const spot of [[cx, cy], ...spots]) {
      const move = [spot[0] - box.offset[0], spot[1] - box.offset[1], 0];
      const moved = {min: box.min.map((v, a) => v + move[a]), max: box.max.map((v, a) => v + move[a])};
      if (!insideBed(moved, bed)) continue;
      const padded = {min: moved.min.map(v => v - 3), max: moved.max.map(v => v + 3)};
      if (others.some(other => overlapping([padded, other]).size)) continue;
      model.position = spot;
      return true;
    }
    return false;
  }

  /** Alle Teile, die eine Änderung an diesem Teil mitmachen: die Markierung (falls es dazugehört) samt Gruppen. */
  function targetsOf(model) {
    const marked = env.marked?.() || [];
    const here = env.state().models.filter(m => m.plate === model.plate);
    const ids = withGroups(marked.includes(model.id) ? marked : [model.id], here);
    return here.filter(m => m === model || ids.includes(m.id));
  }

  /** Vor dem Verschieben eines Teils: die mitbetroffenen Teile um denselben Weg mitnehmen. */
  function shiftGroup(model, target, rise = 0) {
    const others = targetsOf(model).filter(m => m !== model);
    const box = others.length && boxOf(model);
    if (!box) return;
    const delta = [0, 1].map(a => target[a] - box.offset[a]);
    for (const other of others) {
      const at = boxOf(other);
      if (!at) continue;
      other.position = [0, 1].map(a => Math.round((at.offset[a] + delta[a]) * 100) / 100);
      if (rise) {
        other.bedZ = Math.max(0, at.min[2] + rise);
        delete other.sink;
      }
    }
  }

  const reshape = (model, change) => transformParts(targetsOf(model), model, boxOf, change);
  const turned = (model, axis, value) => {
    const rotation = [...(model.rotation || [0, 0, 0])];
    rotation[axis] = value(rotation[axis]);
    return rotation;
  };

  return {
    remember,
    placeFree,

    undo() {
      if (!history.length) return false;
      const {text, extra} = history.pop();
      future.push({text: snapshot(), extra});
      restore(text);
      extra?.undo();
      return true;
    },

    redo() {
      if (!future.length) return false;
      const {text, extra} = future.pop();
      history.push({text: snapshot(), extra});
      restore(text);
      extra?.redo();
      return true;
    },

    clear() {
      history.length = 0;
      future.length = 0;
    },

    transform: withModel((model, name, axis, raw, uniform) => {
      if (name === 'position' && axis === 2) {
        // The build plate is the origin.  Z is therefore the absolute
        // bottom height, not the model-local sink value.
        const old = boxOf(model)?.min[2] ?? (Number(model.bedZ) || 0);
        const z = Math.max(0, numberOr(raw, Number(model.bedZ) || 0));
        const box = boxOf(model);
        if (box) shiftGroup(model, box.offset, z - old);
        model.bedZ = z;
        delete model.sink;
      } else if (name === 'position') {
        const target = [...boxOf(model).offset.slice(0, 2)];
        target[axis] = numberOr(raw, target[axis]);
        shiftGroup(model, target);
        model.position = target;
      } else if (name === 'rotation') {
        reshape(model, {rotation: turned(model, axis, old => numberOr(raw, old))});
      } else {
        const scale = [...(model.scale || [100, 100, 100])];
        const old = Math.abs(scale[axis]);
        const current = name === 'size' ? boxOf(model).size[axis] : old;
        const wanted = numberOr(raw, current);
        if (!(wanted > 0) || !(current > 0)) return;
        const factor = wanted / current;
        for (let a = 0; a < 3; a++) if (uniform || a === axis) scale[a] *= factor;
        reshape(model, {scale});
      }
    }),

    moveTo(id, position) {
      const model = env.state().models.find(m => m.id === id);
      if (!model) return;
      remember();
      const target = position.map(v => Math.round(v * 100) / 100);
      shiftGroup(model, target);
      model.position = target;
    },

    shiftGroup,

    /** Anfasser im 3D-Fenster: values sind die neuen Werte des angezeigten Teils. */
    gizmo(id, name, values) {
      const model = env.state().models.find(m => m.id === id);
      if (!model) return false;
      remember();
      if (name === 'rotate') reshape(model, {rotation: values.map(v => Math.round(v * 1e6) / 1e6)});
      else if (name === 'scale') reshape(model, {scale: [...values]});
      else {
        const box = boxOf(model);
        const z = Math.max(0, values[2]);
        shiftGroup(model, values.slice(0, 2), box ? z - box.min[2] : 0);
        model.position = values.slice(0, 2);
        model.bedZ = z;
        delete model.sink;
      }
      return true;
    },

    /** Modell wird Zusatzkörper eines anderen Teils (oder zusätzliches Teil davon). */
    changeType(id, targetId, kind) {
      const state = env.state();
      const model = state.models.find(m => m.id === id);
      const target = state.models.find(m => m.id === targetId);
      const mesh = model && env.meshes().get(model.path);
      if (!mesh || !target || target === model || !boxOf(target)) return false;
      const volume = asVolume(model, mesh, boxOf(model), boxOf(target), kind);
      if (typeof volume === 'string') {
        env.notify(volume, true);
        return false;
      }
      remember();
      (target.volumes ??= []).push(volume);
      state.models = state.models.filter(m => m !== model);
      state.ui.selected_model_id = target.id;
      return true;
    },

    /** Rückweg: der Zusatzkörper wird wieder das eigene Modell, das er war. */
    restoreType(targetId, index) {
      const state = env.state();
      const target = state.models.find(m => m.id === targetId);
      const source = target?.volumes?.[index]?.source;
      if (!source) return null;
      remember();
      target.volumes.splice(index, 1);
      const model = {...copy(source), id: state.models.some(m => m.id === source.id) ? env.id('model') : source.id, plate: target.plate};
      state.models.push(model);
      state.ui.selected_model_id = model.id;
      return model;
    },

    removeMany(ids) {
      const state = env.state();
      const gone = state.models.filter(m => ids.includes(m.id));
      if (!gone.length) return false;
      remember();
      state.models = state.models.filter(m => !ids.includes(m.id));
      state.ui.selected_model_id = state.models.filter(m => m.plate === gone[0].plate).at(-1)?.id || '';
      return true;
    },

    /** Kopien auf der aktuellen Platte ablegen; Gruppen bleiben als neue, eigene Gruppen erhalten. Liefert die neuen Kennungen. */
    /**
     * `count` Kopien der gewählten Teile auf freie Plätze der Platte legen (ein Rückgängig-Schritt).
     * Passt ein Satz nicht mehr, wird er ganz weggelassen. Liefert {made: ids, missing: Anzahl fehlender Sätze}.
     */
    copies(ids, count) {
      const state = env.state();
      const sources = state.models.filter(m => ids.includes(m.id) && m.plate === state.ui.active_plate);
      if (!sources.length) return {made: [], missing: 0};
      remember();
      // Große Netze: Die Form eines Teils ändert sich beim Kopieren nicht, nur seine Lage auf dem Bett.
      const shapes = new Map();
      const boxFor = model => {
        const key = JSON.stringify([model.path, model.scale, model.rotation, model.mirror, model.sink, model.bedZ, model.volumes]);
        const at = model.position;
        if (!at) return boxOf(model);
        if (!shapes.has(key)) {
          const box = boxOf(model);
          if (!box) return null;
          shapes.set(key, {box, at: [...at]});
        }
        const {box, at: from} = shapes.get(key);
        const move = [at[0] - from[0], at[1] - from[1], 0];
        const shift = v => v.map((n, a) => n + move[a]);
        return {...box, offset: shift(box.offset), min: shift(box.min), max: shift(box.max)};
      };
      const made = [];
      for (let set = 0; set < count; set++) {
        const before = state.models.length, groups = new Map();
        const fits = sources.every(source => {
          const twin = {...copy(source), id: env.id('model')};
          if (twin.group) {
            if (!groups.has(twin.group)) groups.set(twin.group, env.id('group'));
            twin.group = groups.get(twin.group);
          }
          state.models.push(twin);
          return !env.meshes().has(twin.path) || placeFree(twin, boxFor) !== false;
        });
        if (!fits) {
          state.models.length = before;
          return {made, missing: count - set};
        }
        made.push(...state.models.slice(before).map(m => m.id));
      }
      return {made, missing: 0};
    },

    insert(sources) {
      if (!sources.length) return [];
      remember();
      const state = env.state();
      const groups = new Map();
      const made = sources.map(source => {
        const twin = {...copy(source), id: env.id('model'), plate: state.ui.active_plate};
        if (twin.group) {
          if (!groups.has(twin.group)) groups.set(twin.group, env.id('group'));
          twin.group = groups.get(twin.group);
        }
        state.models.push(twin);
        if (env.meshes().has(twin.path)) placeFree(twin);
        return twin.id;
      });
      state.ui.selected_model_id = made.at(-1);
      return made;
    },

    group(ids) {
      const chosen = env.state().models.filter(m => ids.includes(m.id));
      if (chosen.length < 2) {
        env.notify('Zum Gruppieren mindestens zwei Modelle markieren (Strg+Klick).', true);
        return false;
      }
      remember();
      const name = env.id('group');
      for (const m of chosen) m.group = name;
      return true;
    },

    ungroup(ids) {
      const chosen = env.state().models.filter(m => ids.includes(m.id) && m.group);
      if (!chosen.length) return false;
      remember();
      for (const m of chosen) delete m.group;
      return true;
    },

    rename(id, name) {
      const model = env.state().models.find(m => m.id === id);
      if (!model || !name || name === model.name) return false;
      remember();
      model.name = name;
      return true;
    },

    layOnFace(id, normal) {
      const model = env.state().models.find(m => m.id === id);
      if (!model) return;
      remember();
      reshape(model, {rotation: rotationToBed(normal, model.scale)});
    },

    /** Beste Lage: die Fläche mit der geringsten Überhangfläche kommt aufs Bett (Näherung, Stützen werden nicht geplant). */
    autoOrient() {
      const model = env.selected();
      if (!model) {
        env.notify('Bitte zuerst ein Modell auswählen.', true);
        return false;
      }
      const mesh = env.mesh(model);
      const best = mesh && bestOrientation(mesh.vertices, mesh.indices, 45);
      if (!best) return false;
      remember();
      model.rotation = rotationToBed(best.normal, model.scale);
      delete model.position; // neu auf dem Bett zentrieren, sonst ragt das gedrehte Teil leicht über den Rand
      env.notify(`Beste Lage gesetzt: Überhangfläche ${best.overhang.toFixed(0)} mm², Aufstandsfläche ${best.contact.toFixed(0)} mm², Höhe ${best.height.toFixed(1)} mm.`);
      return true;
    },

    turn: withModel((model, axis, degrees) => reshape(model, {rotation: turned(model, axis, old => ((old + degrees + 540) % 360) - 180)})),

    mirror: withModel((model, axis) => {
      const scale = [...(model.scale || [100, 100, 100])];
      scale[axis] *= -1;
      reshape(model, {scale});
    }),

    resetScale: withModel(model => reshape(model, {reset: 'scale'})),
    resetRotation: withModel(model => reshape(model, {reset: 'rotation'})),
    center: withModel(model => delete model.position),

    duplicate: withModel(model => {
      const twin = {...copy(model), id: env.id('model')};
      env.state().models.push(twin);
      placeFree(twin);
      env.state().ui.selected_model_id = twin.id;
    }),

    remove: withModel(model => {
      const state = env.state();
      state.models = state.models.filter(m => m !== model);
      state.ui.selected_model_id = state.models.filter(m => m.plate === model.plate).at(-1)?.id || '';
    }),

    /**
     * Druckreihenfolge: das gewählte Bauteil in der Reihenfolge der Platte um einen Schritt nach vorn (-1) oder hinten (+1).
     * Gemessen mit der unveränderten Engine: Beim sequentiellen Druck gilt die Reihenfolge der Bauteile im Auftrag, unabhängig von Lage und Größe.
     */
    moveInOrder(step) {
      const state = env.state();
      const model = env.selected();
      if (!model) {
        env.notify('Bitte zuerst ein Modell auswählen.', true);
        return false;
      }
      const same = state.models.filter(m => m.plate === model.plate);
      const other = same[same.indexOf(model) + step];
      if (!other) return false;
      remember();
      const a = state.models.indexOf(model), b = state.models.indexOf(other);
      [state.models[a], state.models[b]] = [state.models[b], state.models[a]];
      return true;
    },

    arrangeAll() {
      const state = env.state();
      const models = state.models.filter(m => m.plate === state.ui.active_plate && m.enabled !== false && env.meshes().has(m.path));
      if (!models.length) return false;
      // Eine Gruppe wird als ein Block angeordnet, die Lage ihrer Teile zueinander bleibt.
      const byGroup = new Map();
      for (const m of models) byGroup.set(m.group || m.id, [...(byGroup.get(m.group || m.id) || []), m]);
      const units = [...byGroup.values()];
      const boxes = units.map(unit => {
        const parts = unit.map(boxOf);
        if (parts.length === 1) return parts[0];
        const min = [0, 1, 2].map(a => Math.min(...parts.map(b => b.min[a])));
        const max = [0, 1, 2].map(a => Math.max(...parts.map(b => b.max[a])));
        return {min, max, size: max.map((v, a) => v - min[a]), offset: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, 0]};
      });
      const centres = arrange(boxes, env.bed());
      if (!centres) {
        env.notify('Die Modelle passen nicht gemeinsam auf das Druckbett.', true);
        return false;
      }
      remember();
      units.forEach((unit, i) => {
        if (unit.length === 1) return void (unit[0].position = centres[i]);
        const delta = [0, 1].map(a => centres[i][a] - boxes[i].offset[a]);
        for (const model of unit) model.position = [0, 1].map(a => boxOf(model).offset[a] + delta[a]);
      });
      return true;
    },

    addVolume: withModel((model, kind) => {
      let low = [Infinity, Infinity, Infinity];
      let high = [-Infinity, -Infinity, -Infinity];
      const v = env.mesh(model).vertices;
      for (let i = 0; i < v.length; i++) {
        low[i % 3] = Math.min(low[i % 3], v[i]);
        high[i % 3] = Math.max(high[i % 3], v[i]);
      }
      const round = n => Math.round(n * 100) / 100;
      (model.volumes ??= []).push({
        kind,
        shape: 'box',
        position: low.map((l, a) => round((l + high[a]) / 2)),
        size: low.map((l, a) => Math.max(2, round((high[a] - l) / 2))),
        settings: kind === 'ParameterModifier' ? {perimeters: 4} : {},
      });
    }),

    editVolume: withModel((model, index, key, axis, value) => {
      const volume = model.volumes?.[index];
      if (!volume) return;
      if (key === 'kind') {
        volume.kind = value;
        volume.settings = value === 'ParameterModifier' ? {perimeters: 4} : {};
      } else if (key === 'shape') volume.shape = value;
      else volume[key][axis] = numberOr(value, volume[key][axis]);
    }),

    removeVolume: withModel((model, index) => model.volumes?.splice(index, 1)),

    addRange: withModel(model => {
      const ranges = (model.ranges ??= []);
      const from = ranges.length ? Math.max(...ranges.map(r => r.to)) : 0;
      ranges.push({from, to: from + 5, height: 0.1});
    }),

    editRange: withModel((model, index, key, value) => {
      const range = model.ranges?.[index];
      if (range) range[key] = numberOr(value, range[key]);
    }),

    setRanges: withModel((model, ranges) => {
      if (ranges.length) model.ranges = ranges;
      else delete model.ranges;
    }),

    removeRange: withModel((model, index) => model.ranges?.splice(index, 1)),

    /**
     * Schnittebene. `position`: Abstand vom tiefsten Punkt entlang `axis` (0 = x, 1 = y, 2 = z) in mm,
     * `tilt`: Neigung der Ebene in Grad (dreht die Normale zur nächsten Achse). Gerade Z-Schnitte wie bisher.
     */
    cut: withModel((model, position, keep, axis = 2, tilt = 0) => {
      const v = env.mesh(model).vertices;
      let reach = 1;
      const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < v.length; i++) {
        reach = Math.max(reach, Math.abs(v[i]));
        low[i % 3] = Math.min(low[i % 3], v[i]);
        high[i % 3] = Math.max(high[i % 3], v[i]);
      }
      reach += 5;
      const angle = (Number(tilt) || 0) * Math.PI / 180;
      const next = (axis + 1) % 3;
      const normal = [0, 0, 0];
      normal[axis] = Math.cos(angle);
      normal[next] = Math.sin(angle);
      const centre = [0, 1, 2].map(i => (low[i] + high[i]) / 2);
      centre[axis] = axis === 2 && !angle ? position : low[axis] + position;
      // Achsen des Schnittkörpers: n = Normale, u und v spannen die Ebene auf
      const helper = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const unit = a => { const l = Math.hypot(...a) || 1; return a.map(x => x / l); };
      const u = unit(cross(helper, normal));
      const w = unit(cross(normal, u));
      const slab = (cut, side) => ({
        cut, kind: 'NegativeVolume', shape: 'box', settings: {},
        position: centre.map((c, i) => c + normal[i] * side * reach / 2),
        size: [reach * 2, reach * 2, reach],
        orientation: [u, w, normal],
      });
      const removeAbove = slab('above', 1);
      const removeBelow = slab('below', -1);
      if (keep === 'both') {
        const top = {...copy(model), id: env.id('model'), name: `${model.name} (oben)`};
        (top.volumes ??= []).push(removeBelow);
        (model.volumes ??= []).push(removeAbove);
        model.name += ' (unten)';
        env.state().models.push(top);
        placeFree(top);
      } else {
        (model.volumes ??= []).push(keep === 'below' ? removeAbove : removeBelow);
      }
    }),

    setExtra: withModel((model, owner, index, key, value) => {
      const holder = owner === 'volume' ? model.volumes?.[index] : model;
      if (!holder) return;
      holder.settings ??= {};
      if (value === undefined) delete holder.settings[key];
      else holder.settings[key] = value;
    }),
  };
}
