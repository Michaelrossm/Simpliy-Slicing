import test from 'node:test';
import assert from 'node:assert/strict';
import {leseBefehl, waehleSzenarien, jedesNte, ffmpegArgumente, leseStream, pruefeStream, STANDARD, LAYOUT, FPS} from '../tools/video/optionen.mjs';

test('Video: Standard ist Full HD, 15 FPS, CRF 23', () => {
  const {optionen, namen} = leseBefehl([]);
  assert.deepEqual([optionen.breite, optionen.hoehe, optionen.fps, optionen.crf], [1920, 1080, 15, 23]);
  assert.deepEqual(namen, []);
  assert.equal(FPS, 15);
});
test('Video: Layout ergibt genau 1920 x 1080 Bildpunkte', () => {
  assert.equal(Math.round(LAYOUT.breite * LAYOUT.skala), 1920);
  assert.equal(Math.round(LAYOUT.hoehe * LAYOUT.skala), 1080);
});
test('Video: Optionen werden geprüft', () => {
  assert.throws(() => leseBefehl(['--fps', '30']), /Unbekannte/);
  assert.throws(() => leseBefehl(['--crf', '70']), /--crf/);
  assert.throws(() => leseBefehl(['--einbrennen', 'fr']), /de oder en/);
  assert.throws(() => leseBefehl(['--crf']), /Wert/);
  assert.equal(leseBefehl(['--einbrennen', 'en']).optionen.einbrennen, 'en');
});
test('Video: Szenarien einzeln oder alle', () => {
  const alle = ['a', 'b'];
  assert.deepEqual(waehleSzenarien([], alle), alle);
  assert.deepEqual(waehleSzenarien(['alle'], alle), alle);
  assert.deepEqual(waehleSzenarien(['b'], alle), ['b']);
  assert.throws(() => waehleSzenarien(['x'], alle), /Unbekanntes Szenario: x/);
});
test('Video: ffmpeg-Argumente sind YouTube-tauglich', () => {
  assert.equal(jedesNte(15), 4);
  const text = ffmpegArgumente(STANDARD, 'x.mp4').join(' ');
  for (const teil of ['libx264', '-crf 23', '-framerate 15', '-r 15', '-fps_mode cfr', '-g 30', '-profile:v high', 'yuv420p', 'bt709', '-c:a aac', '+faststart']) assert.ok(text.includes(teil), teil);
  assert.ok(text.endsWith('x.mp4'));
});
test('Video: Abnahme erkennt Abweichungen von den Vorgaben', () => {
  const gut = 'Duration: 00:01:05.30, start: 0.000000\n  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080 [SAR 1:1 DAR 16:9], 300 kb/s, 15 fps, 15 tbr\n  Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz, stereo, fltp';
  const s = leseStream(gut);
  assert.deepEqual([s.codec, s.pixel, s.breite, s.hoehe, s.fps, s.audio, s.profil], ['h264', 'yuv420p', 1920, 1080, 15, 'aac', 'High']);
  assert.equal(s.sekunden, 65.3);
  assert.deepEqual(pruefeStream(s), []);
  assert.ok(pruefeStream({...s, fps: 10}).some(f => /FPS/.test(f)));
  assert.ok(pruefeStream({...s, breite: 3840, hoehe: 2160}).some(f => /Größe/.test(f)));
  assert.ok(pruefeStream({...s, audio: undefined}).some(f => /Tonspur/.test(f)));
});
