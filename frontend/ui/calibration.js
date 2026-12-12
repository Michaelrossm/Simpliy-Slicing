// Dialog „Kalibrierung“: Flow (zwei Varianten) und Pressure Advance aus dem eigenen Kalibrierungs-Plugin (RepRapFirmware, Marlin, Klipper).
// Der G-Code wird erzeugt, als Datei gespeichert und über „Zum Drucker senden“ übertragen. Gestartet wird am Drucker.
import {DEFAULTS, padsJob, boxJob, paJob, paValue, newFlow, fmt, firmwareKind, paCommand} from '../core/flow-calibration.js';
import {esc} from './process-dialog.js';
import {printerCalibration, convertPrinterCode} from '../core/calibration-from-printer.js';
import {calibrationFirmwareWarning, calibrationProblem} from '../core/advice.js';

const STORE = 'simpliy.calibration.v1';

function load() {
  try { return JSON.parse(globalThis.localStorage?.getItem(STORE) || '{}'); } catch { return {}; }
}

/**
 * @param env {invoke, render, notify, useFile(path)}  useFile öffnet den Sende-Dialog mit dieser Datei
 */
export function createCalibration(env) {
  const saved = load();
  const model = {
    tab: 'pads',
    shared: {...DEFAULTS.shared, ...saved.shared},
    pads: {...DEFAULTS.pads, ...saved.pads},
    box: {...DEFAULTS.box, ...saved.box},
    evaluation: {...DEFAULTS.evaluation, ...saved.evaluation},
    pa: {...DEFAULTS.pa, ...saved.pa},
    paResult: {...DEFAULTS.paResult, ...saved.paResult},
    startCode: saved.startCode || DEFAULTS.startCode,
    endCode: saved.endCode || DEFAULTS.endCode,
    printerId: saved.printerId ?? null, text: '', error: false, codeNote: '',
  };
  const persist = () => {
    try { globalThis.localStorage?.setItem(STORE, JSON.stringify({shared: model.shared, pads: model.pads, box: model.box, evaluation: model.evaluation, pa: model.pa, paResult: model.paResult, startCode: model.startCode, endCode: model.endCode, printerId: model.printerId})); } catch { /* ohne Speicher weiter */ }
  };
  const say = (text, error = false) => { model.text = text; model.error = error; env.render(); };

  const field = (group, key, label, unit = '', step = 'any') =>
    `<div class="form-field"><label for="cal-${group}-${key}">${label}</label><div class="row"><input id="cal-${group}-${key}" type="number" step="${step}" data-cal="${group}.${key}" value="${esc(model[group][key])}"><span class="muted">${unit}</span></div></div>`;

  /** Werte des gewählten Druckers (ohne Auswahl: des aktiven Prozesses). */
  const source = () => (model.printerId ? env.printerValues?.(model.printerId) : env.processValues?.()) || {};

  /** Optional: Werte (Bett, Düse, Temperaturen, Geschwindigkeiten) aus dem Drucker und Material des aktiven Prozesses vorschlagen. */
  function takeValues() {
    const found = printerCalibration(source());
    if (!found.taken.length) return say('Aus dem Drucker ließen sich keine Werte holen. Du kannst sie von Hand eintragen.', true);
    Object.assign(model.shared, found.shared);
    Object.assign(model.pads, found.pads);
    Object.assign(model.box, found.box);
    Object.assign(model.pa, found.box);
    persist();
    say(`Vom Drucker übernommen: ${found.taken.join(', ')}. Alle Werte bleiben änderbar.`);
  }

  /** Optional: Start- oder Endcode des Druckers als Vorlage einsetzen (zum Prüfen und Anpassen). */
  function takeCode(key) {
    const original = String(source()[key === 'startCode' ? 'start_gcode' : 'end_gcode'] ?? '');
    if (!original.trim()) return say(`Der Drucker hat keinen ${key === 'startCode' ? 'Startcode' : 'Endcode'}.`, true);
    const {code, unresolved} = convertPrinterCode(original);
    model[key] = code;
    model.codeNote = unresolved.length
      ? `Nicht berechenbar (bitte anpassen oder entfernen): ${unresolved.slice(0, 8).join(' ')}${unresolved.length > 8 ? ` … (+${unresolved.length - 8})` : ''}`
      : 'Der Code enthält keine unaufgelösten Platzhalter.';
    persist();
    say(`${key === 'startCode' ? 'Startcode' : 'Endcode'} vom Drucker eingesetzt. Er lässt sich unten bearbeiten.`, unresolved.length > 0);
  }

  function build(kind) {
    const codes = {startCode: model.startCode, endCode: model.endCode, firmware: firmwareKind(flavor()) || 'reprap'};
    if (kind === 'pa') return paJob(model.shared, model.pa, codes);
    return kind === 'pads' ? padsJob(model.shared, model.pads, codes) : boxJob(model.shared, model.box, codes);
  }

  const flavor = () => (model.printerId ? env.printerFlavor?.(model.printerId) : '');
  const problem = kind => calibrationProblem({printer: Boolean(model.printerId), flavor: flavor(), hotend: model[kind].H, bed: model[kind].B, codes: [model.startCode, model.endCode]});

  async function make(kind, send) {
    const blocked = problem(kind);
    if (blocked) return say(blocked, true);
    try {
      const gcode = build(kind);
      const name = `${kind === 'pa' ? 'pa-test' : `flow-${kind === 'pads' ? 'plaettchen' : 'box'}`}-${Date.now().toString(36)}.gcode`;
      const path = await env.invoke('calibration_save', {name, content: gcode});
      persist();
      if (send) {
        env.useFile(path);
        return;
      }
      say(`G-Code gespeichert: ${path}`);
    } catch (e) {
      say(e.message || String(e), true);
    }
  }

  function render() {
    const tab = model.tab;
    const tabs = [['pads', 'Flow-Plättchen'], ['box', 'Flow-Test Einzelwand-Box'], ['pa', 'PA-Test (Pressure Advance)'], ['code', 'Start-/Endcode']]
      .map(([id, label]) => `<button class="${tab === id ? 'primary' : ''}" data-action="cal-tab" data-tab="${id}">${label}</button>`).join('');
    const printers = env.printers?.() || [];
    // Noch nie gewählt: der Drucker des aktiven Prozesses. „Keiner“ bleibt eine bewusste Wahl.
    if (model.printerId === null) model.printerId = env.activePrinterId?.() || '';
    const picker = `<div class="form-field"><label for="cal-printer">Drucker</label><select id="cal-printer" data-cal="printerId"><option value="">– keiner, Werte von Hand –</option>${printers.map(p => `<option value="${esc(p.id)}" ${p.id === model.printerId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>`;
    const firmware = model.printerId ? calibrationFirmwareWarning(flavor()) : '';
    const fromPrinter = `${picker}${firmware ? `<p class="note-banner" role="alert">${esc(firmware)}</p>` : ''}<div class="row"><button data-action="cal-take-values" title="Bett, Düse, Temperaturen und Geschwindigkeiten des gewählten Druckers erneut einsetzen">Werte vom Drucker holen</button><span class="muted">optional, alle Felder bleiben von Hand änderbar</span></div>`;
    const shared = `${fromPrinter}<div class="form-grid">
      ${field('shared', 'nozzleDia', 'Düse', 'mm')}${field('shared', 'layerH', 'Schichthöhe', 'mm')}
      ${field('shared', 'printSpeed', 'Druckgeschwindigkeit', 'mm/s')}${field('shared', 'firstLayerSpeed', 'Erste Schicht', 'mm/s')}
      ${field('shared', 'fanPct', 'Lüfter ab Schicht 3', '%')}${field('shared', 'travelSpeed', 'Leerfahrt', 'mm/s')}
      ${field('shared', 'bedW', 'Druckbett X', 'mm')}${field('shared', 'bedD', 'Druckbett Y', 'mm')}</div>`;
    let body = '';
    if (tab === 'pads') {
      body = `${shared}<div class="form-grid">
        ${field('pads', 'H', 'Hotend', '°C')}${field('pads', 'B', 'Bett', '°C')}
        ${field('pads', 'C', 'Mitte Flow', '%')}${field('pads', 'D', 'Bereich ±', '%')}${field('pads', 'R', 'Schritt', '%')}
        ${field('pads', 'P', 'Plättchengröße', 'mm')}${field('pads', 'G', 'Abstand', 'mm')}${field('pads', 'Z', 'Schichten', '')}
        ${field('pads', 'X', 'Versatz X', 'mm')}${field('pads', 'Y', 'Versatz Y', 'mm')}</div>
        <p class="muted">Druckt Plättchen mit unterschiedlichem Flow (M221) und der Flow-Zahl darauf. Das Plättchen mit der besten Oberfläche wählen und den Wert im Slicer als Flussrate eintragen.</p>`;
    } else if (tab === 'box') {
      let result = '';
      try { result = `${fmt(newFlow(model.evaluation), 3)} %`; } catch (e) { result = e.message; }
      body = `${shared}<div class="form-grid">
        ${field('box', 'H', 'Hotend', '°C')}${field('box', 'B', 'Bett', '°C')}
        ${field('box', 'S', 'Kantenlänge', 'mm')}${field('box', 'Z', 'Schichten', '')}
        ${field('box', 'X', 'Position X', 'mm')}${field('box', 'Y', 'Position Y', 'mm')}
        <div class="form-field"><label for="cal-box-W">Linienbreite (leer = nach Düse)</label><div class="row"><input id="cal-box-W" type="number" step="any" data-cal="box.W" value="${esc(model.box.W)}"><span class="muted">mm</span></div></div></div>
        <h4>Auswertung</h4><div class="form-grid">
        ${field('evaluation', 'measured', 'Gemessene Wand', 'mm')}${field('evaluation', 'target', 'Soll-Wand', 'mm')}${field('evaluation', 'currentFlow', 'Aktueller Flow', '%')}</div>
        <p><b>Berechneter Flow: ${esc(result)}</b></p>
        <p class="muted">Box drucken, die Wandstärke mit der Schieblehre messen, hier eintragen und den berechneten Flow als Flussrate im Slicer verwenden.</p>`;
    } else if (tab === 'pa') {
      let result = '';
      try { const v = paValue(model.pa, model.paResult.line); result = `Pressure Advance ${esc(fmt(v, 4))} – am Drucker: ${esc(paCommand(v, model.pa.D, firmwareKind(flavor()) || 'reprap'))}`; } catch (e) { result = esc(e.message); }
      body = `${shared}<div class="form-grid">
        ${field('pa', 'H', 'Hotend', '°C')}${field('pa', 'B', 'Bett', '°C')}${field('pa', 'F', 'Flussfaktor', '')}
        ${field('pa', 'from', 'PA Start', '')}${field('pa', 'to', 'PA Ende', '')}${field('pa', 'step', 'PA Schritt', '')}
        ${field('pa', 'speed', 'Linien-Geschwindigkeit', 'mm/s')}${field('pa', 'accel', 'Beschleunigung', 'mm/s²')}
        ${field('pa', 'Z', 'Druckhöhe Z', 'mm')}${field('pa', 'W', 'Linienbreite', 'mm')}${field('pa', 'D', 'Extruder (0 = erster)', '')}
        ${field('pa', 'S', 'Skalierung', '')}${field('pa', 'X', 'Versatz X', 'mm')}${field('pa', 'Y', 'Versatz Y', 'mm')}${field('pa', 'frame', 'Rahmen (1 = ja, 0 = nein)', '')}</div>
        <h4>Auswertung</h4><div class="form-grid">${field('paResult', 'line', 'Beste Linie (von vorn gezählt)', '')}</div>
        <p><b>${result}</b></p>
        <p class="muted">Jede Linie hat einen höheren PA-Wert, die Zahl daneben sind die Hundertstel. Die Linie mit den gleichmäßigsten Enden wählen. Befehl je Firmware: M572 (RepRapFirmware), M900 K (Marlin, Linear Advance muss in der Firmware aktiv sein), SET_PRESSURE_ADVANCE (Klipper).</p>`;
    } else {
      body = `<div class="form-field"><label for="cal-start">Startcode (Platzhalter [bed0_temperature], [extruder0_temperature], [build_min_x] …)</label><textarea id="cal-start" rows="4" data-cal="startCode">${esc(model.startCode)}</textarea></div>
        <div class="form-field"><label for="cal-end">Endcode</label><textarea id="cal-end" rows="4" data-cal="endCode">${esc(model.endCode)}</textarea></div>
        <div class="row"><button data-action="cal-take-start" title="Startcode des Druckers als Vorlage einsetzen">Startcode vom Drucker übernehmen</button><button data-action="cal-take-end" title="Endcode des Druckers als Vorlage einsetzen">Endcode vom Drucker übernehmen</button><button data-action="cal-reset-code">Standard wiederherstellen</button></div>
        ${model.codeNote ? `<p class="hint">${esc(model.codeNote)}</p>` : ''}
        <p class="muted">Optional. Der Code des Druckers nutzt Prusa-Platzhalter; einfache Temperatur- und Bettwerte werden umgesetzt, alles andere muss von Hand angepasst werden.</p>`;
    }
    const blocked = tab === 'code' ? '' : problem(tab);
    const off = blocked ? 'disabled' : '';
    const actions = tab === 'code' ? '' : `${blocked && blocked !== firmware ? `<p class="note-banner" role="alert">${esc(blocked)}</p>` : ''}<div class="row">
        <button class="primary" data-action="cal-send" ${off}>G-Code erzeugen und zum Drucker senden</button>
        <button data-action="cal-save" ${off}>Nur als Datei speichern</button></div>`;
    return `<div class="row">${tabs}</div>${body}${actions}
      <div id="cal-message" class="${model.error ? 'bad' : ''}">${esc(model.text)}</div>
      <div class="note-banner">Es wird nur übertragen, der Druck startet nie automatisch. ${firmwareKind(flavor()) && firmwareKind(flavor()) !== 'reprap' ? 'Für diesen Drucker unter „Start-/Endcode“ den Code des Druckers übernehmen; der Standardcode ruft RepRapFirmware-Makros auf.' : 'Der Standard-Start-/Endcode ruft die Makros des Druckers auf (0:/sys/print/start.g und end.g).'}</div>`;
  }

  const actions = {
    'open-calibration': () => { model.text = ''; env.openModal('calibration'); env.render(); },
    'cal-tab': d => { model.tab = d.tab; model.text = ''; env.render(); },
    'cal-send': () => make(model.tab, true),
    'cal-save': () => make(model.tab, false),
    'cal-take-values': takeValues,
    'cal-take-start': () => takeCode('startCode'),
    'cal-take-end': () => takeCode('endCode'),
    'cal-reset-code': () => { model.codeNote = ''; model.startCode = DEFAULTS.startCode; model.endCode = DEFAULTS.endCode; persist(); env.render(); },
  };

  /** Eingabefeld geändert; true, wenn es zu diesem Dialog gehört. */
  function change(el) {
    const path = el.dataset?.cal;
    if (!path) return false;
    if (path === 'printerId') {
      model.printerId = el.value;
      persist();
      if (model.printerId) takeValues(); else env.render();
      return true;
    }
    if (path === 'startCode' || path === 'endCode') model[path] = el.value;
    else {
      const [group, key] = path.split('.');
      model[group][key] = el.value === '' ? '' : (Number.isFinite(Number(el.value)) ? Number(el.value) : el.value);
    }
    persist();
    env.render();
    return true;
  }

  /** Vorlage einer Erweiterung: nur Zahlen in die Felder, Start- und Endcode bleiben. */
  function applyTemplate(template) {
    for (const group of ['shared', 'pads', 'box']) Object.assign(model[group], template[group] || {});
    model.tab = template.tab;
    persist();
    model.text = `Vorlage „${template.name}“ eingesetzt. Bitte die Werte prüfen.`;
    model.error = false;
    env.openModal('calibration');
    env.render();
  }

  return {render, actions, change, model, applyTemplate};
}
