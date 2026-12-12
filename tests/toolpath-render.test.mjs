import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../frontend/vendor/build/three.module.js';
import {ToolpathRenderer, rampColour} from '../frontend/ui/toolpath-render.js';

// Künstliche Vorschau: 30 Schichten mit je 200 zufälligen Segmenten (fester Startwert).
function preview() {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const layers = [], from = [], to = [], width = [], height = [], role = [], speed = [];
  let count = 0;
  for (let l = 0; l < 30; l++) {
    for (let k = 0; k < 200; k++) {
      const z = 0.2 * (l + 1), x = rnd() * 100, y = rnd() * 100;
      from.push(x, y, z); to.push(x + rnd() * 10 - 5, y + rnd() * 10 - 5, z);
      width.push(0.45); height.push(0.2); role.push(k % 3); speed.push(rnd() * 100);
      count++;
    }
    layers.push({end: count, travelEnd: 0});
  }
  return {roles: ['A', 'B', 'C'], layers, count, data: {from: Float32Array.from(from), to: Float32Array.from(to), width: Float32Array.from(width), height: Float32Array.from(height), role: Uint8Array.from(role), speed: Float32Array.from(speed), roleCounts: new Uint32Array(90), travel: new Float32Array(0)}};
}

// Bisheriges Verfahren: alle Segmente bis zur letzten Schicht durchsuchen.
function bruteForce(r, ray) {
  const u = r.mesh.material.uniforms, out = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), p = new THREE.Vector3();
  for (let i = 0; i < r.mesh.geometry.instanceCount; i++) {
    const layer = r.info[i * 3];
    if (layer < u.uFirst.value || (u.uRole.value >= 0 && r.info[i * 3 + 1] !== u.uRole.value)) continue;
    if (layer === u.uLast.value && r.info[i * 3 + 2] > u.uMove.value) continue;
    const {from, to, height, width} = r.data, drop = height[i] / 2;
    a.set(from[i * 3], from[i * 3 + 1], from[i * 3 + 2] - drop);
    b.set(to[i * 3], to[i * 3 + 1], to[i * 3 + 2] - drop);
    if (ray.distanceSqToSegment(a, b, p) <= (width[i] / 2) ** 2) out.push(i);
  }
  return out;
}

test('Auswahl mit der Maus: Schichtindex findet genau dieselben Bahnen wie die vollständige Suche', () => {
  const r = new ToolpathRenderer(preview(), {A: '#ff0000', B: '#00ff00', C: '#0000ff'});
  const caster = new THREE.Raycaster();
  let total = 0;
  for (const options of [{layer: 29, metric: 'type'}, {layer: 12, single: true, metric: 'type'}, {layer: 20, minLayer: 5, role: 'B', metric: 'type'}, {layer: 15, move: 50, metric: 'type'}]) {
    r.show(options);
    for (let k = 0; k < 60; k++) {
      caster.ray.origin.set(k * 1.7, 100 - k * 1.3, 50);
      caster.ray.direction.set(Math.sin(k) * 0.3, Math.cos(k) * 0.3, -1).normalize();
      const hits = [];
      r.raycast(caster, hits);
      const expected = bruteForce(r, caster.ray);
      assert.deepEqual(hits.map(h => h.index).sort((x, y) => x - y), expected, JSON.stringify(options));
      total += expected.length;
    }
  }
  assert.ok(total > 20, `genug Treffer geprüft: ${total}`);
});

test('Einfärben über die Farbtabelle entspricht dem bisherigen Farbverlauf (höchstens eine Stufe Abweichung)', () => {
  const p = preview();
  const r = new ToolpathRenderer(p, {A: '#ff0000', B: '#00ff00', C: '#0000ff'});
  r.paint('speed', 'all');
  const out = r.mesh.geometry.getAttribute('beadColour').array;
  const {min, max} = r.range('speed', 'all');
  for (let i = 0; i < p.count; i += 37) {
    const rgb = rampColour((p.data.speed[i] - min) / (max - min)).map(v => Math.round(v * 255));
    for (let a = 0; a < 3; a++) assert.ok(Math.abs(out[i * 3 + a] - rgb[a]) <= 2, `${i}/${a}: ${out[i * 3 + a]} vs ${rgb[a]}`);
  }
  r.paint('type', 'all');
  assert.deepEqual([...out.slice(0, 3)], [255, 0, 0]);
});
