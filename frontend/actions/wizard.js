// Einrichtungsassistent für Drucker (Ersteinrichtung und „+ Drucker“). Abhängigkeiten kommen über `env`.
import * as P from '../core/profiles.js';
import {FIRMWARES, STEPS, initialAnswers, validateStep, printerFromAnswers, limitedProblem, applyNozzle} from '../core/printer-setup.js';
import {manufacturerFromName, materialType} from '../core/material-list.js';
import {renderWizard, wizardFoot} from '../ui/printer-wizard.js';
import {temperatureCheck, starterMaterials} from '../core/material-check.js';

/** Beim ersten Start: noch kein eigener Drucker und die Einrichtung nie abgeschlossen oder übersprungen. */
export function needsFirstRun(state) {
  return !state.ui?.setup_done && (state.printers || []).every(p => p.id === 'demo-printer');
}

/**
 * env: state, catalogByKey, baseFlat, retryBase(), enginePreset(), id, notify, render, update, openModal, closeModal, shell,
 *      invoke, features {setPrinterSecret}, activatePrinter(id)
 */
export function createWizardActions(env) {
  const model = {matQuery: '', matMaker: '', db: [], dbLoading: false, dbLoaded: false, view: 'wizard', step: 0, answers: initialAnswers(), first: false, error: '', test: null, busy: false, catalog: [], query: '', maker: ''};

  async function loadCatalog() {
    if (model.catalog.length) return;
    try {
      model.catalog = await env.fetchJson('./printer-catalog.json');
    } catch {
      model.error = 'Der Druckerkatalog konnte nicht geladen werden. Du kannst „Eigener Drucker“ wählen.';
    }
  }

  async function start({first = false, view = 'wizard'} = {}) {
    Object.assign(model, {matStarted: false, matQuery: '', matMaker: '', view, step: 0, answers: initialAnswers(), first, error: '', test: null, busy: false, query: '', maker: ''});
    env.openModal('wizard');
    env.render();
    await loadCatalog();
    env.render();
  }

  function leave(markDone) {
    if (markDone) {
      env.state.ui ??= {};
      env.state.ui.setup_done = true;
    }
    env.closeModal();
    env.update();
  }

  const selectedOwn = () => (model.answers.materials || []).map(id => (env.state.filaments || []).find(m => m.id === id)).filter(Boolean);

  /** Standardmaterial der Auswahl: die Wahl des Nutzers, sonst das erste gewählte. */
  const defaultMaterial = () => {
    const picked = model.answers.materials || [];
    return picked.includes(model.answers.defaultMaterial) ? model.answers.defaultMaterial : picked[0] || '';
  };

  function materialProblem() {
    const bad = selectedOwn().map(temperatureCheck).find(c => c.errors.length);
    return bad ? `Material „${bad.name}“: ${bad.errors.join(', ')}. Bitte im Material berichtigen oder abwählen.` : '';
  }

  /** Beim ersten Start sind PLA und PETG vorgewählt; erst hier, weil die Materialien mit der Engine entstehen. */
  function startMaterials() {
    if (!model.first || model.matStarted) return;
    const ids = starterMaterials(env.state.filaments);
    if (!ids.length) return;
    model.matStarted = true;
    if (!(model.answers.materials || []).length) Object.assign(model.answers, {materials: ids, defaultMaterial: ids[0]});
  }

  function next() {
    const error = validateStep(model.step, model.answers) || (model.step === 3 ? materialProblem() : '');
    model.error = error;
    if (!error && model.step < STEPS.length - 1) model.step++;
    if (model.step === 3) startMaterials();
    env.render();
    if (model.step === 3) loadDatabase();
  }

  function pick({el}) {
    const entry = model.catalog.find(c => c.id === el.dataset.id);
    const keep = {connect: model.answers.connect, address: model.answers.address, secret: model.answers.secret, materials: model.answers.materials, defaultMaterial: model.answers.defaultMaterial};
    const fresh = initialAnswers(entry || null);
    model.answers = {...fresh, ...keep, name: entry ? fresh.name : model.answers.name};
    model.error = '';
    env.render();
  }

  let finishing = false;
  // Anlegen kann auf die Engine warten: ein zweiter Klick darf keinen zweiten Drucker erzeugen.
  async function finish() {
    if (finishing) return;
    finishing = true;
    try { await createPrinter(); } finally { finishing = false; }
  }

  async function createPrinter() {
    for (let step = 0; step < STEPS.length - 1; step++) {
      const error = validateStep(step, model.answers);
      if (error) {
        model.step = step;
        model.error = error;
        return env.render();
      }
    }
    const temperatures = materialProblem();
    if (temperatures) {
      model.step = 3;
      model.error = temperatures;
      return env.render();
    }
    const limited = limitedProblem(model.answers);
    if (limited) {
      model.step = STEPS.length - 1;
      model.error = limited;
      return env.render();
    }
    if (!env.baseFlat) {
      // Ein fehlgeschlagenes Laden wiederholt sich nicht von selbst: hier neu versuchen und die Ursache nennen.
      env.notify('Die Engine-Daten werden noch geladen. Der Drucker wird danach angelegt.');
      const cause = await env.retryBase?.();
      if (!env.baseFlat) {
        model.error = cause ? `Die Engine meldet einen Fehler: ${String(cause).split(String.fromCharCode(10)).filter(Boolean).slice(0, 2).join(' ').slice(0, 400)}` : 'Die Engine ist noch nicht bereit. Bitte kurz warten und noch einmal versuchen.';
        return env.render();
      }
    }
    const printer = printerFromAnswers(model.answers, {
      makePrinter: P.makePrinter, base: env.baseFlat, byKey: env.catalogByKey, taken: env.state.printers.map(p => p.id),
      names: env.state.printers.map(p => p.name), neutralSkeleton: P.neutralSkeleton,
    });
    env.state.printers.push(printer);
    // Freigabe: eigene Materialien sofort, gewählte Datenbankmaterialien werden geladen und nur diesem Drucker freigegeben
    const dbIds = new Set(model.db.map(m => m.id));
    const have = new Set((env.state.filaments || []).filter(m => !dbIds.has(m.id)).map(m => m.id));
    const picked = model.answers.materials || [];
    printer.materials = picked.filter(id => have.has(id));
    const toLoad = picked.filter(id => !have.has(id));
    if (toLoad.length) {
      try { await env.loadDatabaseMaterials(toLoad, [printer.id]); } catch (err) { env.notify(`Datenbankmaterialien konnten nicht geladen werden: ${err}`, true); }
    }
    const standard = defaultMaterial();
    printer.default_material = printer.materials.includes(standard) || (printer.material_profiles || []).some(m => m.id === standard) ? standard : '';
    if (model.answers.connect && model.answers.secret) env.features.setPrinterSecret(printer.id, model.answers.secret);
    leave(true);
    await env.activatePrinter(printer.id);
    if (printer.process_defaults) env.applyProcessDefaults?.(printer.process_defaults, printer.name);
    // Das gewählte Standardmaterial gilt sofort im aktiven Prozess, sonst bliebe dort das bisherige stehen.
    const available = P.materialsFor(printer, env.state.filaments);
    const material = available.find(m => m.id === printer.default_material) || available[0];
    const process = env.mainProcess?.();
    let hint = '';
    if (material && process?.values) {
      P.applyMaterial(process, material, env.catalogByKey);
      env.invalidateBase?.();
      env.update();
      const check = temperatureCheck(material);
      hint = ` Material „${material.name}“: Düse ${check.firstNozzle} °C, Heizbett ${check.firstBed} °C (erste Schicht).`;
      if (check.errors.length || check.warnings.length) hint += ` Bitte prüfen: ${[...check.errors, ...check.warnings].join(', ')}.`;
    } else if (!material) hint = ' Es ist kein Material hinterlegt; Slicen ist möglich, die Temperaturen bitte vor dem Druck prüfen.';
    env.notify(`Drucker „${printer.name}“ ist angelegt und aktiv.${hint}`);
  }

  async function testConnection() {
    const a = model.answers;
    if (!String(a.address).trim()) {
      model.test = {text: 'Bitte zuerst die Adresse eintragen.', error: true};
      return env.render();
    }
    model.test = {text: 'Verbindung wird geprüft …'};
    env.render();
    try {
      model.test = {text: await env.invoke('printer_test', {target: {kind: a.host, address: a.address.trim(), secret: a.secret}})};
    } catch (err) {
      model.test = {text: String(err), error: true};
    }
    env.render();
  }

  const actions = {
    'new-printer': () => start(),
    'wizard-start': () => start({first: true, view: 'hub'}),
    'wizard-view': ({el}) => { model.view = el.dataset.view; env.render(); },
    'wizard-close': () => leave(false),
    'wizard-pick': pick,
    'wizard-maker': ({el}) => { model.maker = el.dataset.maker; env.render(); },
    'wizard-nozzle': ({el}) => { applyNozzle(model.answers, Number(el.dataset.size)); env.render(); },
    'wizard-next': next,
    'wizard-back': () => { model.error = ''; model.step = Math.max(0, model.step - 1); env.render(); },
    'wizard-finish': finish,
    'wizard-skip': () => leave(true),
    'wizard-test': testConnection,
    'wizard-mat-maker': ({el}) => { model.matMaker = el.dataset.maker; env.render(); },
    'wizard-mat-all': () => setVisibleMaterials(true),
    'wizard-mat-none': () => setVisibleMaterials(false),
  };

  /** Auswahlliste: eigene Materialien und Materialdatenbank (ohne gleichnamige Doppelte). */
  function materialItems() {
    const dbNames = new Set(model.db.map(m => m.name.toLowerCase()));
    const own = (env.state.filaments || []).filter(m => m.source_kind !== 'manufacturer' && !(!m.source_kind && (m.id.startsWith('cr3d-') || m.id.startsWith('prusa-')) && dbNames.has(m.name.toLowerCase()))).map(m => ({id: m.id, name: m.name, manufacturer: m.manufacturer || manufacturerFromName(m.name), type: materialType(m), own: true}));
    return [...own, ...model.db.map(m => ({id: m.id, name: m.name, manufacturer: m.manufacturer, type: m.type || ''}))];
  }

  /** Datenbank erst beim Erreichen des Materialschritts laden (die Prusa-Profile kommen aus der Engine). */
  async function loadDatabase() {
    if (model.dbLoaded || model.dbLoading || !env.materialDatabase) return;
    model.dbLoading = true;
    env.render();
    try { model.db = await env.materialDatabase(); } catch { model.db = []; }
    model.dbLoading = false;
    model.dbLoaded = true;
    env.render();
  }

  /** Alle gerade sichtbaren (gefilterten) Materialien an- oder abwählen. */
  function setVisibleMaterials(on) {
    const q = model.matQuery.toLowerCase();
    const visible = materialItems().filter(m => (!model.matMaker || m.manufacturer === model.matMaker) && (!q || `${m.name} ${m.type} ${m.manufacturer}`.toLowerCase().includes(q))).map(m => m.id);
    const set = new Set(model.answers.materials);
    for (const id of visible) on ? set.add(id) : set.delete(id);
    model.answers.materials = [...set];
    env.render();
  }

  /** Eingabefeld des Assistenten geändert; true, wenn es dazu gehört. */
  function change(el) {
    if (el.dataset?.wizMaterial !== undefined) {
      const set = new Set(model.answers.materials);
      if (el.checked) set.add(el.dataset.wizMaterial); else set.delete(el.dataset.wizMaterial);
      model.answers.materials = [...set];
      env.render();
      return true;
    }
    const key = el.dataset?.wiz;
    if (!key) return false;
    const a = model.answers;
    a[key] = el.type === 'checkbox' ? el.checked : ['x', 'y', 'z', 'nozzle', 'tools'].includes(key) ? (el.value === '' ? '' : Number(String(el.value).replace(',', '.'))) : el.value;
    if (a.bedKind === 'round' && ['x', 'bedKind'].includes(key)) a.y = a.x; // rund: Breite = Tiefe = Durchmesser
    if (key === 'fw') a.host = FIRMWARES.find(f => f.id === a.fw)?.host || a.host;
    if (key === 'nozzle' && Number.isFinite(a.nozzle) && a.nozzle > 0 && Object.keys(a.nozzleVariants || {}).length) applyNozzle(a, a.nozzle); // eingetippte Düse mit Herstellerprofil
    model.error = '';
    env.render();
    return true;
  }

  const render = () => env.shell(model.first ? 'Willkommen bei Simpliy Slicing' : 'Neuer Drucker', 'Geführte Einrichtung in wenigen Schritten', renderWizard({...model, materialItems: materialItems(), checks: selectedOwn().map(m => ({id: m.id, ...temperatureCheck(m)})), standard: defaultMaterial(), engine: env.engineView?.(), printerCount: env.state.printers.filter(p => p.id !== 'demo-printer').length}), wizardFoot(model), false);

  return {actions, change, start, render, model};
}
