import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Doppelte Schlüssel überschreiben sich in JavaScript still: der erste Eintrag wirkt nie.
test('Übersetzungstabelle hat keine doppelten Schlüssel', () => {
  const quelle = fs.readFileSync(new URL('../frontend/ui/i18n.js', import.meta.url), 'utf8');
  const start = quelle.indexOf('const en = {');
  const tabelle = quelle.slice(start, quelle.indexOf('\n};', start));
  const schluessel = [...tabelle.matchAll(/(?:[{,]|^)\s*'((?:[^'\\\n]|\\.)*)'\s*:/gm)].map(m => m[1]);
  assert.ok(schluessel.length > 50, 'Tabelle nicht erkannt');
  assert.deepEqual(schluessel.filter((k, i) => schluessel.indexOf(k) !== i), []);
});
