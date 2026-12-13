// Aufbau der englischen Übersetzung aus den Paar-Dateien. {} im deutschen Text steht für einen eingesetzten Wert (wird zum Muster).
import {PAIRS_A} from './i18n-en-a.js';
import {PAIRS_B} from './i18n-en-b.js';
import {PAIRS_C} from './i18n-en-c.js';
import {PAIRS_D, PAIRS_E} from './i18n-en-d.js';
import {PAIRS_F} from './i18n-en-f.js';
import {PAIRS_G} from './i18n-en-g.js';
import {PAIRS_H} from './i18n-en-h.js';
import {PAIRS_I} from './i18n-en-i.js';
import {PAIRS_J} from './i18n-en-j.js';

export const ALL_PAIRS = [PAIRS_A, PAIRS_B, PAIRS_C, PAIRS_D, PAIRS_E, PAIRS_F, PAIRS_G, PAIRS_H, PAIRS_I, PAIRS_J].flat();

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Feste Texte: deutscher Text → englischer Text. */
export const EXACT = new Map();
/** Texte mit eingesetzten Werten: {re, key, parts}. */
export const PATTERNS = [];

for (const [de, en] of ALL_PAIRS) {
  if (!de.includes('{}')) { EXACT.set(de, en); continue; }
  const parts = de.split('{}');
  const key = parts.reduce((a, b) => (b.length > a.length ? b : a), '');
  PATTERNS.push({re: new RegExp('^' + parts.map(esc).join('([\\s\\S]*?)') + '$'), key, en});
}
// Längere (spezifischere) Muster zuerst.
PATTERNS.sort((a, b) => b.key.length - a.key.length);

/** Setzt die Fundstellen eines Musters in den englischen Text ein; Werte, die selbst ein fester Text sind, werden mit übersetzt. */
export function fill(en, groups, lookup = v => EXACT.get(v)) {
  let i = 0;
  return en.replace(/\{\}/g, () => { const v = groups[i++] ?? ''; return lookup(v) ?? v; });
}

/** Lange feste Texte (ab 40 Zeichen), längste zuerst: für gemischte Texte, in denen ein deutscher Satz in einem anderen Text steht. */
export const LONG = [...EXACT].filter(([de]) => de.length >= 24).sort((a, b) => b[0].length - a[0].length);
