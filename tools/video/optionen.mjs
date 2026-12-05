// Reine Hilfen ohne Seiteneffekte: Befehlszeile lesen und ffmpeg-Argumente bauen (getestet in tests/video-optionen.test.mjs).
// Festlegungen für YouTube: konstant 15 FPS, höchstens 1920 × 1080, H.264 High + AAC (stumm), yuv420p, BT.709, faststart.
export const FPS = 15;
export const BREITE = 1920;
export const HOEHE = 1080;
/** Seitenlayout in CSS-Pixeln; mit Skalierung 4/3 ergibt das 1920 × 1080 bei vollständig sichtbarer, gut lesbarer Oberfläche. */
export const LAYOUT = {breite: 1440, hoehe: 810, skala: 4 / 3};
export const STANDARD = {fps: FPS, crf: 23, breite: BREITE, hoehe: HOEHE, preset: 'veryfast', ausgabe: '', exe: '', verbinden: 0, einbrennen: ''};

/** Befehlszeile -> {namen, optionen, liste}. Wirft einen Fehler mit verständlichem Text bei ungültigen Werten. */
export function leseBefehl(argv) {
  const optionen = {...STANDARD};
  const namen = [];
  let liste = false;
  const wert = (i, name) => { if (i + 1 >= argv.length) throw new Error(`${name} braucht einen Wert.`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--crf') optionen.crf = Number(wert(i++, a));
    else if (a === '--preset') optionen.preset = wert(i++, a);
    else if (a === '--ausgabe') optionen.ausgabe = wert(i++, a);
    else if (a === '--exe') optionen.exe = wert(i++, a);
    else if (a === '--verbinden') optionen.verbinden = Number(wert(i++, a));
    else if (a === '--einbrennen') optionen.einbrennen = wert(i++, a);
    else if (a === '--liste') liste = true;
    else if (a.startsWith('--')) throw new Error(`Unbekannte Option ${a}.`);
    else namen.push(a);
  }
  if (!Number.isInteger(optionen.crf) || optionen.crf < 0 || optionen.crf > 51) throw new Error('--crf muss eine ganze Zahl von 0 bis 51 sein (Standard 23).');
  if (optionen.einbrennen && !['de', 'en'].includes(optionen.einbrennen)) throw new Error('--einbrennen muss de oder en sein.');
  return {namen, optionen, liste};
}

/** Welche Szenarien laufen: keine Namen oder „alle“ = alle, sonst die genannten (unbekannte Namen sind ein Fehler). */
export function waehleSzenarien(namen, vorhanden) {
  if (!namen.length || namen.includes('alle')) return [...vorhanden];
  const fehlt = namen.filter(n => !vorhanden.includes(n));
  if (fehlt.length) throw new Error(`Unbekanntes Szenario: ${fehlt.join(', ')}. Vorhanden: ${vorhanden.join(', ') || '–'}.`);
  return namen;
}

/** Screencast-Bilder, die der Browser liefern soll (Browser rendert mit bis zu 60 Hz). */
export const jedesNte = fps => Math.max(1, Math.round(60 / fps));

/**
 * ffmpeg: JPEG-Bilder von stdin mit fester Bildrate zu YouTube-tauglichem MP4.
 * Konstante Bildrate, Keyframe alle 2 s (geschlossene GOPs), BT.709, stumme AAC-Spur (manche Dienste verlangen eine Tonspur), faststart.
 */
export function ffmpegArgumente({fps, crf, breite, hoehe, preset}, datei) {
  return ['-y', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
    '-vf', `scale=${breite}:${hoehe}:force_original_aspect_ratio=decrease:out_color_matrix=bt709:out_range=tv,pad=${breite}:${hoehe}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
    '-c:v', 'libx264', '-preset', preset, '-profile:v', 'high', '-level:v', '4.1', '-crf', String(crf),
    '-r', String(fps), '-fps_mode', 'cfr', '-g', String(fps * 2), '-keyint_min', String(fps * 2), '-sc_threshold', '0', '-bf', '2',
    '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-shortest',
    '-movflags', '+faststart', datei];
}

/** Aus der Ausgabe von `ffmpeg -i datei` die Videoeigenschaften lesen (für die Abnahmeprüfung). */
export function leseStream(text) {
  const video = /Stream #\d+:\d+[^\n]*Video: (\w+)[^\n]*?, (\w+)(?:\([^)]*\))?[^\n]*?, (\d+)x(\d+)[^\n]*?, ([\d.]+) fps/.exec(text);
  const audio = /Stream #\d+:\d+[^\n]*Audio: (\w+)/.exec(text);
  const dauer = /Duration: (\d+):(\d+):([\d.]+)/.exec(text);
  return {
    codec: video?.[1], pixel: video?.[2], breite: Number(video?.[3]), hoehe: Number(video?.[4]), fps: Number(video?.[5]), audio: audio?.[1],
    sekunden: dauer ? Number(dauer[1]) * 3600 + Number(dauer[2]) * 60 + Number(dauer[3]) : 0,
    profil: /Video: h264 \((\w+)\)/.exec(text)?.[1],
  };
}

/** Prüft die Eigenschaften gegen die YouTube-Vorgaben; liefert eine Liste von Abweichungen (leer = in Ordnung). */
export function pruefeStream(s) {
  const fehler = [];
  if (s.codec !== 'h264') fehler.push(`Codec ${s.codec} statt h264`);
  if (s.pixel !== 'yuv420p') fehler.push(`Pixelformat ${s.pixel} statt yuv420p`);
  if (!(s.breite <= BREITE && s.hoehe <= HOEHE && s.breite > 0)) fehler.push(`Größe ${s.breite}x${s.hoehe} außerhalb ${BREITE}x${HOEHE}`);
  if (s.fps !== FPS) fehler.push(`${s.fps} FPS statt ${FPS}`);
  if (s.audio !== 'aac') fehler.push(`Tonspur ${s.audio || 'fehlt'} statt aac`);
  if (s.profil && !['High', 'Main'].includes(s.profil)) fehler.push(`H.264-Profil ${s.profil}`);
  return fehler;
}
