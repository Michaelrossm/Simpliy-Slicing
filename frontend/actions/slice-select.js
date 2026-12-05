// Fenster „Prozesse zur Vorbereitung auswählen“: erscheint beim Slicen, wenn es mehrere Prozesse für den Drucker gibt (Logik: core/slice-selection.js).
import {esc} from '../ui/process-dialog.js';
import {multiProcess} from '../core/slice-selection.js';

/** env: {render, openModal, closeModal} */
export function createSliceSelectActions(env) {
  let draft = null; // {cands, ids:Set, mode, clearance, models, processes, activeId, resolve}

  /** @returns {Promise<{ids, mode, clearance}|null>} null bei Abbrechen */
  function ask({cands, choice, models, processes, activeId, head = {}}) {
    return new Promise(resolve => {
      draft = {head, cands, ids: new Set(choice.ids), mode: choice.mode, clearance: choice.clearance, models, processes, activeId, resolve};
      env.openModal('slice-select');
      env.render();
    });
  }

  const multi = () => multiProcess(draft.models, draft.processes, draft.activeId, [...draft.ids]);

  function finish(result) {
    const d = draft;
    draft = null;
    env.closeModal();
    env.render();
    d?.resolve(result);
  }

  function renderDialog() {
    const d = draft;
    if (!d) return '';
    const many = multi();
    const rows = d.cands.map(c => `<label class="check list-row"><input type="checkbox" data-slice-process="${esc(c.id)}" ${d.ids.has(c.id) ? 'checked' : ''}> <span class="truncate grow">${esc(c.name)}</span></label>`).join('');
    return `<div class="overlay app-dialog-layer"><section class="dialog app-dialog slice-select-dialog" role="dialog" aria-modal="true" aria-label="Prozesse zur Vorbereitung auswählen">
    <div class="dialog-head"><div><h2>Prozesse zur Vorbereitung auswählen</h2></div></div>
    <div class="dialog-body app-dialog-body">
      <fieldset><legend>Prozessauswahl</legend>
        <div class="dlg-text">Wählen Sie die Prozesse aus, die für diesen Druck verwendet werden sollen:</div>
        <div class="left-items slice-select-list">${rows}</div>
        <div class="button-row"><button data-action="slice-select-all">Alles auswählen</button><button data-action="slice-select-none">Nichts auswählen</button></div>
      </fieldset>
      <fieldset><legend>Druckmodus</legend>
        <div class="dlg-text">Wählen Sie den gewünschten Druckmodus aus (nur Multi-Prozess-Drucke):</div>
        <label class="check"><input type="radio" name="slice-mode" data-slice-mode="continuous" ${d.mode === 'continuous' ? 'checked' : ''} ${many ? '' : 'disabled'}> Kontinuierlicher Druck (Schicht für Schicht)</label>
        <label class="check"><input type="radio" name="slice-mode" data-slice-mode="sequential" ${d.mode === 'sequential' ? 'checked' : ''} ${many ? '' : 'disabled'}> Sequentieller Druck (Bauteil nach Bauteil)</label>
        <div class="zone-row"><label>Maximale Räumungshöhe</label><input class="num" data-slice-clearance value="${esc(String(d.clearance))}" ${many && d.mode === 'sequential' ? '' : 'disabled'}> mm</div>
        <p class="meta">${d.head?.height ? `Räumungshöhe laut Drucker: ${esc(String(d.head.height))} mm` : 'Der Drucker hat keine Räumungshöhe hinterlegt – bitte angeben.'}${d.head?.radius ? `, Räumungsradius laut Drucker: ${esc(String(d.head.radius))} mm (Abstand prüft die Engine)` : ''}. Sequentiell nutzt „Objekte nacheinander drucken“ der Engine: erst ein Bauteil fertig, dann das nächste (die Reihenfolge bestimmt die Engine). Die Räumungshöhe ist die Höhe, die der Druckkopf über fertigen Teilen einhalten muss.</p>
      </fieldset>
      ${d.ids.size ? '' : '<p class="error">Bitte mindestens einen Prozess wählen.</p>'}
    </div>
    <div class="dialog-foot"><span class="grow"></span><button class="primary" data-action="slice-select-ok" ${d.ids.size ? '' : 'disabled'}>OK</button><button data-action="slice-select-cancel">Abbrechen</button></div>
  </section></div>`;
  }

  const actions = {
    'slice-select-ok'() {
      if (!draft?.ids.size) return;
      const clearance = Number(String(draft.clearance).replace(',', '.'));
      if (draft.mode === 'sequential' && multi() && !(clearance > 0)) return env.notify('Die Räumungshöhe muss größer als 0 sein.', true);
      finish({ids: draft.cands.filter(c => draft.ids.has(c.id)).map(c => c.id), mode: multi() ? draft.mode : 'continuous', clearance: clearance > 0 ? clearance : draft.clearance});
    },
    'slice-select-cancel'() { finish(null); },
    'slice-select-all'() { draft.ids = new Set(draft.cands.map(c => c.id)); env.render(); },
    'slice-select-none'() { draft.ids = new Set(); env.render(); },
  };

  /** Änderung eines Feldes im Fenster; true, wenn das Ereignis hierher gehört. */
  function change(el) {
    if (!draft) return false;
    if (el.dataset.sliceProcess !== undefined) {
      if (el.checked) draft.ids.add(el.dataset.sliceProcess); else draft.ids.delete(el.dataset.sliceProcess);
      env.render();
      return true;
    }
    if (el.dataset.sliceMode !== undefined) { draft.mode = el.dataset.sliceMode; env.render(); return true; }
    if (el.dataset.sliceClearance !== undefined) { draft.clearance = el.value; return true; }
    return false;
  }

  /** Tippen: nur den Entwurf nachführen (Fokus bleibt). */
  function input(el) { if (draft && el?.dataset?.sliceClearance !== undefined) draft.clearance = el.value; }

  return {actions, ask, change, input, renderDialog};
}
