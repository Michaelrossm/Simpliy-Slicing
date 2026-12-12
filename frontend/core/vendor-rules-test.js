// Prüfen von Herstellerregeln gegen die vorhandenen Druckerprofile und Materialien (ohne Engine, ohne Drucker).
// Getrennt von vendor-rules.js, weil hier die Auflösung der Skripte gebraucht wird.
import {validateRules, applyVendorRules} from './vendor-rules.js';
import {resolveScripts, resolveOrcaTokens} from './orca-variables.js';
import {resolveMaterialScripts, resolveMaterialTokens} from './material-variables.js';

const MARKER = /@(mat|orca):/;

/**
 * Regeln prüfen: Gültigkeit, dann jedes Katalog-Druckerprofil mit Markierungen mit Beispielmaterialien auflösen.
 * @param rules vollständiger Regelsatz
 * @param catalog Druckerkatalog
 * @param materials Materialien (mit `vars`)
 * @returns {{ok: boolean, errors: string[], checked: number, problems: string[]}}
 */
export function testRules(rules, {catalog = [], materials = []}) {
  const errors = validateRules(rules);
  if (errors.length) return {ok: false, errors, checked: 0, problems: []};
  const samples = materials.filter(m => m.vars && Object.keys(m.vars).length).slice(0, 3);
  const problems = [];
  let checked = 0;
  for (const entry of catalog.filter(e => e.scripts && Object.values(e.scripts).some(s => MARKER.test(String(s))))) {
    for (const material of samples.length ? samples : [{name: 'Beispiel', type: 'PLA', settings: {}, vars: {}}]) {
      const config = {configuration: {printer_settings: {...entry.scripts}}};
      const data = {materials: [material], values: {external_perimeter_speed: 60, layer_height: 0.2, nozzle_diameter: entry.nozzle ?? 0.4, filament_max_volumetric_speed: Number(material.settings?.filament_max_volumetric_speed) || 12}, plate: entry.plates?.[0] || '', rules};
      const issues = [...applyVendorRules(config, rules), ...resolveScripts(config, data), ...resolveMaterialScripts(config, data)];
      for (const [key, text] of Object.entries(config.configuration.printer_settings)) if (MARKER.test(String(text))) issues.push(`${key}: Markierung blieb unaufgelöst`);
      checked++;
      for (const issue of new Set(issues)) problems.push(`${entry.model || entry.id} / ${material.name}: ${issue}`);
    }
  }
  return {ok: problems.length === 0, errors: [], checked, problems: problems.slice(0, 30)};
}

/** Eine Markierung (oder einen Text mit Markierungen) mit einem Material auswerten. */
export function evaluateMarker(text, rules, material, plate = '') {
  const data = {materials: [material], plate, rules, values: {external_perimeter_speed: 60, layer_height: 0.2, nozzle_diameter: 0.4, filament_max_volumetric_speed: Number(material?.settings?.filament_max_volumetric_speed) || 12}};
  const a = resolveOrcaTokens(text, data);
  const b = resolveMaterialTokens(a.text, data);
  return {text: b.text, problems: [...new Set([...a.problems, ...b.problems])]};
}
