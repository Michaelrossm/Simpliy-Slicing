import test from 'node:test';
import assert from 'node:assert/strict';
import {passendeTests} from '../tools/passende-tests.mjs';

test('Nur passende Tests: Doku nichts, Kalibrierung ohne Rust, Stützen-Rust mit Engine', () => {
  assert.deepEqual(passendeTests(['ENTWICKLUNGSSTAND.md']), {arten: [], e2e: [], engine: []});
  assert.deepEqual(passendeTests(['frontend/ui/calibration.js']), {arten: ['js', 'e2e'], e2e: ['pa-druckbett'], engine: []});
  const rust = passendeTests(['src-tauri\\src\\supports\\job.rs']);
  assert.deepEqual([rust.arten, rust.engine], [['js', 'rust', 'e2e', 'engine'], ['supports::']]);
  assert.deepEqual(passendeTests(['tools/e2e/coasting.mjs']).e2e, ['coasting']);
});
