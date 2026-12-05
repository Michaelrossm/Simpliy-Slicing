// Grundfunktionen für Szenarien (deutsche Namen). Direkte Selektoren (data-action, data-field, Klassen), keine Bildanalyse.
// Zeiger, Untertitel und Karten sind Overlays in der Seite und nur während der Aufnahme vorhanden.
// Jede Textstelle trägt Deutsch UND Englisch; daraus entstehen SRT, Sprechertexte und YouTube-Angaben (siehe ausgabe.mjs).
const warte = ms => new Promise(resolve => setTimeout(resolve, ms));

const OVERLAY_CSS = `
  #video-cursor{position:fixed;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(255,210,60,.55);
    border:2px solid #ffd23c;z-index:2147483640;pointer-events:none;transition:left .6s ease-in-out,top .6s ease-in-out,transform .15s}
  #video-cursor.down{transform:scale(.7)}
  /* Dauerbewegung: Ohne Änderung im Bild liefert der Screencast keine neuen Bilder, stehende Dialoge erschienen dann verspätet. */
  #video-takt{position:fixed;left:0;bottom:0;width:6px;height:2px;background:#3d5573;z-index:2147483647;pointer-events:none;animation:video-takt .4s linear infinite alternate}
  @keyframes video-takt{from{transform:translateX(0)}to{transform:translateX(24px)}}
  #video-caption{position:fixed;left:50%;bottom:48px;transform:translateX(-50%);max-width:80%;padding:10px 20px;background:rgba(15,20,28,.88);
    color:#fff;font:600 22px/1.35 system-ui,sans-serif;border-radius:10px;z-index:2147483641;pointer-events:none;opacity:0;transition:opacity .3s;text-align:center}
  #video-caption.show{opacity:1}
  .video-highlight{outline:3px solid #ffd23c !important;outline-offset:3px;border-radius:4px}
  #video-card{position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;
    background:linear-gradient(135deg,#141c27,#243447);color:#fff;font-family:system-ui,sans-serif;text-align:center;padding:40px}
  #video-card img{height:96px;width:auto}
  #video-card h1{margin:6px 0 0;font:700 46px/1.2 system-ui,sans-serif;max-width:1000px}
  #video-card h2{margin:0;font:400 28px/1.3 system-ui,sans-serif;color:#b8c7d9;max-width:1000px}
  #video-card p{margin:0;font:400 20px/1.4 system-ui,sans-serif;color:#8ea2b8}
  #video-thumb{position:fixed;left:0;right:0;bottom:0;z-index:2147483647;padding:26px 40px 30px;display:flex;align-items:center;gap:22px;
    background:linear-gradient(0deg,rgba(10,15,22,.96),rgba(10,15,22,.82));color:#fff;font-family:system-ui,sans-serif}
  #video-thumb img{height:72px} #video-thumb b{font:800 54px/1.1 system-ui,sans-serif}`;

export async function installiereOverlay(page) {
  await page.evaluate(css => {
    if (document.getElementById('video-cursor')) return;
    document.head.append(Object.assign(document.createElement('style'), {id: 'video-style', textContent: css}));
    document.body.append(Object.assign(document.createElement('div'), {id: 'video-cursor'}), Object.assign(document.createElement('div'), {id: 'video-caption'}), Object.assign(document.createElement('div'), {id: 'video-takt'}));
  }, OVERLAY_CSS);
}

export async function entferneOverlay(page) {
  await page.evaluate(() => ['video-cursor', 'video-caption', 'video-takt', 'video-style', 'video-card', 'video-thumb'].forEach(id => document.getElementById(id)?.remove())).catch(() => {});
}

/** Hülle um window.__TAURI__ (core.invoke ist schreibgeschützt, window.__TAURI__ selbst nicht): feste Antworten und Mitschnitt von Aufrufen. */
async function bruecke(page) {
  await page.evaluate(() => {
    if (window.__video) return;
    const v = (window.__video = {antworten: {}, log: {}, beobachtet: new Set()});
    const original = window.__TAURI__;
    const invoke = (name, args) => {
      if (v.beobachtet.has(name)) (v.log[name] ||= []).push(JSON.parse(JSON.stringify(args ?? null)));
      return name in v.antworten ? Promise.resolve(v.antworten[name]) : original.core.invoke(name, args);
    };
    window.__TAURI__ = {...original, core: {...original.core, invoke}};
  });
}

/** Werkzeugkasten für ein Szenario. `schnell` = ohne Zeigerfahrten und Pausen (zum Testen der Abläufe). */
export function erstelleWerkzeuge(page, {schnell = false, aufnahme = null, einbrennen = ''} = {}) {
  const daten = {cues: [], kapitel: [], vorschau: {}, lesbarkeit: {kleinste: Infinity, klein: new Map(), ziele: new Map(), pruefungen: 0}};
  let cue = null;
  const zeit = () => (aufnahme ? aufnahme.zeit() : 0);
  const pause = ms => (schnell ? warte(0) : warte(ms));
  /** Mindestdauer einer Textstelle nach Lesezeit (15 Zeichen je Sekunde, mindestens 1,5 s). */
  const mindest = c => Math.max(1.5, Math.max(c.de.length, c.en.length) / 15 + 0.3);

  const mitte = async ziel => {
    if (typeof ziel === 'object') return ziel;
    const stelle = page.locator(ziel).first();
    await stelle.scrollIntoViewIfNeeded({timeout: 15000}).catch(() => {});
    const box = await stelle.boundingBox();
    if (!box) throw new Error(`Element nicht sichtbar: ${ziel}`);
    return {x: box.x + box.width / 2, y: box.y + box.height / 2};
  };
  const setzeZeiger = ({x, y}) => page.evaluate(([x, y]) => Object.assign(document.getElementById('video-cursor').style, {left: `${x}px`, top: `${y}px`}), [x, y]);
  const zeiger = (cls, an) => page.evaluate(([c, a]) => document.getElementById('video-cursor').classList.toggle(c, a), [cls, an]);

  async function schliesseCue() {
    if (!cue) return;
    const rest = cue.start + mindest(cue) - zeit();
    if (rest > 0 && !schnell) await warte(rest * 1000);
    cue.end = zeit();
    daten.cues.push(cue);
    cue = null;
  }
  const zeigeText = text => page.evaluate(t => { const el = document.getElementById('video-caption'); if (el) { el.textContent = t; el.classList.toggle('show', !!t); } }, text);

  /** Lesbarkeit der Oberfläche: kleinste wirksame Schriftgröße in Bildpunkten des fertigen Videos (Seitenskalierung eingerechnet). */
  async function pruefeLesbarkeit() {
    const r = await page.evaluate(() => {
      const skala = window.devicePixelRatio || 1, klein = {};
      let kleinste = Infinity;
      for (const el of document.querySelectorAll('body *')) {
        if (!el.childNodes.length || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
        const box = el.getBoundingClientRect();
        if (box.width < 2 || box.height < 2 || box.bottom < 0 || box.right < 0 || box.top > innerHeight || box.left > innerWidth) continue;
        const stil = getComputedStyle(el);
        if (stil.visibility === 'hidden' || stil.display === 'none' || Number(stil.opacity) === 0 || el.closest('#video-caption,#video-card,#video-thumb')) continue;
        const px = parseFloat(stil.fontSize) * skala;
        kleinste = Math.min(kleinste, px);
        if (px < 13) { const name = el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/)[0] : ''); klein[name] = Math.min(klein[name] ?? 99, px); }
      }
      return {kleinste, klein};
    });
    daten.lesbarkeit.pruefungen++;
    daten.lesbarkeit.kleinste = Math.min(daten.lesbarkeit.kleinste, r.kleinste);
    for (const [name, px] of Object.entries(r.klein)) daten.lesbarkeit.klein.set(name, Math.min(daten.lesbarkeit.klein.get(name) ?? 99, px));
  }

  const v = {
    page,
    daten,
    zeit,
    warte: pause,
    /** Lange Wartezeit überspringen: Aufnahme anhalten, `aktion` abwarten, Aufnahme fortsetzen. */
    async uebersprungen(aktion) {
      aufnahme?.pausiere();
      try { return await aktion(); } finally { aufnahme?.setzeFort(); }
    },
    /** Wartet, bis ein Element sichtbar ist (statt fester Zeiten). */
    warteAuf: (selector, ms = 15000) => page.locator(selector).first().waitFor({state: 'visible', timeout: ms}),
    /** Wartet, bis ein Ausdruck in der Seite wahr wird (z. B. Text im Element). */
    warteBis: (ausdruck, arg, ms = 15000) => page.waitForFunction(ausdruck, arg, {timeout: ms}),
    /** Textstelle in Deutsch und Englisch; steht bis zur nächsten Textstelle (ms = Mindestdauer, 0 = nur die Lesezeit). */
    async untertitel(de, en, ms = 3000) {
      if (typeof en !== 'string' || !en) throw new Error(`Englischer Text fehlt: „${de}“`);
      await schliesseCue();
      cue = {start: zeit(), de, en};
      await pruefeLesbarkeit();
      if (einbrennen) await zeigeText(einbrennen === 'en' ? en : de);
      if (ms) await pause(ms);
    },
    async untertitelAus() {
      await pruefeLesbarkeit();
      await schliesseCue();
      if (einbrennen) await zeigeText('');
      await pause(300);
    },
    /** Kapitelmarke (YouTube-Kapitel) an dieser Stelle. */
    kapitel(de, en) {
      if (!de || !en) throw new Error(`Kapitel braucht Deutsch und Englisch: „${de || en}“`);
      daten.kapitel.push({start: zeit(), de, en});
    },
    /** Vollbild-Karte (Intro/Outro) mit Logo, Titel und Untertitel; gleiches Aussehen in allen Videos. */
    async karte({titel, zeile = null, fuss = null}, ms = 4000) {
      await schliesseCue();
      cue = {start: zeit(), de: titel.de, en: titel.en};
      await page.evaluate(([t, z, f]) => {
        document.getElementById('video-card')?.remove();
        const el = document.createElement('div');
        el.id = 'video-card';
        const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
        el.innerHTML = `<img src="assets/logo.png" alt=""><h1>${esc(t.de)}</h1><h2>${esc(t.en)}</h2>${z ? `<p>${esc(z.de)}<br>${esc(z.en)}</p>` : ''}${f ? `<p>${esc(f)}</p>` : ''}`;
        document.body.append(el);
      }, [titel, zeile, fuss]);
      await pause(ms);
      await schliesseCue();
      await page.evaluate(() => document.getElementById('video-card')?.remove());
    },
    /** Vorschaubild (Thumbnail) vom aktuellen Bild mit Titel, deutsch und englisch. Die Aufnahme steht dabei still. */
    async vorschaubild(titel) {
      aufnahme?.pausiere();
      try {
        for (const sprache of ['de', 'en']) {
          await page.evaluate(([text]) => {
            document.getElementById('video-thumb')?.remove();
            const el = document.createElement('div');
            el.id = 'video-thumb';
            el.innerHTML = `<img src="assets/logo.png" alt=""><b></b>`;
            el.querySelector('b').textContent = text;
            document.body.append(el);
          }, [titel[sprache]]);
          await warte(250);
          daten.vorschau[sprache] = await page.screenshot({type: 'png'});
        }
        await page.evaluate(() => document.getElementById('video-thumb')?.remove());
        await warte(300);
      } finally { aufnahme?.setzeFort(); }
    },
    /** Zeiger sichtbar zu Element oder {x, y} bewegen. */
    async zeigerZu(ziel) { await setzeZeiger(await mitte(ziel)); await pause(650); },
    /** Zeiger hinbewegen und klicken. */
    async klick(ziel, {pause: nach = 500} = {}) {
      const punkt = await mitte(ziel);
      await v.zeigerZu(punkt);
      await zeiger('down', true);
      await page.mouse.click(punkt.x, punkt.y);
      await zeiger('down', false);
      await pause(nach);
    },
    /** Element kurz hervorheben. */
    async zeige(selector, ms = 1500) {
      await v.zeigerZu(selector);
      const el = page.locator(selector).first();
      // Lesbarkeit des erklärten Elements: wirksame Schriftgröße im fertigen Bild
      const px = await el.evaluate(e => { const s = e.querySelector('*') ? Math.min(...[e, ...e.querySelectorAll('*')].filter(n => [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim())).map(n => parseFloat(getComputedStyle(n).fontSize))) : parseFloat(getComputedStyle(e).fontSize); return s * (window.devicePixelRatio || 1); }).catch(() => NaN);
      if (Number.isFinite(px)) daten.lesbarkeit.ziele.set(selector, px);
      await el.evaluate(e => e.classList.add('video-highlight'));
      await pause(ms);
      await el.evaluate(e => e.classList.remove('video-highlight'));
    },
    /** Wert in ein Feld schreiben (löst change aus wie echte Eingabe). */
    async eingabe(selector, text) {
      await v.klick(selector, {pause: 200});
      const el = page.locator(selector).first();
      await el.fill(String(text));
      await el.dispatchEvent('change');
      await pause(500);
    },
    /** Text Zeichen für Zeichen tippen (sichtbar), z. B. in Namensfelder. */
    async tippe(selector, text, {verzoegerung = 70} = {}) {
      await v.klick(selector, {pause: 200});
      await page.keyboard.type(String(text), {delay: schnell ? 0 : verzoegerung});
      await pause(400);
    },
    /** Auswahlfeld (select) wählen: Zeiger hin, Wert setzen (löst change aus). */
    async waehle(selector, wert) {
      await v.zeigerZu(selector);
      await page.locator(selector).first().selectOption(String(wert));
      await pause(600);
    },
    /** Schieberegler (input type=range) auf einen Wert stellen und die Eingabeereignisse der Oberfläche auslösen. */
    async setzeRegler(selector, wert, ms = 800) {
      await v.zeigerZu(selector);
      await page.locator(selector).first().evaluate((el, w) => { el.value = String(w); el.dispatchEvent(new Event('input', {bubbles: true})); el.dispatchEvent(new Event('change', {bubbles: true})); }, wert);
      await pause(ms);
    },
    taste: async (name, ms = 300) => { await page.keyboard.press(name); await pause(ms); },
    /** Sichtbaren Text eines Elements lesen (für Prüfungen am tatsächlichen Programmzustand). */
    lies: selector => page.locator(selector).first().innerText(),
    /** Mit gedrückter Maustaste von a nach b ziehen ({x, y} oder Selektor). */
    async ziehe(von, nach, schritte = 20) {
      const a = await mitte(von), b = await mitte(nach);
      await v.zeigerZu(a);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      for (let k = 1; k <= schritte; k++) {
        const x = a.x + (b.x - a.x) * k / schritte, y = a.y + (b.y - a.y) * k / schritte;
        await page.mouse.move(x, y);
        await setzeZeiger({x, y});
        await pause(40);
      }
      await page.mouse.up();
      await pause(400);
    },
    /** Kameraansicht: iso, top, bottom, front, back, left, right, fit (Schaltflächen der Oberfläche). */
    async kameraAnsicht(ansicht, ms = 1200) {
      await v.klick(`[data-action=camera][data-view=${ansicht}]`, {pause: ms});
    },
    /** 3D-Ansicht drehen: Ziehen um (dx, dy) Pixel von der Mitte der Zeichenfläche aus. */
    async kameraDrehen(dx, dy, {canvas = 'canvas'} = {}) {
      const c = await mitte(canvas);
      await v.ziehe(c, {x: c.x + dx, y: c.y + dy}, 30);
    },
    /** 3D-Ansicht zoomen: positive Schritte = herauszoomen, negative = hineinzoomen. */
    async kameraZoom(schritte, {canvas = 'canvas'} = {}) {
      const c = await mitte(canvas);
      await v.zeigerZu(c);
      await page.mouse.move(c.x, c.y);
      for (let k = 0; k < Math.abs(schritte); k++) { await page.mouse.wheel(0, Math.sign(schritte) * 120); await pause(120); }
      await pause(400);
    },
    /**
     * Antwort eines nativen Befehls festlegen (z. B. Dateiauswahl 'choose_models'), damit kein Windows-Dialog erscheint.
     * Nur im Video: Hülle um window.__TAURI__; Produktivcode bleibt unverändert.
     */
    async befehlAntwort(befehl, antwort) {
      await bruecke(page);
      await page.evaluate(([b, a]) => { window.__video.antworten[b] = a; }, [befehl, antwort]);
    },
    /** Aufrufe dieser nativen Befehle mitschneiden (Argumente), z. B. 'support_hover'. */
    async beobachte(...befehle) {
      await bruecke(page);
      await page.evaluate(b => b.forEach(n => window.__video.beobachtet.add(n)), befehle);
    },
    /**
     * Modellkoordinaten ↔ Bildschirm: Mit der Maus ein Raster über die Zeichenfläche abfahren; die Oberfläche fragt dabei bei jeder Position
     * (im gewählten Stützmodus) 'support_hover' mit den Modellkoordinaten ab. Daraus entsteht eine Tabelle {x, y, xyz, kind}.
     * Die Aufnahme steht dabei still. Braucht `beobachte('support_hover')` und einen aktiven Stützmodus.
     */
    async sondiere({spalten = 24, zeilen = 14, fein = 36, canvas = 'canvas'} = {}) {
      const box = await page.locator(canvas).first().boundingBox();
      const proben = [];
      const fahre = async (bereich, nx, ny) => {
        for (let j = 0; j < ny; j++) {
          for (let i = 0; i < nx; i++) {
            const x = bereich.x + bereich.breite * (i + 0.5) / nx, y = bereich.y + bereich.hoehe * (j + 0.5) / ny;
            const vorher = await page.evaluate(() => (window.__video.log.support_hover || []).length);
            await page.mouse.move(x, y);
            for (let k = 0; k < 8; k++) {
              await warte(25);
              if (await page.evaluate(n => (window.__video.log.support_hover || []).length > n, vorher)) break;
            }
            const letzte = await page.evaluate(n => { const l = window.__video.log.support_hover || []; return l.length > n ? l[l.length - 1] : null; }, vorher);
            const punkt = letzte?.request?.point;
            if (punkt?.xyz) proben.push({x, y, xyz: punkt.xyz, kind: punkt.kind});
          }
        }
      };
      await v.uebersprungen(async () => {
        await fahre({x: box.x, y: box.y, breite: box.width, hoehe: box.height}, spalten, zeilen);
        // Zweiter, feiner Durchgang nur über dem Bauteil (dort, wo grobe Proben die Oberfläche trafen)
        const treffer = proben.filter(p => p.kind === 'surface');
        if (treffer.length && fein) {
          const rand = 40, x0 = Math.min(...treffer.map(p => p.x)) - rand, x1 = Math.max(...treffer.map(p => p.x)) + rand;
          const y0 = Math.min(...treffer.map(p => p.y)) - rand, y1 = Math.max(...treffer.map(p => p.y)) + rand;
          await fahre({x: Math.max(box.x, x0), y: Math.max(box.y, y0), breite: Math.min(box.x + box.width, x1) - Math.max(box.x, x0), hoehe: Math.min(box.y + box.height, y1) - Math.max(box.y, y0)}, fein, Math.round(fein * 0.6));
        }
      });
      return proben;
    },
    /** Nächste Probe zu einem Modellpunkt [x, y, z] (mm); wirft einen Fehler, wenn keine Probe näher als `toleranz` mm liegt. */
    naechsteProbe(proben, ziel, {toleranz = 6, art = null} = {}) {
      let beste = null, abstand = Infinity;
      for (const p of proben) {
        if (art && p.kind !== art) continue;
        const d = Math.hypot(p.xyz[0] - ziel[0], p.xyz[1] - ziel[1], p.xyz[2] - ziel[2]);
        if (d < abstand) { abstand = d; beste = p; }
      }
      if (!beste || abstand > toleranz) throw new Error(`Kein Bildpunkt für Modellpunkt ${ziel.join(', ')} (nächster ${abstand.toFixed(1)} mm entfernt)`);
      return {...beste, abstand};
    },
  };
  return v;
}

/** Aufräumen am Ende (Overlay entfernen). */
export const raeumeAuf = entferneOverlay;
