// Dialog „Prozesse vergleichen“: links und rechts je ein Prozess, nur die Unterschiede, Werte einzeln übernehmen.
import {esc} from '../ui/process-dialog.js';
import {differences, shownValue, adoptValue, restoreValue} from '../core/process-compare.js';
import {PLACE, TABS} from '../core/settings-layout.js';
import {resetToBase} from '../core/process-variants.js';

/** env: siehe actionEnv in app.js. */
export function createProcessCompareActions(env) {
  let left = '', right = '';
  let adopted = new Map(); // Schlüssel -> {targetId, before}

  const list = () => env.visibleProcesses(env.state.processes).filter(p => p.values);
  const find = id => list().find(p => p.id === id);
  const label = key => PLACE.get(key)?.label || env.catalogByKey.get(key)?.label || key;
  const rank = key => { const at = TABS.indexOf(PLACE.get(key)?.tab); return at < 0 ? TABS.length : at; };
  const cell = (proc, key) => { const value = shownValue(proc, key, env.catalogByKey); return value === null ? '–' : esc(value.length > 80 ? `${value.slice(0, 80)} …` : value); };
  const select = (side, chosen) => `<select data-compare="${side}">${list().map(p => `<option value="${esc(p.id)}" ${p.id === chosen ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`;

  function renderDialog() {
    const a = find(left), b = find(right);
    let body = '';
    if (a && b) {
      const printers = [env.printerOf(a)?.name || 'kein Drucker', env.printerOf(b)?.name || 'kein Drucker'];
      const keys = [...new Set([...differences(a, b, env.catalogByKey), ...adopted.keys()])].sort((x, y) => rank(x) - rank(y) || label(x).localeCompare(label(y)));
      let tab = null;
      const rows = keys.map(key => {
        const head = PLACE.get(key)?.tab || 'Weitere';
        const title = head === tab ? '' : `<tr class="compare-tab"><th colspan="4">${esc(tab = head)}</th></tr>`;
        const buttons = adopted.has(key)
          ? `<button data-action="compare-undo" data-key="${esc(key)}">Zurücknehmen</button>`
          : `<button data-action="compare-adopt" data-key="${esc(key)}" data-to="right" title="Nach rechts übernehmen">→</button><button data-action="compare-adopt" data-key="${esc(key)}" data-to="left" title="Nach links übernehmen">←</button>`;
        return `${title}<tr class="${adopted.has(key) ? 'done' : ''}"><td>${esc(label(key))}</td><td>${cell(a, key)}</td><td class="compare-move">${buttons}</td><td>${cell(b, key)}</td></tr>`;
      }).join('');
      body = `${printers[0] !== printers[1] ? `<p class="warn-text">Die Prozesse verwenden verschiedene Drucker: ${esc(printers[0])} / ${esc(printers[1])}</p>` : ''}
        ${rows ? `<table class="assign-table compare-table">${rows}</table>` : '<p>Die beiden Prozesse haben die gleichen Werte.</p>'}`;
    }
    const pick = `<div class="compare-pick">${select('left', left)}<span>↔</span>${select('right', right)}</div>`;
    return env.shell('Prozesse vergleichen', 'Nur die Unterschiede', `${pick}${body}`);
  }

  function change(el) {
    const side = el.dataset.compare;
    if (!side) return false;
    if (side === 'left') left = el.value;
    else right = el.value;
    adopted = new Map();
    env.render();
    return true;
  }

  const actions = {
    'compare-processes'() {
      const all = list();
      if (all.length < 2) return env.notify('Zum Vergleichen braucht es mindestens zwei Prozesse.', true);
      const marked = env.markedProcesses().filter(id => find(id));
      left = marked.length > 1 ? marked[0] : find(env.state.active_process_id)?.id || all[0].id;
      right = marked.length > 1 ? marked[1] : all.find(p => p.id !== left).id;
      adopted = new Map();
      env.openModal('compare-processes');
      env.render();
    },
    'compare-base'({proc}) {
      if (!proc.variant || !find(proc.variant.base)) return;
      left = proc.variant.base;
      right = proc.id;
      adopted = new Map();
      env.openModal('compare-processes');
      env.render();
    },
    'compare-adopt'({el}) {
      const a = find(left), b = find(right), key = el.dataset.key;
      if (!a || !b || a === b) return;
      const [source, target] = el.dataset.to === 'right' ? [a, b] : [b, a];
      adopted.set(key, {targetId: target.id, before: adoptValue(source, target, key)});
      // Von der Basis in die Variante: der Wert folgt wieder der Basis.
      if (target.variant?.base === source.id) resetToBase(target, env.state.processes, key);
      env.update();
    },
    'compare-undo'({el}) {
      const key = el.dataset.key, step = adopted.get(key), target = step && find(step.targetId);
      if (!target) return;
      restoreValue(target, key, step.before);
      adopted.delete(key);
      env.update();
    },
  };
  return {actions, change, renderDialog};
}
