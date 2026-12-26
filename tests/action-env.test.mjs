// Module bekommen alles über `env` (actionEnv in app.js). Ein dort fehlender Name fiele erst beim Klick auf.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as espree from 'espree';

const frontend = new URL('../frontend/', import.meta.url);
const read = name => fs.readFileSync(new URL(name, frontend), 'utf8');
const parse = source => espree.parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const child of Object.values(node)) for (const item of [child].flat()) if (item && typeof item.type === 'string') walk(item, visit);
}

test('jeder env-Zugriff der Module steht in actionEnv, Zuweisungen haben einen Setter', () => {
  const app = parse(read('app.js'));
  const known = new Set(), writable = new Set(), factories = new Set(), modules = new Map();
  walk(app, node => {
    if (node.type === 'VariableDeclarator' && node.id.name === 'actionEnv') {
      for (const p of node.init.properties) { known.add(p.key.name); if (p.kind !== 'get') writable.add(p.key.name); }
    }
    if (node.type === 'CallExpression' && node.arguments.length === 1 && node.arguments[0].name === 'actionEnv') factories.add(node.callee.name);
    if (node.type === 'ImportDeclaration') for (const s of node.specifiers) modules.set(s.local.name, node.source.value);
  });
  assert.ok(factories.size >= 25, `zu wenige Module: ${factories.size}`);
  const problems = [];
  for (const factory of factories) {
    const file = modules.get(factory);
    assert.ok(file, factory);
    const use = (node, write) => {
      if (node?.type !== 'MemberExpression' || node.object.name !== 'env' || node.computed) return;
      const name = node.property.name;
      if (!known.has(name)) problems.push(`${file}: env.${name} fehlt`);
      else if (write && !writable.has(name)) problems.push(`${file}: env.${name} hat keinen Setter`);
    };
    walk(parse(read(file)), node => {
      use(node, false);
      if (node.type === 'AssignmentExpression') use(node.left, true);
      if (node.type === 'UpdateExpression') use(node.argument, true);
    });
  }
  assert.deepEqual([...new Set(problems)], []);
});
