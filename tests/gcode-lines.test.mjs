import test from 'node:test';
import assert from 'node:assert/strict';
import {LineBuffer, highlight, escapeHtml} from '../frontend/core/gcode-lines.js';

test('Syntaxfarben: Befehl, Achsen, Extrusion, Vorschub, Kommentar und Markierungen; HTML wird maskiert', () => {
  const html = highlight('G1 X10.5 Y-3 E.04 F1800 ; Kommentar <b>');
  assert.match(html, /<span class="gc-cmd">G1<\/span>/);
  assert.match(html, /<span class="gc-ax">X<\/span><span class="gc-num">10\.5<\/span>/);
  assert.match(html, /<span class="gc-ax">Y<\/span><span class="gc-num">-3<\/span>/);
  assert.match(html, /<span class="gc-e">E<\/span><span class="gc-num">\.04<\/span>/);
  assert.match(html, /<span class="gc-f">F<\/span><span class="gc-num">1800<\/span>/);
  assert.match(html, /<span class="gc-comment">; Kommentar &lt;b&gt;<\/span>/);
  assert.match(highlight(';LAYER_CHANGE'), /gc-mark/);
  assert.match(highlight(';TYPE:Perimeter'), /gc-mark/);
  assert.equal(highlight(''), '');
  assert.equal(escapeHtml('<a href="x">&'), '&lt;a href=&quot;x&quot;&gt;&amp;');
  assert.doesNotMatch(highlight('M104 S210 ; <script>'), /<script>/);
  assert.match(highlight('SET_PRESSURE_ADVANCE ADVANCE=0.04'), /gc-cmd">SET_PRESSURE_ADVANCE/);
});

test('Puffer: Zeilen, Ersetzen, Einfügen, Löschen mit Rückgängig und Wiederholen; Speicherstand', () => {
  const b = new LineBuffer('G1 X1\nG1 X2\nG1 X3');
  assert.equal(b.length, 3);
  assert.equal(b.dirty, false);
  assert.equal(b.replaceLine(1, 'G1 X20'), true);
  assert.equal(b.replaceLine(1, 'G1 X20'), false, 'unverändert: kein Schritt');
  b.insertLine(1, '; neu');
  b.removeLine(0);
  assert.equal(b.text(), '; neu\nG1 X20\nG1 X3');
  assert.equal(b.dirty, true);
  assert.ok(b.undo() && b.undo() && b.undo());
  assert.equal(b.text(), 'G1 X1\nG1 X2\nG1 X3');
  assert.equal(b.dirty, false);
  assert.equal(b.undo(), false);
  assert.ok(b.redo() && b.redo());
  assert.equal(b.text(), 'G1 X1\n; neu\nG1 X20\nG1 X3', 'zwei Schritte wiederholt: ersetzt und eingefügt');
  b.markSaved();
  assert.equal(b.dirty, false);
  b.insertLine(0, 'x');
  assert.equal(b.dirty, true);
  b.redo(); // nichts zu wiederholen
  b.removeLine(0);
  b.removeLine(0); b.removeLine(0); b.removeLine(0);
  assert.equal(b.length, 1, 'die letzte Zeile bleibt als leere Zeile');
});

test('Puffer: Suchen vorwärts und rückwärts mit Umlauf, Groß-/Kleinschreibung egal', () => {
  const b = new LineBuffer('alpha\nBeta beta\ngamma');
  assert.deepEqual(b.find('BETA', 0, 0), {line: 1, col: 0, length: 4});
  assert.deepEqual(b.find('beta', 1, 1), {line: 1, col: 5, length: 4});
  assert.deepEqual(b.find('beta', 1, 6), {line: 1, col: 0, length: 4}, 'Umlauf an den Anfang');
  assert.deepEqual(b.find('beta', 1, 5, false), {line: 1, col: 0, length: 4});
  assert.deepEqual(b.find('gamma', 0, 0, false), {line: 2, col: 0, length: 5}, 'rückwärts mit Umlauf');
  assert.equal(b.find('delta', 0, 0), null);
  assert.equal(b.find('', 0, 0), null);
});

test('Puffer: Alle ersetzen ist ein Verlaufsschritt und ändert nur betroffene Zeilen', () => {
  const b = new LineBuffer(';LAYER_CHANGE\nG1 X1\n;LAYER_CHANGE\n;layer_change x ;LAYER_CHANGE');
  assert.equal(b.replaceAll(';layer_change', ';X'), 4);
  assert.equal(b.text(), ';X\nG1 X1\n;X\n;X x ;X');
  assert.equal(b.undoStack.length, 1);
  assert.ok(b.undo());
  assert.equal(b.text(), ';LAYER_CHANGE\nG1 X1\n;LAYER_CHANGE\n;layer_change x ;LAYER_CHANGE');
  assert.equal(b.replaceAll('gibt es nicht', 'x'), 0);
  assert.equal(b.undoStack.length, 0);
});

test('Puffer: Schichtindex und Zuordnung Zeile → Schicht, auch nach Änderungen', () => {
  const b = new LineBuffer('M83\n;LAYER_CHANGE\nG1 X1\n;LAYER_CHANGE\nG1 X2\nG1 X3');
  assert.equal(b.layerLine(1), 1);
  assert.equal(b.layerLine(2), 3);
  assert.equal(b.layerLine(3), -1);
  assert.deepEqual([0, 1, 2, 3, 5].map(i => b.layerOf(i)), [0, 1, 1, 2, 2]);
  b.insertLine(0, '; kopf');
  assert.equal(b.layerLine(1), 2, 'Index wird nach Änderungen neu aufgebaut');
});

test('Große Dateien: eine Million Zeilen laden, suchen und ersetzen bleibt schnell', () => {
  const lines = []; for (let i = 0; i < 1_000_000; i++) lines.push(i % 500 === 0 ? ';LAYER_CHANGE' : `G1 X${(i % 200).toFixed(3)} Y${(i % 190).toFixed(3)} E.${String(i % 1000).padStart(5, '0')}`);
  const t0 = performance.now();
  const b = new LineBuffer(lines.join('\n'));
  assert.equal(b.length, 1_000_000);
  assert.equal(b.layerLine(1000), 499_500);
  assert.deepEqual(b.find('X199.000', 0, 0)?.line, 199);
  assert.equal(b.replaceAll(';LAYER_CHANGE', ';L'), 2000);
  assert.equal(b.undo(), true);
  assert.ok(performance.now() - t0 < 6000, `${(performance.now() - t0).toFixed(0)} ms`);
});
