// Aktionen fuer Platten, Projekte, Upload, Text, Messen und Reparatur.
import {parse as parseFont} from '../vendor/opentype/opentype.module.js';
import {textVolume} from '../core/text-mesh.js';
import {measure, MODES} from '../core/measure.js';
import {plateModels, ensurePlates, freePlateName, setPlateName} from '../core/plate-plan.js';
import {linear, placement} from '../core/geometry.js';
import {partModels} from '../core/split-parts.js';
import {projectDocument, applyProject} from '../core/project-file.js';
import {createCalibration} from './calibration.js';
import {renderTextPanel, renderMeasurePanel, renderRepairPanel, renderUploadDialog} from './feature-panels.js';
import {holeAdvice, DEFAULT_UNDERSIZE} from '../core/hole-advice.js';

const fileName = path => path.split(/[\\/]/).pop();
const nextFrame = () => new Promise(resolve => setTimeout(resolve, 30));

/**
 * @param env {state, invoke, id, notify, confirm, update, render, setStatus, openModal, history, sync,
 *             meshes, loadMesh, selected, tools, resetView, overlay, stamp, busy}
 */
export function createFeatures(env) {
  const text = {text: 'Text', font: '', height: 8, depth: 0.8, angle: 0, engrave: false, tool: 0, index: null, owner: ''};
  const measuring = {mode: 'distance', picks: [], result: null};
  const reports = new Map(); // Modell-ID -> {path, report}
  const outputs = new Map(); // Platte -> {path, stamp}
  const secrets = new Map(); // Drucker -> Passwort, nur im Speicher
  const fontCache = new Map();
  let fonts = null;
  let fontsLoading = null;
  let tolerance = 0.001;
  let simplifyTolerance = 0.005;
  const holeScans = new Map(); // Modell-ID -> {path, holes}
  let undersize = DEFAULT_UNDERSIZE;
  let upload = {printer: '', file: null, busy: false, text: '', error: false};
  const calibration = createCalibration({
    processValues: () => env.processValues?.() || {},
    printers: () => env.printers?.() || [],
    printerValues: id => env.printerValues?.(id) || {},
    activePrinterId: () => env.activePrinterId?.() || '',
    printerFlavor: id => env.printerFlavor?.(id) || '',
    invoke: (...a) => env.invoke(...a),
    render: () => env.render(),
    openModal: name => env.openModal(name),
    useFile: path => {
      upload = {...upload, file: path, text: '', error: false};
      env.openModal('upload');
      env.render();
    },
  });
  let renaming = false;

  const state = () => env.state();

  function clearMeasure() {
    measuring.picks = [];
    measuring.result = null;
    env.overlay(null);
  }

  function leavePlate() {
    text.index = null;
    clearMeasure();
    env.resetView();
  }

  // Platten

  function pickPlate(key) {
    const s = state();
    if (key === s.ui.active_plate || !s.plates.some(p => p.id === key)) return;
    s.ui.active_plate = key;
    s.ui.selected_model_id = plateModels(s)[0]?.id || '';
    leavePlate();
    env.update();
  }

  function addPlate(copyModels) {
    const s = state();
    if (s.plates.length >= 100) return env.notify('Mehr als 100 Platten werden nicht unterstützt.', true);
    env.history.remember();
    const plate = {id: env.id('plate'), name: freePlateName(s.plates)};
    if (copyModels) {
      for (const model of plateModels(s)) s.models.push({...structuredClone(model), id: env.id('model'), plate: plate.id});
    }
    s.plates.push(plate);
    pickPlate(plate.id);
  }

  async function deletePlate() {
    const s = state();
    if (s.plates.length < 2) return env.notify('Mindestens eine Platte muss bleiben.', true);
    const plate = s.plates.find(p => p.id === s.ui.active_plate);
    const count = plateModels(s).length;
    if (count && !await env.confirm(`„${plate.name}“ mit ${count} Modell(en) löschen? Strg+Z holt sie zurück.`)) return;
    env.history.remember();
    s.models = s.models.filter(m => m.plate !== plate.id);
    s.plates = s.plates.filter(p => p !== plate);
    // Eine einzelne Platte ohne eigenen Namen ist immer Platte 1.
    const [only, ...others] = s.plates;
    if (!others.length && !only.named && /^Platte \d+$/.test(only.name)) only.name = 'Platte 1';
    s.ui.active_plate = s.plates[0].id;
    s.ui.selected_model_id = plateModels(s)[0]?.id || '';
    leavePlate();
    env.update();
  }

  /** Doppelklick auf den Reiter: Name direkt dort bearbeiten. */
  function renamePlate(button) {
    const plate = state().plates.find(p => p.id === button.dataset.id);
    if (!plate || renaming) return;
    const input = document.createElement('input');
    input.className = 'plate-rename';
    input.id = 'plate-rename';
    input.maxLength = 60;
    input.value = plate.name;
    input.placeholder = 'leer = Standardname';
    let finished = false;
    const finish = keep => {
      if (finished) return;
      finished = true;
      renaming = false;
      const name = input.value.trim();
      if (keep && name !== plate.name) {
        env.history.remember();
        setPlateName(state().plates, plate, name);
      }
      env.update();
    };
    input.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Enter') finish(true);
      if (event.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    renaming = true;
    button.replaceWith(input);
    input.focus();
    input.select();
  }

  // Projekte

  function projectName() {
    const path = state().ui.project_path;
    return path ? fileName(path).replace(/\.simpliyproject$/i, '') : '';
  }

  async function saveProject(asNew) {
    const s = state();
    let path = asNew ? '' : s.ui.project_path;
    path ||= await env.invoke('choose_project', {save: true, name: projectName() || 'Projekt'});
    if (!path) return;
    env.setStatus('Projekt wird gespeichert');
    await env.invoke('save_project', {document: projectDocument(s, fileName(path)), path});
    s.ui.project_path = path;
    env.setStatus(`Projekt gespeichert: ${fileName(path)}`);
    env.update();
  }

  async function replaceWorkspace(change) {
    await env.sync();
    await env.invoke('backup_workspace');
    change();
    env.history.clear();
    outputs.clear();
    reports.clear();
    leavePlate();
    env.update();
  }

  // Ein laufender Slicing-Auftrag liefert sein Ergebnis in das offene Projekt: solange bleibt es stehen.
  const projectLocked = () => env.busy() && (env.notify('Während des Slicens kann das Projekt nicht gewechselt werden. Bitte abwarten oder abbrechen.', true), true);

  // Jeder Ausstieg wird protokolliert (Konsole): Ein Abbruch ohne Meldung war sonst von außen nicht zu unterscheiden.
  const projectLog = text => console.info(`[Projekt öffnen] ${text}`);
  async function openProject() {
    if (projectLocked()) return projectLog('abgelehnt: Slicen läuft');
    const path = await env.invoke('choose_project', {save: false, name: ''});
    if (!path) return projectLog('Dialog ohne Auswahl geschlossen');
    projectLog(`gewählt: ${path}`);
    if (state().models.length && !await env.confirm('Aktuelle Platten durch das Projekt ersetzen? Der Arbeitsbereich wird vorher gesichert.')) return projectLog('Ersetzen nicht bestätigt');
    env.setStatus('Projekt wird geöffnet');
    if (projectLocked()) return projectLog('abgelehnt: Slicen läuft');
    let doc;
    try { doc = await env.invoke('open_project', {path}); } catch (e) { projectLog(`Lesen fehlgeschlagen: ${e}`); throw e; }
    const next = structuredClone(state());
    applyProject(next, doc, env.id);
    await replaceWorkspace(() => {
      Object.assign(state(), next);
      state().ui.project_path = path;
      state().ui.selected_model_id = plateModels(state())[0]?.id || '';
    });
    projectLog(`geöffnet: ${plateModels(state()).length} Modelle auf der aktuellen Platte`);
    env.setStatus(`Projekt geöffnet: ${fileName(path)}`);
  }

  async function newProject() {
    if (projectLocked()) return;
    if (state().models.length && !await env.confirm('Alle Platten leeren? Modelle und Stützen werden entfernt, nicht gespeicherte Änderungen gehen verloren. Der Arbeitsbereich wird vorher gesichert.')) return;
    if (projectLocked()) return;
    await replaceWorkspace(() => {
      const s = state();
      s.models = [];
      s.plates = [];
      s.tool_materials = {};
      s.ui.project_path = '';
      s.ui.selected_model_id = '';
      ensurePlates(s);
    });
    env.setStatus('Neues Projekt');
  }

  // Text

  function loadFonts() {
    if (fonts || fontsLoading) return fontsLoading;
    fontsLoading = env.invoke('list_fonts').then(list => {
      fonts = list;
      text.font ||= list.find(f => f.toLowerCase() === 'arial.ttf') || list[0] || '';
      env.render();
    }).catch(e => env.notify(String(e), true)).finally(() => (fontsLoading = null));
    return fontsLoading;
  }

  async function fontFor(name) {
    if (!name) throw Error('Keine Schrift gewählt');
    if (!fontCache.has(name)) {
      const data = await env.invoke('read_font', {name});
      fontCache.set(name, parseFont(data instanceof ArrayBuffer ? data : new Uint8Array(data).buffer));
    }
    return fontCache.get(name);
  }

  async function putText(model, place) {
    const editing = text.index !== null && text.owner === model.id && model.volumes?.[text.index]?.shape === 'text';
    if (!editing) text.index = null;
    const spec = {
      text: text.text.slice(0, 300),
      font: text.font,
      height: Number(text.height),
      depth: Number(text.depth),
      angle: Number(text.angle),
      engrave: text.engrave,
      position: place.point,
      normal: place.normal,
    };
    const index = text.index;
    const before = editing ? model.volumes[index] : null;
    const volume = textVolume(await fontFor(text.font), spec, linear(model)[2]);
    // Waehrend die Schrift geladen hat, kann das Modell geaendert worden sein.
    if (!state().models.includes(model) || (before && model.volumes[index] !== before)) return;
    if (text.tool && !text.engrave && env.tools() > 1) volume.settings.extruder = Number(text.tool);
    env.history.remember();
    model.volumes ??= [];
    if (before) model.volumes[index] = volume;
    else model.volumes.push(volume);
    text.index = before ? index : model.volumes.length - 1;
    text.owner = model.id;
    env.update();
  }

  function editText(index) {
    const model = env.selected();
    const volume = model?.volumes?.[index];
    if (volume?.shape !== 'text') return;
    const {text: content, font, height, depth, angle, engrave} = volume.text;
    Object.assign(text, {text: content, font, height, depth, angle, engrave, index, owner: model.id, tool: volume.settings?.extruder || 0});
    env.render();
  }

  async function changeText() {
    const model = env.selected();
    const volume = text.index !== null && model?.id === text.owner ? model.volumes?.[text.index] : null;
    if (volume?.shape === 'text') await putText(model, {point: volume.text.position, normal: volume.text.normal});
    else env.render();
  }

  // Reparatur

  async function checkMesh() {
    const model = env.selected();
    const mesh = model && env.meshes().get(model.path);
    if (!mesh) return;
    env.setStatus('Netz wird geprüft');
    await nextFrame();
    const path = model.path;
    const report = await env.invoke('check_mesh', {enginePath: state().engine_path, path});
    reports.set(model.id, {path, report});
    env.setStatus('Netzprüfung fertig');
    env.render();
  }

  /** Stand der Originaldatei, damit eine spätere Änderung bemerkt wird. */
  async function originalStamp(model, source) {
    if (model.original_path) return model.original_stamp;
    const found = await env.invoke('file_stamps', {paths: [source]}).catch(() => null);
    return Array.isArray(found) ? found[0] || undefined : undefined;
  }

  async function applyRepair() {
    const model = env.selected();
    const mesh = model && env.meshes().get(model.path);
    if (!mesh) return;
    const source = model.path;
    env.setStatus('Netz wird repariert');
    await nextFrame();
    const painted = Object.values(model.paint || {}).some(layer => Object.keys(layer).length);
    const request = {enginePath: state().engine_path, path: source, tolerance: Number(tolerance)};
    // Bemalte Modelle erst rechnen, dann fragen, dann speichern.
    let answer = await env.invoke('repair_mesh', {...request, save: !painted});
    if (!answer.changed) {
      reports.set(model.id, {path: source, report: answer.report});
      env.setStatus(answer.report.after.closed ? 'Das Netz war schon in Ordnung' : 'Keine automatische Reparatur möglich');
      env.render();
      return;
    }
    if (painted) {
      if (!await env.confirm('Die Reparatur ändert die Dreiecke. Die Bemalung dieses Modells wird dabei gelöscht. Fortfahren?')) return;
      answer = await env.invoke('repair_mesh', {...request, save: true});
    }
    const {report: result, path} = answer;
    await env.loadMesh(path);
    if (!state().models.includes(model) || model.path !== source) return;
    const stamp = await originalStamp(model, source);
    env.history.remember();
    model.original_path ??= source;
    model.original_stamp = stamp;
    model.derived = 'repair';
    model.repair_tolerance = Number(tolerance);
    model.path = path;
    delete model.paint;
    delete model.signature;
    reports.set(model.id, {path, report: result});
    env.setStatus(result.after.closed ? 'Netz repariert' : 'Netz teilweise repariert');
    env.update();
  }

  async function applySimplify() {
    const model = env.selected();
    if (!model || !env.meshes().get(model.path)) return;
    const source = model.path;
    env.setStatus('Netz wird vereinfacht');
    await nextFrame();
    const painted = Object.values(model.paint || {}).some(layer => Object.keys(layer).length);
    const request = {enginePath: state().engine_path, path: source, tolerance: Number(simplifyTolerance)};
    let answer = await env.invoke('simplify_mesh', {...request, save: !painted});
    if (!answer.changed) {
      env.setStatus('Bei dieser Abweichung lässt sich nichts einsparen');
      env.render();
      return;
    }
    if (painted) {
      if (!await env.confirm('Das Vereinfachen ändert die Dreiecke. Die Bemalung dieses Modells wird dabei gelöscht. Fortfahren?')) return;
      answer = await env.invoke('simplify_mesh', {...request, save: true});
    }
    const {before, after, path} = answer;
    await env.loadMesh(path);
    if (!state().models.includes(model) || model.path !== source) return;
    const stamp = await originalStamp(model, source);
    env.history.remember();
    model.original_path ??= source;
    model.original_stamp = stamp;
    model.derived ??= 'simplify';
    model.simplify_tolerance = Number(simplifyTolerance);
    model.path = path;
    delete model.paint;
    delete model.signature;
    reports.delete(model.id);
    env.setStatus(`Netz vereinfacht: ${after} statt ${before} Dreiecke`);
    env.update();
  }

  // Einzelne Körper einer Datei als eigene Modelle

  async function splitParts() {
    const model = env.selected();
    const mesh = model && env.meshes().get(model.path);
    if (!mesh) return;
    if (model.volumes?.length) {
      env.notify('Bitte zuerst die Zusatzkörper und Schnitte dieses Modells entfernen.', true);
      return;
    }
    const source = model.path;
    env.setStatus('Modell wird getrennt');
    await nextFrame();
    const {parts} = await env.invoke('split_mesh', {enginePath: state().engine_path, path: source});
    if (!parts.length) {
      env.setStatus('Das Modell besteht aus nur einem Körper');
      env.render();
      return;
    }
    const painted = Object.values(model.paint || {}).some(layer => Object.keys(layer).length);
    if (painted && !await env.confirm('Beim Trennen wird die Bemalung dieses Modells gelöscht. Fortfahren?')) return;
    for (const part of parts) await env.loadMesh(part.path);
    const at = state().models.indexOf(model);
    if (at < 0 || model.path !== source || parts.some(part => !env.meshes().has(part.path))) return;
    const made = partModels(model, placement(model, mesh, env.bed()), parts, () => env.id('model'));
    env.history.remember();
    state().models.splice(at, 1, ...made);
    state().ui.selected_model_id = made[0].id;
    env.setStatus(`In ${made.length} Teile getrennt`);
    env.update();
  }

  // Bohrungen: erkennen, erwartetes Druckmaß zeigen, vergrößern (als Kopie)

  async function scanHoles() {
    const model = env.selected();
    if (!model || !env.meshes().get(model.path)) return;
    env.setStatus('Bohrungen werden gesucht');
    await nextFrame();
    const path = model.path;
    const answer = await env.invoke('hole_scan', {enginePath: state().engine_path, path});
    holeScans.set(model.id, {path, holes: answer.holes});
    env.setStatus(answer.holes.length ? `${answer.holes.length} Bohrung(en) gefunden` : 'Keine Bohrungen gefunden');
    env.render();
  }

  async function adjustHoles() {
    const model = env.selected();
    const scan = model && holeScans.get(model.id);
    if (!model || !scan || scan.path !== model.path) return;
    const advice = holeAdvice(scan.holes, env.processValues?.() || {}, undersize);
    if (!(advice.delta > 0)) return env.setStatus('Kein Aufmaß nötig');
    const source = model.path;
    const painted = Object.values(model.paint || {}).some(layer => Object.keys(layer).length);
    if (painted && !await env.confirm('Das Anpassen ändert die Dreiecke. Die Bemalung dieses Modells wird dabei gelöscht. Fortfahren?')) return;
    env.setStatus('Bohrungen werden angepasst');
    await nextFrame();
    const answer = await env.invoke('hole_adjust', {enginePath: state().engine_path, path: source, delta: advice.delta});
    if (!answer.path) return env.setStatus('Keine Bohrungen angepasst');
    await env.loadMesh(answer.path);
    if (!state().models.includes(model) || model.path !== source) return;
    env.history.remember();
    model.original_stamp = await originalStamp(model, source);
    model.original_path ??= source;
    model.derived = 'holes';
    model.path = answer.path;
    delete model.paint;
    delete model.signature;
    holeScans.delete(model.id);
    env.setStatus(`${answer.adjusted} Bohrung(en) um ${advice.delta.toFixed(2)} mm vergrößert`);
    env.update();
  }

  function revertRepair() {
    const model = env.selected();
    if (!model?.original_path) return;
    env.history.remember();
    model.path = model.original_path;
    for (const key of ['original_path', 'original_stamp', 'derived', 'repair_tolerance', 'simplify_tolerance', 'paint', 'signature']) delete model[key];
    env.update();
  }

  // Upload

  function uploadPrinter() {
    const s = state();
    return s.printers.find(p => p.id === upload.printer) || s.printers.find(p => p.id === s.active_printer_id) || s.printers[0];
  }

  function uploadFile() {
    if (upload.file) return {path: upload.file, stale: false};
    const plate = state().ui.active_plate;
    const last = outputs.get(plate);
    return last ? {path: last.path, name: last.name, warning: last.supportInfo?.warning, blocked: last.supportInfo?.blocking?.length ? last.supportInfo.blocking.join(', ') : '', stale: last.stamp !== env.stamp(plate)} : null;
  }

  async function runUpload(send, start = false) {
    if (upload.busy) return;
    if (send && env.busy()) return env.notify('Bitte warten, bis das Slicen fertig ist.', true);
    const printer = uploadPrinter();
    if (!printer?.web_url) {
      Object.assign(upload, {text: 'Bitte die Adresse des Druckers eintragen.', error: true});
      env.render();
      return;
    }
    const target = {kind: printer.host_type || 'duet', address: printer.web_url, secret: secrets.get(printer.id) || ''};
    const file = uploadFile();
    if (send && !file) return;
    if (send && file.stale && !await env.confirm('Seit dem Slicen wurde etwas geändert. Den alten G-Code trotzdem senden?')) return;
    if (send && file.blocked) return env.notify(`Senden gesperrt: ${file.blocked}. Bitte die Stützen ändern und neu slicen.`, true);
    if (send && file.warning && !await env.confirm(`${file.warning}\n\nG-Code trotzdem senden?`)) return;
    if (start && !await env.confirm(`Der Druck startet sofort auf „${printer.name}“.\n\nIst das Druckbett leer, das Filament eingelegt und der Drucker bereit?`, {title: 'Druck jetzt starten?', ok: 'Hochladen und drucken', cancel: 'Abbrechen'})) return;
    Object.assign(upload, {busy: true, text: send ? (start ? 'Wird gesendet, Druck startet …' : 'Wird gesendet …') : 'Verbindung wird geprüft …', error: false});
    env.render();
    const poll = send && setInterval(async () => {
      const status = await env.invoke('slicing_status').catch(() => '');
      const label = document.querySelector('#upload-message');
      if (upload.busy && label && status.startsWith('Upload')) label.textContent = status;
    }, 400);
    const sendFile = allowUnchecked => env.invoke('printer_upload', {target, path: file.path, name: file.name || fileName(file.path), start, allowUnchecked});
    try {
      let stored;
      if (send) {
        try { stored = await sendFile(false); } catch (e) {
          // Nicht von Simpliy geprüfte Datei: nur nach ausdrücklicher Bestätigung, deutlich als ungeprüft benannt
          if (!String(e).startsWith('UNGEPRÜFT: ')) throw e;
          if (!await env.confirm(`${String(e).slice(11)}\n\nSimpliy hat diesen G-Code nicht geprüft (keine Stützen-, Bauraum- oder Temperaturprüfung). Trotzdem ungeprüft senden?`, {title: 'Ungeprüfter G-Code', ok: 'Ungeprüft senden', cancel: 'Abbrechen'})) throw Error('Nicht gesendet: ungeprüfter G-Code.');
          stored = await sendFile(true);
        }
      }
      upload.text = send
        ? `Auf dem Drucker gespeichert: ${stored}. ${start ? 'Druck wurde gestartet.' : 'Druck nicht gestartet.'}`
        : await env.invoke('printer_test', {target});
    } catch (e) {
      Object.assign(upload, {text: String(e).replace(/^Error: /, ''), error: true});
    }
    if (poll) clearInterval(poll);
    upload.busy = false;
    env.render();
  }

  // Anbindung an app.js

  const ACTIONS = {
    ...calibration.actions,
    'pick-plate': d => pickPlate(d.id),
    'add-plate': () => addPlate(false),
    'duplicate-plate': () => addPlate(true),
    'delete-plate': () => deletePlate(),
    'project-new': () => newProject(),
    'project-open': () => openProject(),
    'project-save': () => saveProject(false),
    'project-save-as': () => saveProject(true),
    'text-mode': d => {
      text.engrave = d.engrave === '1';
      return changeText();
    },
    'text-new': () => {
      text.index = null;
      env.render();
    },
    'text-edit': d => editText(Number(d.index)),
    'text-remove': d => {
      const model = env.selected();
      if (model?.volumes?.[Number(d.index)]?.shape !== 'text') return;
      env.history.remember();
      model.volumes.splice(Number(d.index), 1);
      text.index = null;
      env.update();
    },
    'measure-mode': d => {
      measuring.mode = d.mode;
      clearMeasure();
      env.render();
    },
    'measure-clear': () => {
      clearMeasure();
      env.render();
    },
    'repair-check': () => checkMesh(),
    'repair-apply': () => applyRepair(),
    'simplify-apply': () => applySimplify(),
    'split-parts': () => splitParts(),
    'repair-revert': () => revertRepair(),
    'hole-scan': () => scanHoles(),
    'hole-adjust': () => adjustHoles(),
    'open-upload': () => {
      upload = {...upload, file: null, text: '', error: false};
      env.openModal('upload');
      env.render();
    },
    'upload-choose': async () => {
      const path = await env.invoke('choose_gcode');
      if (path) upload.file = path;
      env.render();
    },
    'upload-test': () => runUpload(false),
    'upload-send': () => runUpload(true),
    'upload-start': () => runUpload(true, true),
  };

  async function guarded(work) {
    try {
      await work();
    } catch (e) {
      env.setStatus(String(e.message || e));
      env.notify(String(e.message || e), true);
    }
  }

  return {
    applyCalibrationTemplate: template => calibration.applyTemplate(template),
    outputs,
    projectName,
    isRenaming: () => renaming,
    renamePlate,
    leavePlate,

    action(name, el) {
      if (!Object.hasOwn(ACTIONS, name)) return null;
      return guarded(() => ACTIONS[name](el.dataset || {}));
    },

    change(el) {
      const d = el.dataset;
      const s = state();
      if (d.text) {
        text[d.text] = ['height', 'depth', 'angle', 'tool'].includes(d.text) ? Number(el.value) : el.value;
        guarded(changeText);
      } else if (d.repair === 'simplify') {
        simplifyTolerance = target.value;
      } else if (d.repair === 'undersize') {
        const value = Number(String(el.value).replace(',', '.'));
        if (value >= 0 && value <= 2) undersize = value;
        env.render();
      } else if (d.repair) {
        const value = Number(el.value);
        if (value >= 0.00001 && value <= 1) tolerance = value;
        env.render();
      } else if (d.assign) {
        const model = env.selected();
        if (!model) return true;
        env.history.remember();
        if (d.assign === 'plate') {
          model.plate = el.value;
          delete model.position;
          s.ui.active_plate = el.value;
          leavePlate();
          env.history.placeFree(model);
        } else if (el.value) {
          model.process = el.value;
        } else {
          delete model.process;
        }
        env.update();
      } else if (d.cal) {
        return calibration.change(el);
      } else if (d.upload) {
        const printer = uploadPrinter();
        if (d.upload === 'printer') upload.printer = el.value;
        else if (d.upload === 'kind') printer.host_type = el.value;
        else if (d.upload === 'address') printer.web_url = el.value.trim();
        else secrets.set(printer.id, el.value);
        env.update();
      } else {
        return false;
      }
      return true;
    },

    /** Klick aufs Modell im Text- oder Messwerkzeug. */
    pick(tool, hit) {
      if (tool === 'measure') {
        if (measuring.picks.length >= MODES[measuring.mode].picks) measuring.picks = [];
        measuring.picks.push({point: hit.snapped, normal: hit.worldNormal});
        measuring.result = measure(measuring.mode, measuring.picks);
        env.overlay({points: measuring.picks.map(p => p.point), line: measuring.result?.line});
        env.render();
        return;
      }
      const s = state();
      const model = s.models.find(m => m.id === hit.id);
      if (!model) return;
      if (text.owner !== model.id) text.index = null;
      s.ui.selected_model_id = model.id;
      guarded(async () => {
        await loadFonts();
        await putText(model, {point: hit.point, normal: hit.normal});
      });
    },

    toolChanged: clearMeasure,

    panel(tool) {
      const model = env.selected();
      if (tool === 'text') {
        loadFonts();
        if (text.index !== null && (model?.id !== text.owner || model?.volumes?.[text.index]?.shape !== 'text')) text.index = null;
        return renderTextPanel({model, text, fonts, tools: env.tools()});
      }
      if (tool === 'measure') return renderMeasurePanel(measuring);
      const saved = model && reports.get(model.id);
      const scan = model && holeScans.get(model.id);
      const holes = scan && scan.path === model.path ? {advice: holeAdvice(scan.holes, env.processValues?.() || {}, undersize), undersize} : {undersize};
      return renderRepairPanel({model, report: saved && saved.path === model.path ? saved.report : null, tolerance, holes, simplifyTolerance});
    },

    printerSecret: id => secrets.get(id) || '',
    setPrinterSecret: (id, value) => secrets.set(id, value),

    calibrationDialog: () => calibration.render(),

    uploadDialog() {
      const printer = uploadPrinter();
      return renderUploadDialog({
        printers: state().printers,
        printer,
        secret: secrets.get(printer?.id) || '',
        file: uploadFile(),
        busy: upload.busy,
        message: {text: upload.text, error: upload.error},
      });
    },
  };
}
