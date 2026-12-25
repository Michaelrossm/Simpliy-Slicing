import test from 'node:test';
import assert from 'node:assert/strict';
import {PIXEL_BUDGET, renderRatio} from '../frontend/core/render-budget.js';

test('small views stay at double resolution, large views are capped by the pixel budget', () => {
  assert.equal(renderRatio(900, 600), 2);
  const large = renderRatio(2560, 1369);
  assert.ok(large < 2 && large > 1);
  assert.ok(2560 * 1369 * large * large <= PIXEL_BUDGET + 1);
});

test('never coarser than the screen itself and safe for empty sizes', () => {
  assert.equal(renderRatio(3840, 2160, 1.5), 1.5);
  assert.equal(renderRatio(3840, 2160, 1), 1);
  assert.equal(renderRatio(0, 0), 2);
});
