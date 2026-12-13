import test from 'node:test';
import assert from 'node:assert/strict';
import {ALL_PAIRS, EXACT, PATTERNS} from '../frontend/ui/i18n-en.js';
import {setLanguagePreference, translate} from '../frontend/ui/i18n.js';

const count = (s) => s.split('{}').length - 1;

test('englische Texte: gleiche Zahl eingesetzter Werte, nichts leer', () => {
  assert.ok(ALL_PAIRS.length > 1000, 'zu wenige Übersetzungen: ' + ALL_PAIRS.length);
  for (const [de, en] of ALL_PAIRS) {
    assert.ok(de.trim() && en.trim(), 'leerer Text: ' + de);
    assert.equal(count(de), count(en), 'Werte-Platzhalter ungleich: ' + de);
  }
});

test('kein deutscher Text ist mehrfach mit verschiedener Übersetzung belegt', () => {
  const seen = new Map();
  const widerspruch = [];
  for (const [de, en] of ALL_PAIRS) {
    if (seen.has(de) && seen.get(de) !== en) widerspruch.push(de);
    seen.set(de, en);
  }
  assert.deepEqual(widerspruch, []);
});

test('Muster und feste Texte werden angewendet', () => {
  setLanguagePreference('en');
  assert.ok(EXACT.size > 800 && PATTERNS.length > 200);
  assert.equal(translate('Bitte zuerst ein Material wählen.'), 'Please select a material first.');
  assert.equal(translate('Prozess „Test“ gespeichert.'), 'Process “Test” saved.');
  assert.equal(translate('  Zeile 12 geändert. '), '  Line 12 changed. ');
  assert.equal(translate('Kopf hier\n Zeile 5 geändert.\nBitte zuerst ein Material wählen.'), 'Kopf hier\n Line 5 changed.\nPlease select a material first.');
  assert.equal(translate('Unbekannter Text hier'), 'Unbekannter Text hier');
  setLanguagePreference('de');
  assert.equal(translate('Zeile 12 geändert.'), 'Zeile 12 geändert.');
});

test('Englisch: Dezimalpunkt vor Einheiten, Listen bleiben', () => {
  setLanguagePreference('en');
  const mm = translate('Düse 0,6 mm');
  assert.ok(mm.includes('0.6 mm') && !mm.includes('0,6'), mm);
  assert.ok(translate('Werte 1,2,3 sind gut').includes('1,2,3'));
});
