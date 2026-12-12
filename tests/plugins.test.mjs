import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gcodeReport} from '../frontend/core/plugin-report.js';
import {createPluginPanel} from '../frontend/ui/plugin-panel.js';

const manifest = name => JSON.parse(fs.readFileSync(new URL(`../plugins-examples/${name}/plugin.json`, import.meta.url), 'utf8'));
const preview = {layers: [{z: 0.2, end: 1}, {z: 0.4, end: 3}], roles: ['Perimeter'], summary: {time: '5m', weight: '40 g'},
  data: {role: [0, 0, 0], speed: [30, 60, 90], from: [0, 0, 0, 0, 0, 0, 0, 0, 0], to: [10, 0, 0, 10, 0, 0, 10, 0, 0]}};

test('G-Code-Statistik liest die Vorschau und ändert sie nicht', () => {
  const metrics = manifest('gcode-statistik').contributes.views[0].blocks.find(b => b.type === 'gcodeReport').metrics;
  const before = JSON.stringify(preview);
  const report = gcodeReport(preview, metrics, {pricePerKg: 25});
  const row = name => report.rows.find(r => r[0] === name)[1];
  assert.equal(row('Schichten'), '2');
  assert.match(row('Materialkosten'), /^1 /);
  assert.equal(row('Höchste Sollgeschwindigkeit'), '90 mm/s');
  assert.deepEqual(report.tables[0].rows, [['Perimeter', '0,03 m']]);
  assert.equal(report.tables[1].rows[0][2], '2');
  assert.equal(JSON.stringify(preview), before);
  assert.equal(gcodeReport(null, metrics), null);
});

test('Texte aus Paketen werden nie als HTML ausgegeben, fehlerhafte Ansichten bleiben im Fenster', async () => {
  const evil = {id: 'x.y', name: '<img src=x onerror=alert(1)>', version: '1.0.0', author: 'a', description: '<script>1</script>', status: 'aktiviert', enabled: true, permissions: [], errors: [],
    contributes: {menu: [{title: 'Los', view: 'v'}], views: [{id: 'v', title: 'T', blocks: [{type: 'templates'}]}], calibrationTemplates: null}};
  Object.defineProperty(evil.contributes, 'calibrationTemplates', {get() { throw Error('kaputt'); }});
  const panel = createPluginPanel({invoke: async () => ({plugins: [evil], apiVersion: 1, folder: 'f'}), rerender: () => {}, preview: () => null});
  await panel.open();
  assert.ok(!/<script>|<img/.test(panel.render()));
  await panel.action('plugin-view', {dataset: {id: 'x.y', view: 'v'}});
  assert.match(panel.render(), /meldet einen Fehler: kaputt/);
});

test('Plugin-Verwaltung behandelt keine Erweiterung anhand ihrer Kennung besonders', () => {
  for (const file of ['../src-tauri/src/plugins.rs', '../frontend/ui/plugin-panel.js', '../frontend/core/plugin-report.js'])
    assert.ok(!/simpliy\.beispiel/.test(fs.readFileSync(new URL(file, import.meta.url), 'utf8')), file);
});
