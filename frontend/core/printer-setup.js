// Drucker einrichten: Firmware-Vorlagen, Schritte, Antworten prüfen und daraus einen Drucker bauen.
// Reine Logik ohne Oberfläche (der Assistent in ui/printer-wizard.js stellt sie nur dar).

/** Firmware-Vorlagen: Gibt den G-Code-Dialekt der Engine und die übliche Netzwerkanbindung vor. */
export const FIRMWARES = [
  {id: 'marlin2', label: 'Marlin 2', flavor: 'marlin2', host: 'octoprint', hint: 'Die meisten Drucker von Creality, Anycubic, Elegoo, Sovol …'},
  {id: 'klipper', label: 'Klipper', flavor: 'klipper', host: 'moonraker', hint: 'Voron, Drucker mit Raspberry Pi und Mainsail/Fluidd'},
  {id: 'reprapfirmware', label: 'RepRapFirmware (Duet)', flavor: 'reprapfirmware', host: 'duet', hint: 'Duet-Boards, Weboberfläche über das Netzwerk'},
  {id: 'prusa', label: 'Prusa-Firmware', flavor: 'marlin2', host: 'prusalink', hint: 'Original Prusa (MK3, MK4, MINI, XL) mit PrusaLink'},
];

/** Kreisförmiges Druckbett (z. B. Delta) als Punktliste der Engine; Nullpunkt in der Mitte oder in der Ecke. */
export function circleShape(diameter, centered = true, points = 64) {
  const r = Number(diameter) / 2, c = centered ? 0 : r;
  const round = v => Math.round(v * 1000) / 1000;
  return Array.from({length: points}, (_, i) => {
    const angle = (2 * Math.PI * i) / points;
    return `${round(c + r * Math.cos(angle))}x${round(c + r * Math.sin(angle))}`;
  }).join(', ');
}

/** Erkennt ein rundes Bett in einer Punktliste („XxY, …“): viele Punkte, alle gleich weit von der Mitte. */
export function roundBed(shape) {
  const points = String(shape || '').split(',').map(p => p.trim().split('x').map(Number)).filter(p => p.length === 2 && p.every(Number.isFinite));
  if (points.length < 12) return null;
  const mid = [0, 1].map(i => (Math.min(...points.map(p => p[i])) + Math.max(...points.map(p => p[i]))) / 2);
  const radii = points.map(p => Math.hypot(p[0] - mid[0], p[1] - mid[1]));
  const r = radii.reduce((a, b) => a + b, 0) / radii.length;
  if (!(r > 0) || radii.some(v => Math.abs(v - r) > r * 0.02)) return null;
  return {diameter: Math.round(r * 2 * 100) / 100, centered: Math.min(...points.map(p => p[0])) < 0};
}

export const STEPS = ['Drucker', 'Bauraum', 'Düse', 'Material', 'Verbindung', 'Fertig'];

export function initialAnswers(entry = null) {
  const fw = FIRMWARES.find(f => f.id === (entry?.fw || 'marlin2')) || FIRMWARES[0];
  const x = entry?.x ?? 220, y = entry?.y ?? 220;
  return {
    catalog: entry?.id || '', name: entry ? (entry.model.startsWith(entry.maker) || entry.maker === 'Prusa Research' ? entry.model : `${entry.maker} ${entry.model}`) : '',
    maker: entry?.maker || '', model: entry?.model || '', variant: entry?.variant || '', plates: entry?.plates || [], exclude: entry?.exclude || [],
    fw: fw.id, x, y, z: entry?.z ?? 250, nozzle: entry?.nozzle ?? 0.4, nozzles: entry?.nozzles || [], tools: entry?.tools ?? 1,
    shape: entry?.shape || '', shapeSize: entry?.shape ? `${x}x${y}` : '',
    bedKind: roundBed(entry?.shape) ? 'round' : 'rect', originCenter: roundBed(entry?.shape)?.centered ?? true,
    params: entry?.params || {}, paramTools: entry?.tools ?? 1, source: entry?.source || '',
    firstLayerScripts: entry?.firstLayerScripts || [], nozzleVariants: entry?.nozzleVariants || {}, nozzleBase: {scripts: entry?.scripts || {}, params: entry?.params || {}, process: entry?.process || {}},
    flavor: entry?.flavor || '', scripts: entry?.scripts || {}, process: entry?.process || {}, compat: entry?.compat || null, toolNozzles: entry?.toolNozzles || [], entryNozzle: entry?.nozzle ?? null,
    materials: [], catalogNotes: entry?.notes || [], multiSlot: Boolean(entry?.multiSlot), ackLimited: false,
    host: entry?.host || fw.host, address: '', secret: '', connect: false,
  };
}

/**
 * Düse wählen: Der Katalog nennt je weiterer Düsengröße nur die Abweichungen vom Grundprofil (`nozzleVariants`: Skripte, Maschinenwerte, Prozess-Vorgaben
 * wie Rückzug). Sie werden über die Werte des Grundprofils gelegt; für die Grunddüse gilt das Grundprofil unverändert.
 */
export function applyNozzle(a, size) {
  const variant = a.nozzleVariants?.[Number(size).toFixed(1)] || {};
  const base = a.nozzleBase || {};
  a.nozzle = Number(size);
  a.scripts = {...(base.scripts || {}), ...(variant.scripts || {})};
  a.params = {...(base.params || {}), ...(variant.params || {})};
  a.process = {...(base.process || {}), ...(variant.process || {})};
  return a;
}

/** Treffer der Suche und des Hersteller-Filters; jedes Wort der Suche muss in Hersteller oder Modell vorkommen. */
export function filterCatalog(catalog, query = '', maker = '') {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  return catalog.filter(c => !c.disabled && (!maker || c.maker === maker) && words.every(w => `${c.maker} ${c.model} ${c.source}`.toLowerCase().includes(w)));
}

/** Meldung zum Eingabestand eines Schritts oder '' wenn alles passt. */
export function validateStep(step, a) {
  const between = (v, lo, hi) => Number.isFinite(Number(v)) && Number(v) > lo && Number(v) <= hi;
  if (step === 0 && !String(a.name).trim()) return 'Bitte einen Druckernamen eingeben.';
  if (step === 1 && a.bedKind === 'round') {
    if (!between(a.x, 0, 2000)) return 'Der Durchmesser muss zwischen 1 und 2000 mm liegen.';
    if (!between(a.z, 0, 2000)) return 'Höhe (Z) muss zwischen 1 und 2000 mm liegen.';
  } else if (step === 1) {
    for (const [key, label] of [['x', 'Breite (X)'], ['y', 'Tiefe (Y)'], ['z', 'Höhe (Z)']]) {
      if (!between(a[key], 0, 2000)) return `${label} muss zwischen 1 und 2000 mm liegen.`;
    }
  }
  if (step === 2) {
    if (!between(a.nozzle, 0, 2)) return 'Der Düsendurchmesser muss zwischen 0,1 und 2 mm liegen.';
    if (!Number.isInteger(Number(a.tools)) || a.tools < 1 || a.tools > 8) return 'Die Anzahl der Werkzeuge muss zwischen 1 und 8 liegen.';
  }
  if (step === 4 && a.connect && !String(a.address).trim()) return 'Bitte die IP-Adresse oder die Adresse des Druckers eingeben (oder die Verbindung später einrichten und die Option abwählen).';
  return '';
}

/** Freier Name: hängt eine Zahl an, wenn der Name schon vergeben ist. */
/** Meldung, wenn ein nur eingeschränkt übernommenes Hersteller-Profil nicht bestätigt wurde. */
export function limitedProblem(a) {
  return a.compat?.level === 'eingeschraenkt' && !a.ackLimited ? 'Dieses Hersteller-Profil ist nur eingeschränkt übernommen. Bitte die Hinweise lesen und bestätigen.' : '';
}

export function freeName(name, existing) {
  const base = String(name).trim() || 'Neuer Drucker';
  const taken = new Set(existing.map(n => String(n).toLowerCase()));
  let candidate = base;
  for (let i = 2; taken.has(candidate.toLowerCase()); i++) candidate = `${base} (${i})`;
  return candidate;
}

/**
 * Die Druckerwerte, die der Assistent selbst festlegt.
 */
export function setupSettings(a) {
  const x = Number(a.x), y = Number(a.y);
  const fw = FIRMWARES.find(f => f.id === a.fw) || FIRMWARES[0];
  return {
    bed_shape: a.bedKind === 'round' ? circleShape(Number(a.x), a.originCenter !== false) : a.shape && a.shapeSize === `${x}x${y}` ? a.shape : `0x0, ${x}x0, ${x}x${y}, 0x${y}`,
    max_print_height: Number(a.z),
    // eine Zahl für alle Werkzeuge; hat das Herstellerprofil je Werkzeug verschiedene Düsen und blieb die Düse unverändert, die Liste („a; b“)
    nozzle_diameter: (a.toolNozzles || []).length > 1 && Number(a.tools) === a.toolNozzles.length && Number(a.nozzle) === a.entryNozzle ? a.toolNozzles.join('; ') : Number(a.nozzle),
    gcode_flavor: a.flavor || fw.flavor, // Dialekt des Originalprofils, sonst der Firmware
  };
}

/** Drucker aus den Antworten. `makePrinter` kommt aus profiles.js (mit base/byKey/taken), `skeleton` aus neutralSkeleton. */
export function printerFromAnswers(a, {makePrinter, base, byKey, taken, names, neutralSkeleton}) {
  const fw = FIRMWARES.find(f => f.id === a.fw) || FIRMWARES[0];
  const printer = makePrinter({name: freeName(a.name, names), base, byKey, skeleton: neutralSkeleton(Math.max(1, Number(a.tools) || 1)), taken});
  // Originalwerte des Herstellers (Maschinengrenzen, Extruder-Versätze): nur Felder des Druckerkastens, den Versatz nur bei
  // unveränderter Werkzeuganzahl (sonst passt die Liste nicht mehr).
  const sameTools = Math.max(1, Number(a.tools) || 1) === (a.paramTools ?? 1);
  for (const [key, value] of Object.entries(a.params || {})) {
    if (byKey.get(key)?.box === 'printer' && (sameTools || key !== 'extruder_offset')) printer.settings[key] = structuredClone(value);
  }
  Object.assign(printer.settings, setupSettings(a));
  // Skripte des Herstellers (Start-, End-, Schicht-, Werkzeugwechselcode) in der Schreibweise der Prusa-Engine
  for (const [key, value] of Object.entries(a.scripts || {})) if (byKey.get(key)?.box === 'printer') printer.settings[key] = value;
  // Vorgaben des Herstellers für Rückzug und Hub gehören bei Prusa zum Prozess: werden beim Anlegen auf den aktiven Prozess gelegt
  if (Object.keys(a.process || {}).length) printer.process_defaults = structuredClone(a.process);
  if (a.compat) printer.compat = {level: a.compat.level, notes: [...(a.compat.notes || []), ...(a.catalogNotes || [])]};
  // Freigegebene Materialien: nur die angehakten (ein neuer Drucker bietet ohne Auswahl keine an)
  printer.materials = [...new Set(a.materials || [])];
  printer.model = String(a.model || '').trim();
  printer.catalog_id = a.catalog || '';
  if (a.exclude?.length) printer.exclude_areas = structuredClone(a.exclude); // Sperrflächen des Herstellers [minX, minY, maxX, maxY] in mm
  if (a.plates?.length) printer.plates = structuredClone(a.plates); // Druckplatten des Herstellers (im Druckerprofil bearbeitbar)
  if (a.firstLayerScripts?.length) { printer.first_layer_scripts = [...a.firstLayerScripts]; printer.first_layer_emulation = true; } // Schichtcode der ersten Schicht nachbilden (Hersteller rufen ihn auf, die Engine nicht)
  if (Object.keys(a.nozzleVariants || {}).length) printer.nozzle_applied = Number(a.nozzle); // Düse, deren Herstellerwerte im Profil stehen (für den späteren Düsenwechsel)
  if (a.variant) printer.variant = a.variant; // Herstellerbezeichnung des Modells: wählt beim Laden von Materialien deren druckerspezifische Werte
  printer.manufacturer = String(a.maker || '').trim() || 'Benutzerdefiniert';
  printer.host_type = a.host || fw.host;
  printer.web_url = a.connect ? String(a.address).trim() : '';
  return printer;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Herstellerwerte (Skripte, Maschinenwerte, Prozess-Vorgaben) eines Katalogeintrags für eine Düsengröße: Grundprofil plus Abweichungen. */
export function nozzleValues(entry, size) {
  const variant = (Number(size) === Number(entry.nozzle ?? 0.4) ? null : entry.nozzleVariants?.[Number(size).toFixed(1)]) || {};
  return {scripts: {...(entry.scripts || {}), ...(variant.scripts || {})}, params: {...(entry.params || {}), ...(variant.params || {})}, process: {...(entry.process || {}), ...(variant.process || {})}};
}

/** Herstellerwerte eines Materials (Katalog) für Drucker-Variante und Düsengröße. */
export function materialVarsFor(material, variant, size) {
  const by = material?.vendor?.byPrinter || {};
  return {...(material?.vendor?.values || {}), ...(by[variant] || {}), ...(Number(size) !== 0.4 ? by[`${variant} ${size}`] || {} : {})};
}

/**
 * Düsenwechsel an einem bestehenden Drucker: alle düsenabhängigen Herstellerwerte auf die neue Düse bringen.
 * Ein Wert wird nur ersetzt, wenn er noch dem Herstellerwert der bisherigen Düse entspricht; von Hand geänderte Werte bleiben und
 * werden gemeldet. Betroffen: Skripte und Maschinenwerte des Druckers, Prozess-Vorgaben (Drucker und Prozesse), Herstellerwerte der Materialien.
 * @param {object} printer Druckerprofil (wird verändert)
 * @param {object} entry Katalogeintrag des Druckers
 * @param {number} size neue Düse
 * @param {{processes?: object[], database?: object[]}} context Prozesse dieses Druckers, Materialdatenbank (cr3d-materials.json)
 * @returns {{from: number, to: number, updated: string[], kept: string[]}|null} null, wenn nichts zu tun ist
 */
export function syncNozzle(printer, entry, size, {processes = [], database = []} = {}) {
  size = Number(size);
  const from = Number(printer.nozzle_applied ?? entry?.nozzle ?? 0.4);
  if (!entry || !Number.isFinite(size) || size <= 0 || from === size) return null;
  if (!Object.keys(entry.nozzleVariants || {}).length) return null;
  const was = nozzleValues(entry, from), will = nozzleValues(entry, size);
  const updated = [], kept = [];
  const move = (target, key, before, after, label) => {
    if (same(before, after)) return;
    if (same(target[key], before)) {
      if (after === undefined) delete target[key]; else target[key] = structuredClone(after);
      updated.push(label);
    } else if (!same(target[key], after)) kept.push(label);
  };
  const keys = group => [...new Set([...Object.keys(was[group]), ...Object.keys(will[group])])];
  printer.settings ??= {};
  for (const key of keys('scripts')) move(printer.settings, key, was.scripts[key], will.scripts[key], `Skript ${key}`);
  for (const key of keys('params')) move(printer.settings, key, was.params[key], will.params[key], `Maschinenwert ${key}`);
  printer.process_defaults ??= {};
  for (const key of keys('process')) {
    move(printer.process_defaults, key, was.process[key], will.process[key], `Vorgabe ${key}`);
    for (const proc of processes) if (proc.values) { // Prozesse übernehmen die Vorgaben beim Anlegen: dieselbe Regel
      const label = `Prozess „${proc.name || proc.id}“: ${key}`;
      const before = proc.values[key];
      move(proc.values, key, was.process[key], will.process[key], label);
      if (proc.values[key] !== before) (proc.origins ??= {})[key] = `Hersteller: Düse ${size}`;
    }
  }
  // Druckerwert der Düse selbst: Prozesse, die noch die alte Düse tragen, folgen
  for (const proc of processes) if (proc.values && Number(proc.values.nozzle_diameter) === from) { proc.values.nozzle_diameter = size; (proc.origins ??= {}).nozzle_diameter = `Hersteller: Düse ${size}`; }
  printer.settings.nozzle_diameter = size;
  // Materialien aus der Materialdatenbank: Herstellerwerte der Düsenvariante
  for (const material of printer.material_profiles || []) {
    const source = database.find(m => m.id === material.id);
    if (!source?.vendor || !material.vars) continue;
    const before = materialVarsFor(source, printer.variant, from), after = materialVarsFor(source, printer.variant, size);
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) move(material.vars, key, before[key], after[key], `Material „${material.name}“: ${key}`);
  }
  printer.nozzle_applied = size;
  return {from, to: size, updated, kept};
}
