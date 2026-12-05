// G-Code-Editor: zeilenbasiert und virtualisiert (nur die sichtbaren Zeilen werden gezeichnet), mit Syntaxfarben, Suchen/Ersetzen, Schichtsprung,
// Prüfung, Neuanalyse mit Vorschau und Zuordnung Zeile ↔ Druckbahn. Gespeichert wird NUR als neue, als „manuell bearbeitet“ gekennzeichnete Datei;
// die Originaldatei wird nie verändert (Rust: gcode_edit.rs). Dateien bis 30 MB. Die Pufferlogik steht in core/gcode-lines.js (getestet).
import {esc} from '../ui/process-dialog.js';
import {LineBuffer, highlight} from '../core/gcode-lines.js';

const LINE_HEIGHT = 18;

/** env: {invoke, notify, confirmRemove, openModal, closeModal, render, sourcePath, showPreview, showPathAtLine, suggestedName, lineToOpen} */
export function createGcodeEditorActions(env) {
  let draft = null; // {source, buffer, cur, find:{line,col,length}|null, issues}
  let kept = null; // beim Schließen gemerkter Stand (ungespeicherte Änderungen), je Quelle
  let framePending = false;
  const $ = selector => document.querySelector(selector);

  const status = (text, bad = false) => { const el = $('[data-gcode-status]'); if (el) { el.textContent = text; el.className = bad ? 'error' : 'meta'; } };
  const view = () => $('[data-gcode-view]');
  const lineInput = () => $('[data-gcode-line]');

  function paint() {
    const el = view(), d = draft;
    if (!el || !d) return;
    const total = d.buffer.length;
    const spacer = el.firstElementChild;
    spacer.style.height = `${total * LINE_HEIGHT}px`;
    const first = Math.max(0, Math.floor(el.scrollTop / LINE_HEIGHT) - 4);
    const last = Math.min(total - 1, Math.ceil((el.scrollTop + el.clientHeight) / LINE_HEIGHT) + 4);
    let html = '';
    for (let i = first; i <= last; i++) {
      const text = d.buffer.lines[i];
      const classes = `gcode-row${i === d.cur ? ' cur' : ''}${d.find?.line === i ? ' hit' : ''}`;
      html += `<div class="${classes}" style="top:${i * LINE_HEIGHT}px" data-action="gcode-edit-row" data-line="${i}"><span class="gcode-ln">${i + 1}</span><span class="gcode-code">${highlight(text) || '&nbsp;'}</span></div>`;
    }
    spacer.innerHTML = html;
    const count = $('[data-gcode-count]');
    if (count) count.textContent = `${total.toLocaleString('de-DE')} Zeilen · Zeile ${d.cur + 1} · Schicht ${d.buffer.layerOf(d.cur)}${d.buffer.dirty ? ' · geändert' : ''}`;
  }
  const schedule = () => { if (framePending) return; framePending = true; requestAnimationFrame(() => { framePending = false; paint(); }); };

  function select(line, {scroll = true, focus = false} = {}) {
    const d = draft; if (!d) return;
    d.cur = Math.max(0, Math.min(d.buffer.length - 1, line));
    const el = view();
    if (scroll && el) {
      const top = d.cur * LINE_HEIGHT;
      if (top < el.scrollTop + LINE_HEIGHT) el.scrollTop = Math.max(0, top - LINE_HEIGHT * 3);
      else if (top + LINE_HEIGHT * 2 > el.scrollTop + el.clientHeight) el.scrollTop = top - el.clientHeight + LINE_HEIGHT * 4;
    }
    const input = lineInput();
    if (input) { input.value = d.buffer.lines[d.cur]; if (focus) { input.focus(); input.select(); } }
    paint();
  }
  /** Zeile in die Mitte der Ansicht holen. */
  function reveal(line) {
    const d = draft, el = view(); if (!d || !el) return;
    d.cur = Math.max(0, Math.min(d.buffer.length - 1, line));
    el.scrollTop = Math.max(0, d.cur * LINE_HEIGHT - el.clientHeight / 2);
    const input = lineInput(); if (input) input.value = d.buffer.lines[d.cur];
    paint();
  }

  /** Eingabezeile übernehmen (ändert die gewählte Zeile, wenn der Text anders ist). */
  function commit() {
    const d = draft, input = lineInput(); if (!d || !input) return;
    if (d.buffer.replaceLine(d.cur, input.value.replace(/[\r\n]+/g, ' '))) status(`Zeile ${d.cur + 1} geändert.`);
  }

  async function open(atLine) {
    const source = env.sourcePath();
    if (!source) return env.notify('Zum Bearbeiten zuerst eine G-Code-Datei öffnen oder die Platte slicen.', true);
    try {
      const restored = kept && kept.source === source;
      const buffer = restored ? kept.buffer : new LineBuffer(await env.invoke('gcode_read_text', {path: source}));
      draft = {source, buffer, cur: restored ? kept.cur : 0, find: null, issues: []};
      env.openModal('gcode-edit');
      env.render();
      setTimeout(() => {
        const line = Number.isInteger(atLine) ? atLine - 1 : draft.cur;
        reveal(line);
        status(restored ? 'Ungespeicherte Änderungen wiederhergestellt.' : `${buffer.length.toLocaleString('de-DE')} Zeilen geladen. Die Originaldatei bleibt unverändert; gespeichert wird als neue Datei.`);
        view()?.focus();
      }, 0);
    } catch (e) { env.notify(String(e), true); }
  }

  async function close() {
    const d = draft; if (!d) return;
    commit();
    if (d.buffer.dirty && !(await env.confirmRemove('Die Änderungen sind nicht gespeichert. Sie bleiben für diese Datei in dieser Sitzung erhalten, bis Sie das Programm schließen. Fenster schließen?', {title: 'G-Code-Editor schließen', ok: 'Schließen'}))) return;
    kept = {source: d.source, buffer: d.buffer, cur: d.cur};
    draft = null; env.closeModal(); env.render();
  }

  function find(forward = true) {
    const d = draft, needle = $('[data-gcode-find]')?.value || '';
    if (!d || !needle) return status('Bitte einen Suchbegriff eingeben.', true);
    commit();
    const col = forward ? (d.find && d.find.line === d.cur ? d.find.col + 1 : 0) : (d.find && d.find.line === d.cur ? d.find.col : d.buffer.lines[d.cur].length);
    const hit = d.buffer.find(needle, d.cur, col, forward);
    if (!hit) { d.find = null; paint(); return status(`„${needle}“ wurde nicht gefunden.`, true); }
    d.find = hit;
    reveal(hit.line);
    status(`Treffer in Zeile ${hit.line + 1}`);
  }
  function replaceOne() {
    const d = draft, needle = $('[data-gcode-find]')?.value || '', replacement = $('[data-gcode-replace]')?.value ?? '';
    if (!d || !needle) return status('Bitte einen Suchbegriff eingeben.', true);
    commit();
    if (!d.find || d.find.line !== d.cur) { find(true); return; }
    const text = d.buffer.lines[d.find.line];
    d.buffer.replaceLine(d.find.line, text.slice(0, d.find.col) + replacement + text.slice(d.find.col + d.find.length));
    const input = lineInput(); if (input && d.find.line === d.cur) input.value = d.buffer.lines[d.cur]; // sonst würde find() den alten Text der Eingabezeile zurückschreiben
    d.find = {line: d.find.line, col: d.find.col + replacement.length - 1, length: 0};
    find(true);
  }
  function replaceAll() {
    const d = draft, needle = $('[data-gcode-find]')?.value || '', replacement = $('[data-gcode-replace]')?.value ?? '';
    if (!d || !needle) return status('Bitte einen Suchbegriff eingeben.', true);
    commit();
    const count = d.buffer.replaceAll(needle, replacement);
    if (!count) return status(`„${needle}“ wurde nicht gefunden.`, true);
    d.find = null; select(d.cur, {scroll: false});
    status(`${count} Stellen ersetzt (mit „Rückgängig“ zurücknehmbar).`);
  }
  function toLayer() {
    const d = draft, n = Number($('[data-gcode-layer]')?.value);
    if (!d || !(n >= 1)) return status('Bitte eine Schichtnummer ab 1 eingeben.', true);
    commit();
    const line = d.buffer.layerLine(n);
    if (line < 0) return status(`Es gibt keine Schicht ${n}.`, true);
    reveal(line);
    status(`Schicht ${n} beginnt in Zeile ${line + 1}`);
  }
  function undo() { const d = draft; if (!d) return; commit(); if (d.buffer.undo()) { select(d.cur, {scroll: false}); status('Rückgängig.'); } else status('Nichts zum Zurücknehmen.'); }
  function redo() { const d = draft; if (!d) return; if (d.buffer.redo()) { select(d.cur, {scroll: false}); status('Wiederholt.'); } else status('Nichts zu wiederholen.'); }

  async function validate() {
    const d = draft; if (!d) return;
    commit(); status('Prüfe …');
    try {
      const issues = await env.invoke('gcode_validate', {text: d.buffer.text()});
      d.issues = issues;
      const list = $('[data-gcode-issues]');
      if (list) list.innerHTML = issues.length ? issues.map(i => `<button class="issue ${i.level === 'Fehler' ? 'bad' : ''}" data-action="gcode-edit-goto" data-line="${i.line}">Zeile ${i.line} · ${esc(i.level)} · ${esc(i.message)}</button>`).join('') : '<span class="meta">Keine Auffälligkeiten.</span>';
      const errors = issues.filter(i => i.level === 'Fehler').length;
      status(`${errors} Fehler, ${issues.length - errors} Hinweise${issues.length >= 200 ? ' (nur die ersten 200)' : ''}.`, errors > 0);
    } catch (e) { status(String(e), true); }
  }

  async function analyse({then} = {}) {
    const d = draft; if (!d) return;
    commit(); status('Analysiere …');
    try {
      const packet = await env.invoke('gcode_preview_text', {text: d.buffer.text()});
      env.showPreview(packet, d.buffer.dirty ? 'Bearbeitet, nicht gespeichert (manuell geändert)' : 'G-Code-Editor: unverändert');
      kept = {source: d.source, buffer: d.buffer, cur: d.cur};
      const line = d.cur + 1;
      draft = null; env.closeModal(); env.render();
      if (then === 'path') env.showPathAtLine(line);
    } catch (e) { status(String(e), true); }
  }

  async function save() {
    const d = draft; if (!d) return;
    commit();
    try {
      const target = await env.invoke('choose_output', {name: env.suggestedName(d.source), extension: 'gcode'});
      if (!target) return;
      const saved = await env.invoke('gcode_save_new', {text: d.buffer.text(), target, source: d.source});
      d.buffer.markSaved();
      status('Als neue Datei gespeichert: ' + saved);
      env.notify('Gespeichert (als „manuell bearbeitet“ gekennzeichnet): ' + saved);
      paint();
    } catch (e) { status(String(e), true); env.notify(String(e), true); }
  }

  function renderDialog() {
    const d = draft;
    if (!d) return '';
    return `<div class="overlay app-dialog-layer"><section class="dialog app-dialog gcode-edit-dialog" role="dialog" aria-modal="true" aria-label="G-Code bearbeiten">
    <div class="dialog-head"><div><h2>G-Code bearbeiten</h2><p class="meta truncate">${esc(d.source)}</p></div></div>
    <div class="dialog-body app-dialog-body">
      <div class="gcode-edit-tools row">
        <input data-gcode-find placeholder="Suchen" aria-label="Suchen"><button data-action="gcode-edit-find-prev" title="Vorheriger Treffer">◀</button><button data-action="gcode-edit-find-next" title="Nächster Treffer">▶</button>
        <input data-gcode-replace placeholder="Ersetzen durch" aria-label="Ersetzen durch"><button data-action="gcode-edit-replace">Ersetzen</button><button data-action="gcode-edit-replace-all">Alle ersetzen</button>
        <input class="num" data-gcode-layer placeholder="Schicht" aria-label="Schichtnummer"><button data-action="gcode-edit-layer">Zur Schicht</button>
        <button data-action="gcode-edit-undo">Rückgängig</button><button data-action="gcode-edit-redo">Wiederholen</button>
      </div>
      <div class="gcode-edit-line row"><label>Zeile</label><input class="grow" data-gcode-line spellcheck="false" aria-label="Gewählte Zeile bearbeiten" placeholder="Zeile wählen und hier bearbeiten (Enter übernimmt)">
        <button data-action="gcode-edit-insert-before">Zeile davor einfügen</button><button data-action="gcode-edit-insert-after">Zeile danach einfügen</button><button data-action="gcode-edit-delete">Zeile löschen</button><button data-action="gcode-edit-path" title="Zeigt die Druckbahn dieser Zeile in der 3D-Vorschau">Bahn anzeigen</button></div>
      <div class="gcode-view" data-gcode-view tabindex="0" aria-label="G-Code"><div class="gcode-spacer"></div></div>
      <p class="meta" data-gcode-count></p>
      <p data-gcode-status class="meta"></p>
      <div class="gcode-issues" data-gcode-issues></div>
    </div>
    <div class="dialog-foot"><span class="meta grow">Änderungen werden nur als neue, gekennzeichnete Datei gespeichert.</span><button data-action="gcode-edit-validate">Prüfen</button><button data-action="gcode-edit-analyse">Neu analysieren und anzeigen</button><button class="primary" data-action="gcode-edit-save">Als neue Datei speichern…</button><button data-action="gcode-edit-close">Schließen</button></div>
  </section></div>`;
  }

  const actions = {
    'open-gcode-editor': () => open(env.lineToOpen?.()),
    'gcode-edit-close': close,
    'gcode-edit-find-next': () => find(true),
    'gcode-edit-find-prev': () => find(false),
    'gcode-edit-replace': replaceOne,
    'gcode-edit-replace-all': replaceAll,
    'gcode-edit-layer': toLayer,
    'gcode-edit-validate': validate,
    'gcode-edit-analyse': () => analyse(),
    'gcode-edit-path': () => analyse({then: 'path'}),
    'gcode-edit-save': save,
    'gcode-edit-undo': undo,
    'gcode-edit-redo': redo,
    'gcode-edit-row': ({el}) => { commit(); select(Number(el.dataset.line), {scroll: false, focus: true}); },
    'gcode-edit-goto': ({el}) => { commit(); const line = Number(el.dataset.line) - 1; reveal(line); select(line, {scroll: false}); },
    'gcode-edit-insert-before': () => { const d = draft; if (!d) return; commit(); d.buffer.insertLine(d.cur, ''); select(d.cur, {focus: true}); },
    'gcode-edit-insert-after': () => { const d = draft; if (!d) return; commit(); d.buffer.insertLine(d.cur + 1, ''); select(d.cur + 1, {focus: true}); },
    'gcode-edit-delete': () => { const d = draft; if (!d) return; d.buffer.removeLine(d.cur); select(Math.min(d.cur, d.buffer.length - 1)); },
  };

  /** Tastatur im Editor: Pfeile, Bild, Pos1/Ende, Strg+Z/Y/F, Enter. */
  document.addEventListener('keydown', event => {
    const d = draft; if (!d) return;
    const target = event.target;
    if (!target?.closest?.('.gcode-edit-dialog')) return;
    const inLine = target === lineInput();
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === 'z' && !event.shiftKey) { event.preventDefault(); undo(); return; }
    if (mod && (event.key.toLowerCase() === 'y' || (event.shiftKey && event.key.toLowerCase() === 'z'))) { event.preventDefault(); redo(); return; }
    if (mod && event.key.toLowerCase() === 'f') { event.preventDefault(); $('[data-gcode-find]')?.focus(); return; }
    if (inLine) {
      if (event.key === 'Enter') { event.preventDefault(); commit(); select(d.cur + 1, {focus: true}); }
      else if (event.key === 'Escape') { event.preventDefault(); lineInput().value = d.buffer.lines[d.cur]; view()?.focus(); }
      else if (event.key === 'ArrowDown') { event.preventDefault(); commit(); select(d.cur + 1, {focus: true}); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); commit(); select(d.cur - 1, {focus: true}); }
      return;
    }
    if (target !== view()) return;
    const page = Math.max(1, Math.floor((view().clientHeight || 300) / LINE_HEIGHT) - 2);
    const move = {ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page}[event.key];
    if (move !== undefined) { event.preventDefault(); commit(); select(d.cur + move); }
    else if (event.key === 'Home') { event.preventDefault(); select(0); }
    else if (event.key === 'End') { event.preventDefault(); select(d.buffer.length - 1); }
    else if (event.key === 'Enter') { event.preventDefault(); lineInput()?.focus(); lineInput()?.select(); }
  });
  // scroll bubbelt nicht: Capture
  document.addEventListener('scroll', event => { if (draft && event.target?.dataset?.gcodeView !== undefined) schedule(); }, true);
  document.addEventListener('focusout', event => { if (draft && event.target === lineInput()) commit(); });

  /** Eingabe in der Zeilenzeile braucht keine Verarbeitung (Übernahme bei Enter/Fokusverlust). */
  function input() {}

  return {actions, input, renderDialog, isOpen: () => Boolean(draft), openAtLine: line => open(line)};
}
