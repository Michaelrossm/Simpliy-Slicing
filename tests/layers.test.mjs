// Schichtung des Frontends (wie libslic3r gegenüber slic3r/GUI): core/ ist reine Logik und kennt weder ui/ noch actions/ noch app.js.
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const frontend = new URL('../frontend/', import.meta.url);
const list = dir => fs.readdirSync(new URL(dir, frontend)).filter(f => f.endsWith('.js')).map(f => `${dir}${f}`);
const importsOf = file => [...fs.readFileSync(new URL(file, frontend), 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)].map(m => path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1])));

test('core/ importiert nichts aus ui/, actions/ oder app.js', () => {
  const bad = list('core/').flatMap(f => importsOf(f).filter(t => t.startsWith('ui/') || t.startsWith('actions/') || t === 'app.js').map(t => `${f} -> ${t}`));
  assert.deepEqual(bad, []);
});

test('core/ benutzt weder DOM noch three.js', () => {
  const bad = list('core/').filter(f => /\b(document|window)\.|from 'three'|innerHTML/.test(fs.readFileSync(new URL(f, frontend), 'utf8')));
  assert.deepEqual(bad, []);
});

test('actions/ greifen nicht auf app.js zu; alle Importe zeigen auf vorhandene Dateien', () => {
  for (const file of [...list('core/'), ...list('ui/'), ...list('actions/'), 'app.js']) {
    for (const target of importsOf(file)) {
      assert.ok(fs.existsSync(new URL(target, frontend)), `${file}: ${target} fehlt`);
      if (file.startsWith('actions/')) assert.notEqual(target, 'app.js', `${file} importiert app.js`);
    }
  }
});

test('Im Frontend-Stamm liegen nur Wurzel, Brücke und Daten', () => {
  const rootJs = fs.readdirSync(frontend).filter(f => f.endsWith('.js')).sort();
  assert.deepEqual(rootJs, ['app.js', 'tauri-bridge.js']);
});

test('app.js: jede in renderModal aufgerufene Funktion ist definiert oder importiert (schützt vor versehentlich gelöschten Dialogen)', () => {
  const source = fs.readFileSync(new URL('app.js', frontend), 'utf8');
  const start = source.indexOf('function renderModal(){');
  const body = source.slice(start, source.indexOf('\nfunction ', start + 20));
  const called = [...new Set([...body.matchAll(/return\s*([A-Za-z][A-Za-z0-9_.]*)\(/g)].map(m => m[1]))].filter(n => !n.includes('.'));
  const word = name => `(?<![A-Za-z0-9_$])${name}(?![A-Za-z0-9_$])`;
  const defined = name => new RegExp(`function\\s+${word(name)}|const\\s+${word(name)}|const\\s*\\{[^}]*${word(name)}|import\\s*\\{[^}]*${word(name)}[^}]*\\}\\s*from`).test(source);
  assert.ok(called.length >= 6, `zu wenige Dialoge gefunden: ${called}`);
  assert.deepEqual(called.filter(name => !defined(name)), []);
});
