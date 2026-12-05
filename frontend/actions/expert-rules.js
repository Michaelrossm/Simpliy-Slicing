// Expertenmodus für Herstellerregeln: Aktionen. Standardmäßig aus; Änderungen liegen getrennt vom Original (`state.vendor_rules`).
import {ORIGINAL_RULES, mergeRules, diffRules, validateRules, exportRules, importRules} from '../core/vendor-rules.js';
import {testRules, evaluateMarker} from '../core/vendor-rules-test.js';
import {renderExpert} from '../ui/expert-rules.js';

const WARNING = `ACHTUNG – Expertenmodus für Herstellerregeln

Hier lassen sich die Regeln ändern, nach denen Simpliy G-Code für Bambu-, Orca- und ähnliche Drucker zusammensetzt.

• Falsche Regeln können fehlerhaften G-Code erzeugen.
• Das kann den Drucker beschädigen: Düse in die Druckplatte, Überhitzung, falsche Lüfter- oder Kammerbefehle, Kollisionen.
• Es gibt nur eine kleine, geprüfte Regelsprache. Die Prüfungen von Simpliy und der Engine bleiben bestehen.
• Die Originalregeln bleiben geschützt und sind jederzeit wiederherstellbar.

Jeden G-Code vor dem Druck in der Vorschau prüfen und den ersten Druck beaufsichtigen.

Expertenmodus wirklich einschalten?`;

export function createExpertRulesActions(env) {
  let draft = null, message = null, test = null, marker = '@mat:overall_chamber_temperature@', markerMaterial = '', busy = false;

  const saved = () => mergeRules(env.state.vendor_rules);
  const pretty = rules => JSON.stringify(rules, null, 2);
  const ensureDraft = () => { if (draft === null) draft = pretty(saved()); };
  /** Materialien mit Herstellerwerten (Bibliothek und Druckerprofile). */
  const materials = () => [...env.state.filaments, ...env.state.printers.flatMap(p => p.material_profiles || [])].filter((m, i, all) => m.vars && all.findIndex(x => x.id === m.id) === i);
  const parse = () => { try { return {rules: JSON.parse(draft)}; } catch (e) { return {error: `Kein gültiges JSON: ${e.message}`}; } };
  const say = (text, error = false, details = []) => { message = {text, error, details}; env.render(); };

  function validateDraft() {
    ensureDraft();
    const {rules, error} = parse();
    if (error) return {error: [error]};
    const errors = validateRules(rules);
    return errors.length ? {error: errors} : {rules};
  }

  const actions = {
    'expert-toggle': async () => {
      const on = Boolean(env.state.ui?.expert_rules);
      if (!on && !await env.confirmRemove(WARNING, {title: 'Expertenmodus einschalten', ok: 'Einschalten', cancel: 'Abbrechen'})) return;
      env.state.ui ??= {};
      env.state.ui.expert_rules = !on;
      draft = null; message = null; test = null;
      env.update();
    },
    'expert-validate': () => {
      const r = validateDraft();
      if (r.error) say('Die Regeln sind ungültig.', true, r.error); else say('Die Regeln sind gültig.');
    },
    'expert-test': () => {
      const r = validateDraft();
      if (r.error) return say('Die Regeln sind ungültig. Ein Test ist erst danach möglich.', true, r.error);
      busy = true;
      // Beispielmaterialien: die des Arbeitsbereichs, sonst die Herstellerwerte der Materialdatenbank (damit der Test auch ohne geladene Materialien aussagt)
      const fromDatabase = list => (list || []).filter(m => m.vendor?.values).slice(0, 3).map(m => ({...m, vars: {...m.vendor.values}}));
      Promise.all([env.fetchJson('./printer-catalog.json').catch(() => []), env.fetchJson('./cr3d-materials.json').catch(() => [])]).then(([catalog, database]) => {
        const own = materials();
        test = testRules(r.rules, {catalog, materials: own.length ? own : fromDatabase(database)});
        message = null;
      }).finally(() => { busy = false; env.render(); });
    },
    'expert-apply': async () => {
      const r = validateDraft();
      if (r.error) return say('Nicht übernommen: Die Regeln sind ungültig.', true, r.error);
      const change = diffRules(r.rules);
      if (!await env.confirmRemove('Die Regeln werden gespeichert und gelten ab sofort für jeden Export.\n\nFehlerhafte Regeln können fehlerhaften G-Code erzeugen und den Drucker beschädigen. Übernehmen?', {title: 'Regeln übernehmen', ok: 'Übernehmen', cancel: 'Abbrechen'})) return;
      if (Object.keys(change).length) env.state.vendor_rules = change; else delete env.state.vendor_rules;
      draft = null; test = null;
      env.update();
      say(Object.keys(change).length ? 'Änderungen gespeichert (getrennt vom Original).' : 'Keine Abweichung vom Original: nichts gespeichert.');
    },
    'expert-reload': () => { draft = null; message = null; env.render(); },
    'expert-reset-section': async ({el}) => {
      const section = el.dataset.section;
      if (!await env.confirmRemove(`Abschnitt „${section}“ auf die Originalwerte zurücksetzen? Die eigenen Änderungen darin gehen verloren.`)) return;
      const rest = {...env.state.vendor_rules}; delete rest[section];
      if (Object.keys(rest).length) env.state.vendor_rules = rest; else delete env.state.vendor_rules;
      draft = null; test = null; message = null;
      env.update();
    },
    'expert-reset-all': async () => {
      if (!await env.confirmRemove('Alle eigenen Regeländerungen löschen und auf die Originalwerte zurücksetzen?')) return;
      delete env.state.vendor_rules;
      draft = null; test = null; message = null;
      env.update();
    },
    'expert-marker-test': () => {
      const material = materials().find(m => m.id === markerMaterial) || materials()[0];
      const r = validateDraft();
      if (r.error) return say('Die Regeln sind ungültig.', true, r.error);
      if (!material) return say('Kein Material mit Herstellerwerten vorhanden.', true);
      const result = evaluateMarker(marker, r.rules, material, '');
      message = {text: result.problems.length ? 'Auswertung mit Meldungen.' : 'Auswertung erfolgreich.', error: result.problems.length > 0, details: result.problems, marker: result.text};
      env.render();
    },
    'expert-export': () => {
      env.download(new Blob([JSON.stringify(exportRules(env.state.vendor_rules), null, 2)], {type: 'application/json'}), 'Herstellerregeln.simpliyrules.json');
      env.notify('Regeländerungen exportiert.');
    },
    'expert-import': () => env.pickFile('.json', async file => {
      let data;
      try { data = JSON.parse(await file.text()); } catch (e) { return say(`Datei nicht lesbar: ${e.message}`, true); }
      const r = importRules(data);
      if (r.errors.length) return say('Import abgelehnt.', true, r.errors);
      if (!await env.confirmRemove('Importierte Regeländerungen ersetzen die bisherigen eigenen Änderungen. Fortfahren?')) return;
      if (Object.keys(r.changes).length) env.state.vendor_rules = r.changes; else delete env.state.vendor_rules;
      draft = null; test = null; message = null;
      env.update();
      say('Regeländerungen importiert.');
    }),
  };

  /** Änderungen an Eingabefeldern (Editor, Markierung, Material); true = behandelt. */
  function change(el) {
    if (el.hasAttribute('data-expert-draft')) { draft = el.value; return true; }
    if (el.hasAttribute('data-expert-marker')) { marker = el.value; return true; }
    if (el.hasAttribute('data-expert-material')) { markerMaterial = el.value; return true; }
    return false;
  }

  function render() {
    if (env.state.ui?.expert_rules) ensureDraft();
    const mats = materials();
    return renderExpert({state: env.state, draft: draft ?? '', message, test, marker, markerMaterial: markerMaterial || mats[0]?.id || '', materials: mats, busy});
  }

  return {actions, change, render, original: ORIGINAL_RULES};
}
