import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {neutralerArbeitsbereich, testArbeitsbereich} from '../tools/e2e/_arbeitsbereich.mjs';

test('GUI-Tests nutzen nie den echten Arbeitsbereich', () => {
  for (const name of fs.readdirSync(new URL('../tools/e2e/', import.meta.url)).filter(n => n.endsWith('.mjs'))) {
    const text = fs.readFileSync(new URL('../tools/e2e/' + name, import.meta.url), 'utf8');
    assert.ok(!text.split('\n').some(zeile => zeile.includes('APPDATA ||') && zeile.includes('workspace.json') && zeile.includes('arbeitsbereich')), name);
  }
});

test('neutraler Testarbeitsbereich ist vollständig; eine fehlende Datei ist ein Fehler', () => {
  const w = neutralerArbeitsbereich('x');
  assert.deepEqual(w.printers.map(p => p.name), ['MK3S-Reprap', 'CR-3D C2-IDEX-Xtend', 'Standarddrucker']);
  assert.ok(fs.existsSync(w.models[0].path));
  assert.throws(() => testArbeitsbereich('gibt-es-nicht.json'), /fehlt/);
});
