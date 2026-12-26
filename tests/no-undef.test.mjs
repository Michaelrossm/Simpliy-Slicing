// `check:js` sieht nur Syntaxfehler. Hier fällt auf, wenn ein Name benutzt wird, den es nicht gibt (z. B. nach dem Verschieben).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {ESLint} from 'eslint';

test('Oberfläche benutzt nur Namen, die es gibt', async () => {
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const results = await new ESLint({cwd}).lintFiles(['frontend']);
  assert.ok(results.length > 50, `zu wenige Dateien geprüft: ${results.length}`);
  assert.deepEqual(results.flatMap(r => r.messages.map(m => `${r.filePath}:${m.line} ${m.message}`)), []);
});
