// Aufnahme des Chromium-Screencasts (WebView2 der Simpliy-App) direkt in ffmpeg: keine Bilddateien auf der Platte, wenig RAM.
// Der Browser liefert Bilder nur bei Änderungen und höchstens mit fps-Takt; ein Zeitgeber schreibt das jeweils letzte Bild mit fester Rate.
// Layout: 1440 × 810 CSS-Pixel mit Skalierung 4/3 = 1920 × 1080 Bildpunkte (Oberfläche größer und lesbar).
import {spawn} from 'node:child_process';
import {ffmpegArgumente, jedesNte, LAYOUT} from './optionen.mjs';

export async function starteAufnahme({page, ffmpeg, datei, fps, crf, breite, hoehe, preset}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', {width: LAYOUT.breite, height: LAYOUT.hoehe, deviceScaleFactor: LAYOUT.skala, mobile: false});
  const kodierer = spawn(ffmpeg, ffmpegArgumente({fps, crf, breite, hoehe, preset}, datei), {stdio: ['pipe', 'ignore', 'inherit']});
  const ende = new Promise(resolve => kodierer.on('close', resolve));
  kodierer.stdin.on('error', () => {});

  let letztes = null, geschrieben = 0, laeuft = true, pauseBeginn = 0;
  let start = Date.now();
  cdp.on('Page.screencastFrame', ({data, sessionId}) => {
    letztes = Buffer.from(data, 'base64');
    cdp.send('Page.screencastFrameAck', {sessionId}).catch(() => {});
  });
  const takt = setInterval(() => {
    if (!letztes || !laeuft || pauseBeginn) return;
    const faellig = Math.floor((Date.now() - start) / 1000 * fps);
    // Stockt ffmpeg, wird gewartet statt Speicher zu füllen; die Zeitachse holt der nächste Takt auf
    for (let n = 0; geschrieben < faellig && n < fps; n++, geschrieben++) {
      if (kodierer.stdin.writableLength >= 8 * letztes.length) break;
      kodierer.stdin.write(letztes);
    }
  }, Math.max(20, Math.floor(500 / fps)));

  await cdp.send('Page.startScreencast', {format: 'jpeg', quality: 80, maxWidth: breite, maxHeight: hoehe, everyNthFrame: jedesNte(fps)});
  return {
    /** Aufnahmezeit in Sekunden (ohne angehaltene Zeit) = Zeit im fertigen Video. */
    zeit: () => ((pauseBeginn || Date.now()) - start) / 1000,
    /** Aufnahme anhalten (Wartezeiten wie Downloads werden im Video übersprungen). */
    pausiere() { if (!pauseBeginn) pauseBeginn = Date.now(); },
    setzeFort() { if (pauseBeginn) { start += Date.now() - pauseBeginn; pauseBeginn = 0; } },
    async stopp() {
      this.setzeFort();
      laeuft = false;
      clearInterval(takt);
      await cdp.send('Page.stopScreencast').catch(() => {});
      await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
      kodierer.stdin.end();
      const code = await ende;
      await cdp.detach().catch(() => {});
      return {bilder: geschrieben, sekunden: (Date.now() - start) / 1000, code};
    },
  };
}
