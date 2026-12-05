import {test} from 'node:test';
import assert from 'node:assert/strict';
import {textureFits, modelFits, usableModel} from '../frontend/ui/bed-decor.js';
import {STLLoader} from '../frontend/vendor/addons/loaders/STLLoader.js';

const bed = (w, d) => ({minX: 0, maxX: w, minY: 0, maxY: d});

test('Herstellergrafik nur bei passendem Bett', () => {
  assert.ok(textureFits(bed(250, 210), 710.1, 596.7));
  assert.ok(textureFits(bed(248, 205), 705.8, 582.3));
  assert.ok(!textureFits(bed(250, 210), 360, 360));
  assert.ok(!textureFits(bed(250, 210), 0, 0));
  assert.ok(modelFits(bed(250, 210), 254));
  assert.ok(modelFits(bed(180, 180), 189.6));
  assert.ok(!modelFits(bed(250, 210), 365));
  assert.ok(!modelFits(bed(300, 300), 254));
});

test('beschädigte Bettmodelle werden verworfen, gültige gezeigt', () => {
  const load = text => { try { const g = new STLLoader().parse(new TextEncoder().encode(text).buffer); g.computeBoundingBox(); return usableModel(g); } catch { return false; } };
  assert.ok(load('solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid a\n'));
  assert.ok(!load('kaputt'));
  assert.ok(!load('solid a\nendsolid a\n'));
  assert.ok(!load('x'.repeat(200)));
});
