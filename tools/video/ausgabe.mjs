// Reine Textausgaben aus Szenario-Daten (ohne Seiteneffekte, getestet in tests/video-ausgabe.test.mjs):
// SRT-Untertitel, Sprechertexte mit Zeitangaben, YouTube-Titel/-Beschreibung/-Kapitel und die automatischen Textprüfungen.
export const SPRACHEN = ['de', 'en'];
const NAMEN = {de: 'Deutsch', en: 'English'};

const zwei = n => String(Math.floor(n)).padStart(2, '0');
/** 83.456 -> 00:01:23,456 (SRT) */
export function srtZeit(sek) {
  const ms = Math.round(Math.max(0, sek) * 1000);
  return `${zwei(ms / 3600000)}:${zwei((ms / 60000) % 60)}:${zwei((ms / 1000) % 60)},${String(ms % 1000).padStart(3, '0')}`;
}
/** 83.4 -> 01:23.4 (Sprechertext) */
export function kurzZeit(sek) {
  const s = Math.max(0, sek);
  return `${zwei(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}
/** 83 -> 1:23, 3725 -> 1:02:05 (YouTube-Kapitel) */
export function kapitelZeit(sek) {
  const s = Math.floor(Math.max(0, sek));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${zwei((s / 60) % 60)}:${zwei(s % 60)}` : `${Math.floor(s / 60)}:${zwei(s % 60)}`;
}

/** SRT-Datei: Nummer, Zeitspanne, Text in höchstens zwei Zeilen (Zeilenumbruch an Wortgrenzen). */
export function srt(cues, sprache) {
  return cues.filter(c => c[sprache]).map((c, i) => `${i + 1}\n${srtZeit(c.start)} --> ${srtZeit(c.end)}\n${umbrechen(c[sprache])}\n`).join('\n');
}
export function umbrechen(text, breite = 42) {
  const woerter = String(text).split(/\s+/), zeilen = [''];
  for (const w of woerter) {
    const z = zeilen.length - 1;
    if (zeilen[z] && (zeilen[z] + ' ' + w).length > breite) zeilen.push(w); else zeilen[z] = zeilen[z] ? `${zeilen[z]} ${w}` : w;
  }
  return zeilen.join('\n');
}

/** Sprechertext: je Textstelle Zeitspanne, verfügbare Sekunden und Wortzahl (für das Einsprechen). */
export function sprechertext(cues, sprache, titel) {
  const kopf = sprache === 'de'
    ? `# Sprechertext (${NAMEN[sprache]}): ${titel}\n\nZeitangaben [mm:ss.s – mm:ss.s] gelten für das fertige Video. „Zeit“ ist die verfügbare Sprechdauer.\n`
    : `# Narration script (${NAMEN[sprache]}): ${titel}\n\nTimes [mm:ss.s – mm:ss.s] refer to the finished video. "Time" is the available speaking duration.\n`;
  const zeilen = cues.filter(c => c[sprache]).map(c => {
    const dauer = c.end - c.start;
    return `[${kurzZeit(c.start)} – ${kurzZeit(c.end)}] (${sprache === 'de' ? 'Zeit' : 'Time'} ${dauer.toFixed(1)} s, ${woerter(c[sprache])} ${sprache === 'de' ? 'Wörter' : 'words'})\n${c[sprache]}\n`;
  });
  return `${kopf}\n${zeilen.join('\n')}`;
}
export const woerter = text => String(text).trim().split(/\s+/).filter(Boolean).length;

/** Kapitelliste im YouTube-Format („0:00 Titel“). */
export const kapitelListe = (kapitel, sprache) => kapitel.map(k => `${kapitelZeit(k.start)} ${k[sprache]}`).join('\n');

/** Titel, Beschreibung (mit Kapiteln), Schlagwörter für YouTube. */
export function youtubeText(meta, kapitel, sprache) {
  const fuss = sprache === 'de'
    ? 'Simpliy Slicing ist ein eigenständiges Programm und kein offizielles Prusa-Produkt. Als externer Slicing-Kern startet es das unveränderte PrusaSlicer 3.0 (AGPLv3, Prusa Research und Mitwirkende).'
    : 'Simpliy Slicing is a standalone program and not an official Prusa product. As its external slicing engine it runs the unmodified PrusaSlicer 3.0 (AGPLv3, Prusa Research and contributors).';
  const kapitelKopf = sprache === 'de' ? 'Kapitel' : 'Chapters';
  const titel = `${meta.titel[sprache]} | Simpliy Slicing`;
  const tags = [...new Set(['Simpliy Slicing', '3D-Druck', '3D printing', 'Slicer', ...(meta.tags || [])])];
  const beschreibung = `${meta.beschreibung[sprache]}\n\n${kapitelKopf}:\n${kapitelListe(kapitel, sprache)}\n\n${fuss}\n\n${tags.filter(t => !/\s/.test(t)).slice(0, 3).map(t => '#' + t.replace(/[^\p{L}\p{N}]/gu, '')).join(' ')}`;
  return {titel, beschreibung, tags};
}

/** Textform der YouTube-Angaben für eine Datei. */
export function youtubeDatei(meta, kapitel, sprache) {
  const y = youtubeText(meta, kapitel, sprache);
  return `# YouTube (${NAMEN[sprache]})\n\n## ${sprache === 'de' ? 'Titel' : 'Title'}\n${y.titel}\n\n## ${sprache === 'de' ? 'Beschreibung' : 'Description'}\n${y.beschreibung}\n\n## Tags\n${y.tags.join(', ')}\n`;
}

/**
 * Automatische Prüfung der Textstellen. `fehler` brechen die Erstellung ab, `warnungen` stehen im Bericht.
 * Lesegeschwindigkeit nach üblichen Untertitelregeln (höchstens 17 Zeichen/s), Sprechtempo höchstens 3 Wörter/s.
 */
export function pruefeCues(cues, dauer) {
  const fehler = [], warnungen = [];
  let vorher = 0;
  for (const c of cues) {
    for (const s of SPRACHEN) if (!c[s]) fehler.push(`Übersetzung (${s}) fehlt bei „${c.de || c.en}“`);
    if (!(c.end > c.start)) fehler.push(`Textstelle ohne Dauer bei ${kurzZeit(c.start)}: „${c.de}“`);
    if (c.start < vorher - 1e-6) fehler.push(`Textstellen überlappen bei ${kurzZeit(c.start)}`);
    vorher = c.end;
    if (c.end > dauer + 0.5) fehler.push(`Textstelle endet nach dem Video (${kurzZeit(c.end)} > ${kurzZeit(dauer)})`);
    for (const s of SPRACHEN) {
      const t = c[s] || '', d = c.end - c.start;
      if (d > 0 && t.length / d > 17.5) warnungen.push(`Lesegeschwindigkeit ${(t.length / d).toFixed(1)} Zeichen/s (${s}) bei ${kurzZeit(c.start)}`);
      if (d > 0 && woerter(t) / d > 3) warnungen.push(`Sprechtempo ${(woerter(t) / d).toFixed(1)} Wörter/s (${s}) bei ${kurzZeit(c.start)}`);
    }
  }
  return {fehler, warnungen};
}

/** YouTube-Kapitel: bei 0:00 beginnen, mindestens drei, jedes mindestens zehn Sekunden. */
export function pruefeKapitel(kapitel, dauer) {
  const fehler = [];
  if (kapitel.length < 3) fehler.push(`Nur ${kapitel.length} Kapitel (YouTube braucht mindestens 3)`);
  if (kapitel[0] && kapitel[0].start > 0.01) fehler.push('Erstes Kapitel beginnt nicht bei 0:00');
  kapitel.forEach((k, i) => {
    const ende = kapitel[i + 1]?.start ?? dauer;
    if (ende - k.start < 10) fehler.push(`Kapitel „${k.de}“ ist kürzer als 10 s (${(ende - k.start).toFixed(1)} s)`);
    if (!k.de || !k.en) fehler.push(`Kapitelübersetzung fehlt bei „${k.de || k.en}“`);
  });
  return fehler;
}
