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

test('app.js: jeder Import zeigt auf eine Datei, die den Namen auch exportiert', async () => {
  const frontend = new URL('../frontend/', import.meta.url);
  const source = (await import('node:fs')).readFileSync(new URL('app.js', frontend), 'utf8');
  const tree = (await import('espree')).parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
  const imports = tree.body.filter(node => node.type === 'ImportDeclaration');
  assert.ok(imports.length > 40, `zu wenige Importe: ${imports.length}`);
  for (const node of imports) {
    const module = await import(new URL(node.source.value, frontend).href);
    for (const specifier of node.specifiers.filter(s => s.type === 'ImportSpecifier')) {
      assert.ok(specifier.imported.name in module, `${node.source.value} exportiert ${specifier.imported.name} nicht`);
    }
  }
});
