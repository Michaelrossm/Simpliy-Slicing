import test from 'node:test';
import assert from 'node:assert/strict';
import {srtZeit, kurzZeit, kapitelZeit, srt, umbrechen, sprechertext, youtubeText, youtubeDatei, pruefeCues, pruefeKapitel, kapitelListe} from '../tools/video/ausgabe.mjs';

const cues = [
  {start: 0, end: 4, de: 'Willkommen', en: 'Welcome'},
  {start: 4, end: 10.5, de: 'Erster Schritt', en: 'First step'},
];
const kapitel = [{start: 0, de: 'Start', en: 'Start'}, {start: 12, de: 'Mitte', en: 'Middle'}, {start: 40, de: 'Ende', en: 'End'}];

test('Video: Zeitformate', () => {
  assert.equal(srtZeit(83.456), '00:01:23,456');
  assert.equal(srtZeit(0), '00:00:00,000');
  assert.equal(kurzZeit(83.4), '01:23.4');
  assert.equal(kapitelZeit(83), '1:23');
  assert.equal(kapitelZeit(3725), '1:02:05');
});
test('Video: SRT je Sprache, nummeriert und in Reihenfolge', () => {
  const de = srt(cues, 'de').split('\n');
  assert.deepEqual(de.slice(0, 4), ['1', '00:00:00,000 --> 00:00:04,000', 'Willkommen', '']);
  assert.ok(srt(cues, 'en').includes('2\n00:00:04,000 --> 00:00:10,500\nFirst step'));
  assert.equal(umbrechen('eins zwei drei vier fünf sechs sieben acht neun zehn elf zwölf', 20).split('\n').every(z => z.length <= 20), true);
});
test('Video: Sprechertext mit Zeitangaben und verfügbarer Dauer', () => {
  const text = sprechertext(cues, 'de', 'Titel');
  assert.ok(text.includes('[00:00.0 – 00:04.0] (Zeit 4.0 s, 1 Wörter)\nWillkommen'));
  assert.ok(sprechertext(cues, 'en', 'Title').includes('Narration script'));
});
test('Video: YouTube-Angaben mit Kapiteln, Titel und Tags', () => {
  const meta = {titel: {de: 'Stützen', en: 'Supports'}, beschreibung: {de: 'Beschreibung', en: 'Description'}, tags: ['Stützen']};
  const de = youtubeText(meta, kapitel, 'de');
  assert.equal(de.titel, 'Stützen | Simpliy Slicing');
  assert.ok(de.beschreibung.startsWith('Beschreibung\n\nKapitel:\n0:00 Start\n0:12 Mitte\n0:40 Ende'));
  assert.ok(youtubeText(meta, kapitel, 'en').beschreibung.includes('Chapters:'));
  assert.ok(youtubeText(meta, kapitel, 'en').beschreibung.includes('not an official Prusa product'));
  assert.ok(youtubeDatei(meta, kapitel, 'de').includes('## Tags'));
  assert.equal(kapitelListe(kapitel, 'en').split('\n').length, 3);
});
test('Video: Textprüfung meldet fehlende Übersetzung, Überlappung und zu schnelles Lesen', () => {
  assert.deepEqual(pruefeCues(cues, 11), {fehler: [], warnungen: []});
  assert.ok(pruefeCues([{start: 0, end: 2, de: 'a', en: ''}], 5).fehler.some(f => /fehlt/.test(f)));
  assert.ok(pruefeCues([{start: 0, end: 5, de: 'a', en: 'a'}, {start: 3, end: 6, de: 'b', en: 'b'}], 8).fehler.some(f => /überlappen/.test(f)));
  const schnell = pruefeCues([{start: 0, end: 1, de: 'x'.repeat(40), en: 'y'.repeat(40)}], 5);
  assert.ok(schnell.warnungen.some(w => /Zeichen\/s/.test(w)));
  assert.ok(pruefeCues([{start: 0, end: 9, de: 'a', en: 'a'}], 5).fehler.some(f => /nach dem Video/.test(f)));
});
test('Video: YouTube-Kapitel brauchen 0:00, mindestens drei Stück und zehn Sekunden', () => {
  assert.deepEqual(pruefeKapitel(kapitel, 60), []);
  assert.ok(pruefeKapitel(kapitel.slice(0, 2), 60).some(f => /mindestens 3/.test(f)));
  assert.ok(pruefeKapitel([{start: 1, de: 'a', en: 'a'}, ...kapitel.slice(1)], 60).some(f => /0:00/.test(f)));
  assert.ok(pruefeKapitel([{start: 0, de: 'a', en: 'a'}, {start: 5, de: 'b', en: 'b'}, {start: 30, de: 'c', en: 'c'}], 60).some(f => /kürzer als 10/.test(f)));
});
