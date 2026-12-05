// Erzeugt die Prüfmatrix für den Echt-Engine-Test (Rust: bambu_scripts_real_engine): je portiertem Bambu-Drucker × Material × Druckplatte
// die Skripte nach der Auflösung durch die Simpliy-Resolver (orca-variables.js, material-variables.js), genau wie beim Auftragsbau.
// Aufruf: node tools/bambu-slice-matrix.mjs AUSGABE.json
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {resolveScripts} from '../frontend/core/orca-variables.js';
import {resolveMaterialScripts, plateBedTemperature} from '../frontend/core/material-variables.js';
import {mergeRules, applyVendorRules, validateRules, ORIGINAL_RULES} from '../frontend/core/vendor-rules.js';
import {emulateFirstLayer} from '../frontend/core/first-layer.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2];
// --experte: zusätzlich eigene Regeln des Expertenmodus (Zuordnung + Zusatzzeilen mit Bedingung und Markierung) durch die echte Engine schicken
const expert = process.argv.includes('--experte');
// --duesen: nur die weiteren Düsengrößen (0,2 / 0,6 / 0,8 mm) mit Skripten und Material-Herstellerwerten der Düsenvariante
const nozzlesOnly = process.argv.includes('--duesen');
// --erste-schicht: alle Bambu-/Orca-Profile mit Nachbildung der ersten Schicht (firstLayerScripts), je Skriptfeld mit Sonde (Wert von layer_num und layer_z)
const firstLayerMode = process.argv.includes('--erste-schicht');
const expertRules = mergeRules({substitutions: {mein_fluss: 'filament_max_volumetric_speed[0]'}, additions: [
  {id: 'test_start', script: 'start_gcode', where: 'start', text: 'M117 Experte Fluss {mein_fluss}'},
  {id: 'test_layer', script: 'layer_gcode', where: 'end', condition: process.env.EXPERT_COND || 'layer_num == 1', text: 'M117 Experte Luefter @mat:max_additional_fan@ L{layer_num}'}]});
if (expert && validateRules(expertRules).length) throw Error('Expertenregeln ungültig');
if (!out) { console.error('Aufruf: node tools/bambu-slice-matrix.mjs AUSGABE.json'); process.exit(2); }
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'frontend/printer-catalog.json'), 'utf8'));
const materials = JSON.parse(fs.readFileSync(path.join(root, 'frontend/cr3d-materials.json'), 'utf8')).filter(m => m.vendor);
// je Materialart ein Vertreter, dazu die Materialien mit den auffälligsten Originalwerten
const types = nozzlesOnly ? ['PLA', 'ABS'] : ['PLA', 'PETG', 'ABS', 'TPU', 'PA', 'PC'];
const chosen = [];
for (const type of types) {
  const m = materials.find(x => String(x.type).toUpperCase().startsWith(type));
  if (m) chosen.push(m);
}
const chamber = materials.find(m => m.vendor.values.chamber_temperatures > 0);
if (chamber && !nozzlesOnly && !chosen.includes(chamber)) chosen.push(chamber);
const plates = expert || nozzlesOnly ? ['Textured PEI Plate'] : ['Textured PEI Plate', 'Cool Plate'];
const cases = [];
const problems = [];
for (const entryBase of catalog.filter(e => e.variant && e.scripts?.start_gcode)) {
  const sizes = nozzlesOnly ? Object.keys(entryBase.nozzleVariants || {}).map(Number) : [0.4];
  for (const size of sizes) {
  // Düsenvariante: Skripte des Grundprofils mit den Abweichungen der gewählten Düse (wie der Assistent)
  const variantOf = size === 0.4 ? {} : entryBase.nozzleVariants[size.toFixed(1)] || {};
  const entry = {...entryBase, nozzle: size, scripts: {...entryBase.scripts, ...(variantOf.scripts || {})}};
  for (const material of chosen) {
    for (const plate of plates) {
      const settings = {...material.settings};
      const config = {configuration: {printer_settings: {...entry.scripts}}};
      const data = {materials: [{...material, settings, vars: {...material.vendor.values, ...(material.vendor.byPrinter?.[entry.variant] || {}), ...(size !== 0.4 ? material.vendor.byPrinter?.[`${entry.variant} ${size}`] || {} : {})}}], values: {external_perimeter_speed: 60, layer_height: 0.2, nozzle_diameter: entry.nozzle, filament_max_volumetric_speed: settings.filament_max_volumetric_speed}, plate};
      const rules = expert ? expertRules : ORIGINAL_RULES;
      data.rules = rules;
      const plateTemp = plateBedTemperature(ORIGINAL_RULES, plate, [data.materials[0]]);
      const issues = [...applyVendorRules(config, rules), ...resolveScripts(config, data), ...resolveMaterialScripts(config, data)];
      if (issues.length) problems.push(`${entry.id} / ${material.name} / ${plate}: ${[...new Set(issues)].join(' | ')}`);
      cases.push({id: entry.id, material: material.name, plate, nozzle: entry.nozzle, shape: entry.shape, height: entry.z, exclude: entry.exclude || [],
        scripts: config.configuration.printer_settings, filament: {type: settings.filament_type, vendor: settings.filament_vendor, temperature: settings.temperature,
          first: settings.first_layer_temperature, bed: plateTemp?.bed ?? settings.bed_temperature, bedFirst: plateTemp?.first ?? settings.bed_temperature, flow: settings.filament_max_volumetric_speed}, resolved: !issues.length, issues, expect: expert ? ['M117 Experte Fluss ', 'M117 Experte Luefter '] : [], layer: size <= 0.2 ? 0.1 : 0.2,
        flavor: entry.flavor || 'marlin2', relativeE: entry.params?.use_relative_e_distances ?? null, bambu: true});
    }
  }
  }
}
if (firstLayerMode) {
  cases.length = 0; problems.length = 0;
  const sample = materials.find(m => m.id === 'bambu-pla-basic');
  for (const entry of catalog.filter(e => e.firstLayerScripts?.length)) {
    const bambu = Boolean(entry.variant);
    const material = bambu ? {...sample, vars: {...sample.vendor.values, ...(sample.vendor.byPrinter?.[entry.variant] || {})}} : {name: 'Beispiel PLA', type: 'PLA', settings: {filament_type: 'PLA', filament_max_volumetric_speed: 15}, vars: {}};
    const plate = bambu ? 'Textured PEI Plate' : '';
    // Sonden: jedes nachzubildende Feld bekommt am Anfang und Ende eine Zeile mit layer_num und layer_z (Wert der ersten Schicht im Startcode, der zweiten im Schichtcode)
    const scripts = {...entry.scripts};
    for (const field of entry.firstLayerScripts) scripts[field] = `; PROBE ${field} BEGIN L{layer_num} Z{layer_z}\n${scripts[field]}${scripts[field].endsWith('\n') ? '' : '\n'}; PROBE ${field} END\n`;
    const config = {configuration: {printer_settings: scripts}};
    const data = {materials: [material], values: {external_perimeter_speed: 60, layer_height: 0.2, nozzle_diameter: entry.nozzle ?? 0.4, filament_max_volumetric_speed: Number(material.settings?.filament_max_volumetric_speed) || 12}, plate, rules: ORIGINAL_RULES};
    const issues = [...emulateFirstLayer(config, entry.firstLayerScripts), ...applyVendorRules(config, ORIGINAL_RULES), ...resolveScripts(config, data), ...resolveMaterialScripts(config, data)];
    const shape = entry.shape || `0x0, ${entry.x}x0, ${entry.x}x${entry.y}, 0x${entry.y}`;
    if (issues.length) problems.push(`${entry.id}: ${[...new Set(issues)].join(' | ')}`);
    cases.push({id: entry.id, material: material.name, plate, nozzle: entry.nozzle ?? 0.4, shape, height: entry.z ?? 250, tools: entry.tools ?? 1, exclude: [], scripts: config.configuration.printer_settings,
      filament: {type: 'PLA', vendor: material.settings?.filament_vendor, temperature: 210, first: 215, bed: 60, bedFirst: 60, flow: Number(material.settings?.filament_max_volumetric_speed) || 15},
      resolved: !issues.length, issues, expect: [], layer: 0.2, probe: entry.firstLayerScripts, firstLayerHeight: 0.2,
      // Druckerwerte, die der Assistent aus dem Katalog übernimmt und die die Engine beim Prüfen der Skripte braucht (G92 E0 verlangt relative Extrusion)
      flavor: entry.flavor || ({marlin2: 'marlin2', klipper: 'klipper', reprapfirmware: 'reprapfirmware'})[entry.fw] || 'marlin2', relativeE: entry.params?.use_relative_e_distances ?? null, bambu});
  }
}
fs.writeFileSync(out, JSON.stringify(cases));
console.log(`${cases.length} Fälle (${new Set(cases.map(c => c.id)).size} Drucker × ${chosen.length} Materialien × ${plates.length} Platten), davon ${cases.filter(c => !c.resolved).length} nicht auflösbar`);
for (const p of problems.slice(0, 10)) console.log(' -', p.slice(0, 300));
