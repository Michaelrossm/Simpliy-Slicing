// Werkzeugfenster der Stuetzen: Platzierung, Form, Erzeugung.
import {esc} from './process-dialog.js';

const option = (value, label, selected) =>
  `<option value="${esc(value)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
const box = (title, body) => `<section class="d-group"><h4>${esc(title)}</h4><div class="d-box">${body}</div></section>`;

export const SUPPORT_MODES = {
  add: ['Stütze setzen', 'Unterseite oder Bett anklicken'],
  fill: ['Fläche füllen', 'Überhang anklicken'],
  move: ['Kontakt versetzen', 'Erst die Stütze, dann die neue Stelle anklicken'],
  edit: ['Einstellungen anwenden', 'Stütze anklicken: Sie bekommt die Einstellungen von oben'],
  editarea: ['Auf Bereich anwenden', 'Alle zusammenhängenden Stützen bekommen die Einstellungen von oben'],
  take: ['Einstellungen übernehmen', 'Stütze anklicken: Ihre Einstellungen kommen nach oben'],
  lock: ['Sperren / entsperren', 'Stütze anklicken: Gesperrte Stützen ändert weder die Automatik noch der Rückfall beim Slicen'],
  remove: ['Einzeln löschen', 'Stütze anklicken'],
  wipe: ['Bereich wischen', 'Mit gedrückter Maustaste über Stützen oder die Überhangfläche fahren, beim Loslassen werden sie gelöscht'],
  removearea: ['Bereich entfernen', 'Entfernt alle zusammenhängenden Stützen'],
};

export const STYLE_ICONS = {
  auto: '<path d="M6 20V9M12 20V4M18 20v-7"/><path d="M3 20h18"/>',
  pillar: '<path d="M4 4v16M9.3 4v16M14.6 4v16M20 4v16" stroke-width="3"/>',
  mini: '<path d="M5 4v4M10 4v4M15 4v4M20 4v4M5 11v4M10 11v4M15 11v4M20 11v4M5 18v3M10 18v3M15 18v3M20 18v3" stroke-width="2.4"/>',
  tree: '<path d="M12 21v-7L6 8V4M12 14l6-6V4M9 11l2-4V4M15 11l-1-4V4" stroke-width="2.4"/>',
  fan: '<path d="M12 21v-9L3 5M12 12 7.5 3M12 12V2M12 12l4.5-9M12 12l9-7M8 21h8" stroke-width="2.2"/>',
  gusset: '<path d="M4 2v20" stroke-width="2"/><path d="M4 21 20 5M4 16 14 5M4 11l5-6M20 5V3M14 5V3" stroke-width="2.4"/>',
};

const TABS = {
  place: [['surfaces', 'Flächen'], ['edges', 'Kanten'], ['minima', 'Tiefpunkte'], ['rules', 'Regeln']],
  shape: [['body', 'Körper'], ['tip', 'Spitze'], ['base', 'Fuß'], ['pattern', 'Raster'], ['contact', 'Kontaktfläche'], ['print', 'Druck']],
};

export function renderSupportPanel(s) {
  if (!s?.model) return '<p class="d-note">Bitte zuerst ein Modell auswählen.</p>';
  const v = s.settings;
  const {styles: STYLES, limits: SHAPE_LIMITS} = s.schema;
  const tabs = {place: 'surfaces', shape: 'body', fold: 'closed', view: 'auto', ...s.tabs};
  const off = s.ready ? '' : 'disabled';

  const tabRow = group => `<div class="support-tabs${TABS[group].length > 4 ? " many" : ""}" role="tablist">${TABS[group].map(([id, label]) =>
    `<button role="tab" aria-selected="${tabs[group] === id}" class="${tabs[group] === id ? 'active' : ''}" data-action="support-tab" data-group="${group}" data-tab="${id}">${label}</button>`).join('')}</div>`;
  // Mit „aus Prozess“ kommen diese Werte aus den Prusa-Stützeinstellungen (Erzeugung/Organisch) und sind hier gesperrt.
  const FROM_PROCESS = new Set(['overhangAngle', 'branchAngle', 'tipWidth', 'bodyWidth']);
  const locked = key => (v.useProcess && FROM_PROCESS.has(key) ? 'disabled' : off);
  // Erklärungen (z. B. „0 = Prozess“) stehen in der Parameterhilfe, nicht in der Zeile.
  const LOCK = '<svg class="from-process" viewBox="0 0 16 16" aria-label="aus dem Prozess"><path d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v7h-9z" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
  const field = (label, key, step, unit, limits = SHAPE_LIMITS[key]) => {
    const inherited = v.useProcess && FROM_PROCESS.has(key);
    return `<div class="d-row${inherited ? ' inherited' : ''}"><label>${inherited ? LOCK : ''}${label}</label><input type="number" step="${step}" min="${limits?.[0] ?? ''}" max="${limits?.[1] ?? ''}" data-support-setting="${key}" value="${esc(v[key])}" ${locked(key)}><span class="unit">${unit}</span></div>`;
  };
  const check = (label, key) =>
    `<label class="support-check"><input type="checkbox" data-support-setting="${key}" ${v[key] ? 'checked' : ''} ${off}> ${label}</label>`;
  const choice = (label, key, options) =>
    `<div class="d-row"><label>${label}</label><select data-support-setting="${key}" ${off}>${options.map(([id, text]) => option(id, text, v[key] === id)).join('')}</select><span class="unit"></span></div>`;
  const mode = key => {
    const [label, hint] = SUPPORT_MODES[key];
    return `<button class="support-action ${s.mode === key ? 'active' : ''}" data-action="support-mode" data-mode="${key}" title="${hint}" ${off}><span>${label}</span></button>`;
  };
  const note = text => `<p class="d-note">${text}</p>`;
  const info = (label, value) => `<div class="d-info"><span>${label}</span><b>${value}</b></div>`;

  // „Schonend“ verkleinert Hals und Kontakt neuer Stützen auf 60 %: weniger Spuren auf sichtbaren Flächen, dafür weniger Halt.
  const tips = () => choice('Spitzen', 'tipMode', [['strong', 'Stabil'], ['gentle', 'Schonend (kleine Kontakte)']]);

  const place = {
    surfaces: () => check('Werte aus dem Prozess übernehmen', 'useProcess')
      + check('Überhangflächen erkennen', 'detectSurfaces')
      + field('Überhangwinkel', 'overhangAngle', 1, '°', [0, 89.9])
      + field('Zusatzwinkel', 'printableExtra', 1, '°', [0, 30])
      + check('Zusatzwinkel aus Prozess ableiten', 'printableAuto')
      + info('Gestützt ab', `${Math.round((v.overhangAngle - (v.printableExtra || 0) - (v.printableBonus || 0)) * 10) / 10}°${v.printableAuto ? ` (Prozess −${v.printableBonus || 0}°)` : ''}`)
      + field('Fläche ab', 'minArea', 1, 'mm²', [0, 100000])
      + check('Überhang farbig anzeigen', 'heatmap'),
    edges: () => check('Freie Unterkanten stützen', 'detectEdges'),
    minima: () => check('Tiefste Punkte stützen', 'detectMinima'),
    rules: () => choice('Platzierung', 'placement', [['everywhere', 'Überall'], ['buildplate', 'Nur Druckbett']])
      + field('Mindesthöhe', 'minHeight', 0.1, 'mm', [0, 50])
      + field('Mini bis Höhe', 'miniBelow', 1, 'mm', [0, 100])
      + field('Pfeiler ab Fläche', 'pillarArea', 10, 'mm²', [1, 1000000])
      + field('Knotenblech bis Wand', 'gussetReach', 1, 'mm', [0, 40])
      + field('Fächer bis Fläche', 'fanArea', 10, 'mm²', [0, 100000])
      + field('Bohrungen frei bis Ø', 'boreMax', 0.5, 'mm', [0, 40])
      + field('Brücken frei bis', 'bridgeMax', 1, 'mm', [0, 30])
      + field('Fasen frei bis Breite', 'chamferMax', 0.5, 'mm', [0, 10])
      + field('Fasen steiler als', 'chamferTol', 1, '°', [0, 30])
      + check('Schwebende Bahnen reparieren', 'repairFloating'),
  }[tabs.place] || (() => '');

  const styleOrder = Object.keys(STYLE_ICONS).filter(id => STYLES[id]);
  const styles = [['auto', 'Gemischt'], ...styleOrder.map(id => [id, STYLES[id]])].map(([id, label]) =>
    `<button class="style-card ${v.style === id ? 'active' : ''}" data-action="support-style" data-style="${id}" data-support-style="${id}" ${off}><svg viewBox="0 0 24 24" aria-hidden="true">${STYLE_ICONS[id]}</svg><span>${label}</span></button>`).join('');
  const experimental = '';
  const shape = {
    body: () => field('Astbreite', 'bodyWidth', 0.1, 'mm') + field('Astwinkel', 'branchAngle', 1, '°')
      + field('Verdickung', 'thicken', 5, '%') + field('Spitzen je Fächer', 'fanCount', 1, '')
      + choice('Optimierung', 'optimizeGoal', [['off', 'aus'], ['balanced', 'Intelligente Automatik'], ['stability', 'Maximale Stabilität'], ['material', 'Material sparen'], ['time', 'Druckzeit optimieren'], ['removal', 'Einfache Entfernbarkeit']]),
    tip: () => tips() + field('Kontaktbreite', 'contactWidth', 0.1, 'mm') + field('Halsbreite', 'tipWidth', 0.1, 'mm') + field('Spitzenhöhe', 'tipHeight', 0.1, 'mm'),
    base: () => field('Fußbreite', 'baseWidth', 0.5, 'mm') + field('Fußhöhe', 'baseHeight', 0.5, 'mm'),
    pattern: () => field('Stützen-Abstand', 'spacing', 0.5, 'mm', [0.5, 30])
      + field('Mini-Breite', 'miniWidth', 0.1, 'mm', [0.8, 6])
      + choice('Pfeiler-Stil', 'build', [['snug', 'Nahtlos'], ['process', 'wie Prozess']]),
    // Kontaktfläche: überschreibt die Werte aus dem Prozess für die eigenen Stützen (0 / −1 / „wie Prozess“ = Prozesswert).
    contact: () => choice('Muster', 'contactPattern', [['process', 'wie Prozess'], ['rectilinear', 'Linien'], ['concentric', 'Konzentrisch'], ['grid', 'Gitter (nur eigene Körper)']])
      + field('Kontaktlagen', 'contactLayers', 1, '', [0, 8])
      + field('Dichte', 'contactDensity', 5, '%', [0, 100])
      + field('Winkel', 'contactAngle', 5, '°', [-1, 180])
      + choice('Kontaktschleifen', 'contactLoops', [['process', 'wie Prozess'], ['on', 'an'], ['off', 'aus']])
      + field('Tempo', 'contactSpeed', 1, 'mm/s', [0, 500])
      + field('Abstand oben (Z)', 'contactZ', 0.05, 'mm', [-1, 2])
      + field('Abstand seitlich', 'xyGap', 0.1, 'mm', [0, 5]),
    print: () => field('Tempo Stützkörper', 'bodySpeed', 1, 'mm/s', [0, 500])
      + field('Bahnbreite', 'lineWidth', 0.05, 'mm', [0, 2])
      + field('Wände', 'bodyWalls', 1, '', [1, 4])
      + check('Füllung wie Prusa-Stützen', 'bodyLikePrusa')
      + field('Füllung Körper', 'bodyInfill', 5, '%', [0, 100])
      + choice('Füllmuster', 'bodyPattern', [['rectilinear', 'Linien'], ['grid', 'Gitter'], ['triangles', 'Dreiecke'], ['honeycomb', 'Waben'], ['gyroid', 'Gyroid'], ['concentric', 'Konzentrisch']]),
  }[tabs.shape] || (() => '');

  // Arbeitsablauf: 1. erzeugen, 2. von Hand nachbessern, 3. Feinheiten nur bei Bedarf (eingeklappt).
  const group = (title, keys) => `<div class="support-group"><h5>${title}</h5><div class="stack two">${keys.map(mode).join('')}</div></div>`;
  // Nur bei „Gemischt“: einzelne Formen sperren, falls man sie nicht möchte.
  const allowed = v.style === 'auto' ? `<div class="support-allowed"><h5>Erlaubte Formen</h5>${[['allowMini', 'Mini'], ['allowPillar', 'Pfeiler'], ['allowTree', 'Baum'], ['allowGusset', 'Knotenblech'], ['allowFan', 'Fächer']].map(([key, label]) => check(label, key)).join('')}</div>` : '';
  const view = tabs.view === 'manual' ? 'manual' : 'auto';
  const switcher = `<div class="support-switch" role="tablist">${[['auto', 'Automatisch'], ['manual', 'Manuell']].map(([id, label]) =>
    `<button role="tab" aria-selected="${view === id}" class="${view === id ? 'active' : ''}" data-action="support-tab" data-group="view" data-tab="${id}">${label}</button>`).join('')}</div>`;
  const tool = key => {
    const [label, hint] = SUPPORT_MODES[key];
    return `<button class="support-tool ${s.mode === key ? 'active' : ''}" data-action="support-mode" data-mode="${key}" title="${hint}" ${off}><span>${label}</span></button>`;
  };
  // Automatisch: vier Angaben und ein Knopf. Alles Weitere steht unter „Erweitert“.
  const autoView = `<div class="style-grid">${styles}</div>`
    + choice('Platzierung', 'placement', [['everywhere', 'Überall'], ['buildplate', 'Nur Druckbett']])
    + check('Winkel und Breite aus dem Prozess', 'useProcess')
    + field('Überhangwinkel', 'overhangAngle', 1, '°', [0, 89.9])
    + field('Stützen-Abstand', 'spacing', 0.5, 'mm', [0.5, 30])
    + tips()
    + `<button class="support-action full primary-action" data-action="support-generate" ${off}><span>Stützen erzeugen</span></button>`
    + `<button class="full" data-action="support-clear-all" ${s.count ? '' : 'disabled'}>Alle Stützen entfernen</button>`;
  // Manuell: Werkzeuge zum Setzen, Entfernen und Verschieben; die Einstellungen der neuen Stütze stehen direkt darunter.
  // Die Form gilt auch für von Hand gesetzte Stützen, deshalb steht die Auswahl in beiden Ansichten.
  const manualView = `<div class="support-group"><h5>Form der neuen Stütze</h5><div class="style-grid">${styles}</div></div>`
    + `<div class="support-group"><h5>Hinzufügen</h5><div class="stack two">${['add', 'fill'].map(tool).join('')}</div></div>`
    + `<div class="support-group"><h5>Entfernen</h5><div class="stack two">${['remove', 'wipe', 'removearea'].map(tool).join('')}</div></div>`
    + `<div class="support-group"><h5>Ändern</h5><div class="stack two">${['move', 'lock'].map(tool).join('')}</div></div>`
    + check('Winkel und Breite aus dem Prozess', 'useProcess')
    + field('Breite neuer Stützen', 'bodyWidth', 0.1, 'mm')
    + tips()
    + `<button class="full" data-action="support-clear-auto" ${s.automatic?.length ? '' : 'disabled'}>Nur die automatischen entfernen</button>`;
  const open = tabs.fold === 'open';
  const extraManual = `<h5>Einstellungen übertragen</h5><div class="stack two">${['edit', 'editarea', 'take'].map(mode).join('')}</div>`
    + `<button class="full" data-action="support-edit-all" ${s.count ? off : 'disabled'}>Einstellungen auf alle anwenden</button>`;
  const extraAuto = (v.style === 'auto' ? `<div class="support-allowed"><h5>Erlaubte Formen</h5>${[['allowMini', 'Mini'], ['allowPillar', 'Pfeiler'], ['allowTree', 'Baum'], ['allowGusset', 'Knotenblech'], ['allowFan', 'Fächer']].map(([key, label]) => check(label, key)).join('')}</div>` : '')
    + choice('Optimierung', 'optimizeGoal', [['off', 'aus'], ['balanced', 'Intelligente Automatik'], ['stability', 'Maximale Stabilität'], ['material', 'Material sparen'], ['time', 'Druckzeit optimieren'], ['removal', 'Einfache Entfernbarkeit']])
    + choice('Vorhandene', 'existing', [['replace', 'ersetzen'], ['add', 'behalten, ergänzen']]);
  const fine = `<section class="d-group"><h4><button class="fold" data-action="support-fold" aria-expanded="${open}">${open ? '▾' : '▸'} Erweitert</button></h4>`
    + (open ? `<div class="d-box">${view === 'auto' ? extraAuto : extraManual}<h5>Wo wird gestützt</h5>${tabRow('place')}${place()}<h5>Wie sehen die Stützen aus</h5>${tabRow('shape')}${shape()}</div>` : '') + '</section>';

  const counts = new Map();
  for (const p of [...(s.automatic || []), ...(s.manual || [])]) {
    const style = p.style || 'pillar';
    counts.set(style, (counts.get(style) || 0) + 1);
  }
  const summary = [...counts].map(([style, n]) => `<div class="d-info"><span>${STYLES[style] || esc(style)}</span><b>${n}</b></div>`).join('');
  const hint = SUPPORT_MODES[s.mode]?.[1];

  return switcher + `<section class="d-group"><div class="d-box">${view === 'auto' ? autoView : manualView}</div></section>` + fine
    + (hint ? `<p class="d-note mode-hint">${hint}</p>` : '')
    // Geschnittene Modelle kann Rust nicht nachziehen (supports/edit.rs, refreshed): dann keine falsche Zusage.
    + (s.stale ? `<p class="d-note bad">${s.cut ? 'Nach dem Schneiden passen die Stützen nicht mehr. Bitte „Alle Stützen entfernen“ oder den Schnitt zurücknehmen.' : 'Modell verändert: Die Stützen werden beim Slicen automatisch angepasst.'}</p>` : '')
    + box('Übersicht', `${summary}<div class="d-info"><span>Stützen</span><b>${s.count} (${s.manual?.length || 0} manuell)</b></div>
        ${s.substituted ? info('Als Einzelstütze', s.substituted) : ''}
        ${s.fallback ? info('Als Pfeiler (kein freier Weg)', s.fallback) : ''}
        ${s.skipped ? `<p class="d-note bad">${s.skipped} erreichen das Druckbett nicht.</p>` : ''}
        <button class="full" data-action="support-optimize" ${s.count && !s.stale ? '' : 'disabled'}>Stützgeometrie neu optimieren</button>
        <button class="full" data-action="support-export" ${s.count && !s.stale ? '' : 'disabled'}>Stützen als STL exportieren</button>`);
}
