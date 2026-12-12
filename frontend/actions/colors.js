// Farben eines Materials (Farb-Offsets): Zugriff auf Entwurf und Material sowie die Aktionen des Farbfensters.
// Änderungen bleiben im Entwurf (proc.pending.colors) bis „Prozess speichern“ (commitPending in app.js).
import * as P from '../core/profiles.js';

/** env: {state (Getter), catalogByKey (Getter), autoList, getModal, openModal, closeModal, render, update, confirmRemove} */
export function createColorActions(env) {
  const materialOf = proc => env.autoList('material', proc).find(m => m.id === proc?.material_id) || null;
  const colorsOf = proc => {
    const m = materialOf(proc);
    return m ? (proc.pending?.colors?.[m.id] ?? m.colors ?? []) : [];
  };
  const activeColorOf = proc => P.activeColor(proc, colorsOf(proc));

  /** Farben des Materials im Entwurf bearbeiten (erste Änderung kopiert die Liste in den Entwurf). */
  function editColors(proc, fn) {
    const m = materialOf(proc);
    if (!m) return false;
    const draft = ((proc.pending ??= {}).colors ??= {});
    draft[m.id] ??= structuredClone(m.colors || []);
    fn(draft[m.id]);
    return true;
  }

  /** Gewählte Farbe in den Prozesswert „Farbe“ (filament_colour) übernehmen, damit sie im Material-Reiter erscheint. */
  function syncColour(proc) {
    const hex = activeColorOf(proc)?.colour;
    if (proc?.values && /^#[0-9a-f]{6}$/i.test(hex || '')) {
      proc.values.filament_colour = hex;
      (proc.origins ??= {}).filament_colour = 'Farbe';
    }
  }

  /** Farbe samt Berechnungsoptionen für `P.withOffsets`. */
  const colorOptions = proc => ({list: colorsOf(proc), byKey: env.catalogByKey});

  const actions = {
    'open-colors'() {
      env.openModal('colors');
      env.render();
    },
    'close-colors'() {
      env.closeModal();
    },
    'color-pick'({proc, el}) {
      proc.color_id = el.dataset.id || '';
      syncColour(proc);
      env.update();
    },
    'color-add'({proc}) {
      if (!materialOf(proc)) return;
      const color = P.makeColor({taken: colorsOf(proc).map(x => x.id), name: `Farbe ${colorsOf(proc).length + 1}`});
      editColors(proc, list => list.push(color));
      proc.color_id = color.id;
      syncColour(proc);
      if (env.getModal() !== 'colors') env.openModal('colors');
      env.update();
    },
    async 'color-remove'({proc}) {
      const color = activeColorOf(proc);
      if (!color) return;
      if (!await env.confirmRemove(`Farbe „${color.name}“ vom Material löschen? Die Änderung gilt im Entwurf, bis der Prozess gespeichert wird.`, {title: 'Farbe löschen', ok: 'Löschen'})) return;
      editColors(proc, list => {
        const i = list.findIndex(x => x.id === color.id);
        if (i >= 0) list.splice(i, 1);
      });
      proc.color_id = '';
      env.update();
    },
  };

  /** Änderungen im Farbfenster. Liefert true, wenn das Ereignis zu diesem Modul gehört. */
  function change(el, proc) {
    if (el.dataset.colorOffset) {
      const color = activeColorOf(proc);
      if (color) {
        const value = Number(String(el.value).replace(',', '.'));
        editColors(proc, list => {
          const x = list.find(y => y.id === color.id);
          if (!x) return;
          x.offsets ??= {};
          if (Number.isFinite(value) && value !== 0) x.offsets[el.dataset.colorOffset] = value;
          else delete x.offsets[el.dataset.colorOffset];
        });
      }
      env.update();
      return true;
    }
    if (el.dataset.field === 'color-select') {
      proc.color_id = el.value;
      syncColour(proc);
      env.update();
      return true;
    }
    // Zweite Farbe (Dual-Farbfilament) und „transparent“ gehören zur gewählten Farbe
    if (['color-hex2', 'color-dual', 'color-transparent', 'color-rainbow', 'color-neon', 'color-glow'].includes(el.dataset.field)) {
      const color = activeColorOf(proc);
      if (color) {
        editColors(proc, list => {
          const x = list.find(y => y.id === color.id);
          if (!x) return;
          if (el.dataset.field === 'color-hex2') x.colour2 = el.value;
          else if (el.dataset.field === 'color-dual') { if (el.checked) { x.colour2 = x.colour2 || '#1e88e5'; delete x.rainbow; } else delete x.colour2; }
          else if (el.dataset.field === 'color-rainbow') { if (el.checked) { x.rainbow = true; delete x.colour2; } else delete x.rainbow; }
          else if (el.dataset.field === 'color-neon') { if (el.checked) x.neon = true; else delete x.neon; }
          else if (el.dataset.field === 'color-glow') { if (el.checked) x.glow = true; else delete x.glow; }
          else if (el.checked) x.transparent = true; else delete x.transparent;
        });
      }
      env.update();
      return true;
    }
    if (el.dataset.field === 'color-name' || el.dataset.field === 'color-hex') {
      const color = activeColorOf(proc);
      if (color) {
        const field = el.dataset.field === 'color-name' ? 'name' : 'colour';
        editColors(proc, list => {
          const x = list.find(y => y.id === color.id);
          if (x) x[field] = field === 'name' ? (el.value.trim() || x.name) : el.value;
        });
        syncColour(proc);
      }
      env.update();
      return true;
    }
    return false;
  }

  return {actions, change, materialOf, colorsOf, activeColorOf, editColors, colorOptions};
}
