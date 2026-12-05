// Zeilenbasierter Puffer für den G-Code-Editor: auch große Dateien (Millionen Zeilen) bleiben bedienbar, weil die Oberfläche nur die
// sichtbaren Zeilen zeichnet. Enthält Syntaxfarben, Suchen/Ersetzen, Schichtindex und einen Verlauf (Rückgängig/Wiederholen).
// Reine Funktionen, ohne Zugriff auf die Oberfläche (Tests: tests/gcode-lines.test.mjs).

const ESCAPES = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'};
export const escapeHtml = text => text.replace(/[&<>"]/g, c => ESCAPES[c]);

/** Eine Zeile als HTML mit Syntaxfarben (Befehl, Achsen, Extrusion, Vorschub, Kommentar, Markierungen der Engine). */
export function highlight(line) {
  if (!line) return '';
  const semicolon = line.indexOf(';');
  const code = semicolon === -1 ? line : line.slice(0, semicolon);
  const comment = semicolon === -1 ? '' : line.slice(semicolon);
  let html = '';
  if (code) {
    html = escapeHtml(code).replace(/^(\s*)([GMT]\d+(?:\.\d+)?|[A-Z_][A-Z0-9_]*)(?=\s|$)|([XYZ])(-?\d*\.?\d+)|(E)(-?\d*\.?\d+)|(F)(-?\d*\.?\d+)|([IJRSPQ])(-?\d*\.?\d+)/g,
      (all, lead, command, ax, axv, e, ev, f, fv, other, otherv) => {
        if (command) return `${lead}<span class="gc-cmd">${command}</span>`;
        if (ax) return `<span class="gc-ax">${ax}</span><span class="gc-num">${axv}</span>`;
        if (e) return `<span class="gc-e">${e}</span><span class="gc-num">${ev}</span>`;
        if (f) return `<span class="gc-f">${f}</span><span class="gc-num">${fv}</span>`;
        return `<span class="gc-p">${other}</span><span class="gc-num">${otherv}</span>`;
      });
  }
  if (comment) {
    const marker = /^;(?:LAYER_CHANGE|TYPE:|WIPE_START|WIPE_END|BEFORE_LAYER_CHANGE|AFTER_LAYER_CHANGE)/.test(comment);
    html += `<span class="${marker ? 'gc-mark' : 'gc-comment'}">${escapeHtml(comment)}</span>`;
  }
  return html;
}

export class LineBuffer {
  /** @param {string} text */
  constructor(text) {
    this.lines = String(text).split('\n');
    this.undoStack = [];
    this.redoStack = [];
    this.saved = 0; // Länge des Verlaufs beim letzten Speichern/Laden
    this.layers = null;
  }

  get length() { return this.lines.length; }
  text() { return this.lines.join('\n'); }
  /** Seit dem Laden verändert? */
  get dirty() { return this.undoStack.length !== this.saved; }
  markSaved() { this.saved = this.undoStack.length; }

  /** Gleichartige Änderungen in einem Verlaufsschritt: Liste von {i, removed, added}. */
  apply(splices) {
    for (const s of splices) this.lines.splice(s.i, s.removed.length, ...s.added);
    this.undoStack.push(splices);
    this.redoStack.length = 0;
    this.layers = null;
    if (this.undoStack.length > 200) { this.undoStack.shift(); this.saved = Math.max(-1, this.saved - 1); }
  }

  replaceLine(i, text) {
    if (this.lines[i] === text) return false;
    this.apply([{i, removed: [this.lines[i]], added: [text]}]);
    return true;
  }
  insertLine(i, text = '') { this.apply([{i, removed: [], added: [text]}]); }
  removeLine(i) {
    if (this.lines.length <= 1) { this.replaceLine(0, ''); return; }
    this.apply([{i, removed: [this.lines[i]], added: []}]);
  }

  undo() {
    const step = this.undoStack.pop();
    if (!step) return false;
    for (const s of [...step].reverse()) this.lines.splice(s.i, s.added.length, ...s.removed);
    this.redoStack.push(step);
    this.layers = null;
    return true;
  }
  redo() {
    const step = this.redoStack.pop();
    if (!step) return false;
    for (const s of step) this.lines.splice(s.i, s.removed.length, ...s.added);
    this.undoStack.push(step);
    this.layers = null;
    return true;
  }

  /** Nächster Treffer (Groß-/Kleinschreibung egal) ab (line, col) vorwärts oder rückwärts, mit Umlauf. */
  find(needle, line, col, forward = true) {
    if (!needle) return null;
    const key = needle.toLowerCase(), n = this.lines.length;
    for (let step = 0; step <= n; step++) {
      const i = forward ? (line + step) % n : (line - step + n * 2) % n;
      const text = this.lines[i].toLowerCase();
      let at;
      if (step === 0) at = forward ? text.indexOf(key, col) : (col > 0 ? text.lastIndexOf(key, col - 1) : -1);
      else at = forward ? text.indexOf(key) : text.lastIndexOf(key);
      if (at !== -1) return {line: i, col: at, length: needle.length};
    }
    return null;
  }

  /** Alle Treffer ersetzen (ein Verlaufsschritt). Rückgabe: Anzahl der Ersetzungen. */
  replaceAll(needle, replacement) {
    if (!needle) return 0;
    const key = needle.toLowerCase();
    const splices = []; let count = 0;
    for (let i = 0; i < this.lines.length; i++) {
      const line = this.lines[i];
      const lower = line.toLowerCase();
      if (!lower.includes(key)) continue;
      let out = '', last = 0, at;
      while ((at = lower.indexOf(key, last)) !== -1) { out += line.slice(last, at) + replacement; last = at + needle.length; count++; }
      splices.push({i, removed: [line], added: [out + line.slice(last)]});
    }
    if (splices.length) this.apply(splices);
    return count;
  }

  /** Zeilennummer (ab 0) des Beginns der n-ten Schicht (ab 1) oder -1. */
  layerLine(n) {
    if (!this.layers) { this.layers = []; for (let i = 0; i < this.lines.length; i++) if (this.lines[i].startsWith(';LAYER_CHANGE')) this.layers.push(i); }
    return this.layers[n - 1] ?? -1;
  }
  /** Nummer (ab 1) der Schicht, zu der die Zeile gehört (0 vor der ersten Schicht). */
  layerOf(line) {
    this.layerLine(1);
    let lo = 0, hi = this.layers.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.layers[mid] <= line) lo = mid + 1; else hi = mid; }
    return lo;
  }
}
