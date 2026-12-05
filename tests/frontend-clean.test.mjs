import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('keine Sicherungsdateien in der ausgelieferten Oberfläche (sie würden in die EXE eingebaut)', () => {
  const found = fs.readdirSync(new URL('../frontend/', import.meta.url), {recursive: true}).filter(name => /\.(bak|orig|tmp)$/i.test(String(name)));
  assert.deepEqual(found, []);
});
