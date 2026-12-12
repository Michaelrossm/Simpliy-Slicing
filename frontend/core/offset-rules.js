// Auto-Konfig-Offset-Regeln bearbeiten: reine Funktionen auf einer Regelliste (der Entwurf liegt im Prozess).
// Regel: {cat, option, enabled?, items: [{key, delta, enabled?}]}; Altformat: {cat, option, key, delta}.

/** Altformat verlustfrei auf `items` bringen. */
export function normalizeRule(rule) {
  rule.items ??= [{key: rule.key || '', delta: rule.delta || 0}];
  delete rule.key;
  delete rule.delta;
  return rule;
}

const matches = (rule, view) => rule.cat === view.cat && rule.option === view.option;

/**
 * Parameter einer Option holen; fehlt er, wird er (deaktiviert, mit `startDelta`) angelegt.
 * `view`: {cat, option}.
 */
export function itemFor(rules, view, key, startDelta = 0) {
  for (const rule of rules) {
    if (!matches(rule, view)) continue;
    const found = normalizeRule(rule).items.find(i => i.key === key && !i.scope);
    if (found) return found;
  }
  let rule = rules.find(r => matches(r, view));
  if (!rule) {
    rule = {cat: view.cat, option: view.option, items: []};
    rules.push(rule);
  }
  const item = {key, delta: startDelta, enabled: false};
  normalizeRule(rule).items.push(item);
  return item;
}

/** Ausnahme mit Gültigkeitsbereich (Drucker, Material, Schichthöhe) für einen Parameter anlegen; gilt vor der Standardregel. */
export function addException(rules, view, key, id) {
  let rule = rules.find(r => matches(r, view));
  if (!rule) { rule = {cat: view.cat, option: view.option, items: []}; rules.push(rule); }
  const item = {id, key, delta: 0, mode: 'delta', enabled: true, scope: {}};
  normalizeRule(rule).items.push(item);
  return item;
}
/** Ausnahme anhand ihrer Kennung finden. */
export function exceptionById(rules, view, id) {
  for (const rule of rules) if (matches(rule, view)) { const it = normalizeRule(rule).items.find(i => i.id === id); if (it) return it; }
  return null;
}
export function removeException(rules, view, id) {
  for (const rule of rules) if (matches(rule, view)) normalizeRule(rule).items = rule.items.filter(i => i.id !== id);
}
/** Alle Regeln einer Option auf den Standard zurücksetzen (keine Regeln; Werte der Prozesse bleiben unverändert). */
export function resetOption(rules, view) {
  for (const rule of rules) if (matches(rule, view)) { rule.items = []; delete rule.enabled; delete rule.scope; }
}

/** Alle Parameter einer Option (vorhandene plus `extraKeys`) an- oder ausschalten. Werte bleiben erhalten. */
export function setAllEnabled(rules, view, on, extraKeys = [], startDelta = () => 0) {
  const keys = new Set(extraKeys);
  for (const rule of rules) if (matches(rule, view)) for (const it of normalizeRule(rule).items) if (it.key) keys.add(it.key);
  for (const key of keys) itemFor(rules, view, key, startDelta(key)).enabled = on;
  if (on) for (const rule of rules) if (matches(rule, view)) rule.enabled = true;
}

/** Parameter einer Option entfernen. */
export function removeItem(rules, view, key) {
  for (const rule of rules) if (matches(rule, view)) normalizeRule(rule).items = rule.items.filter(i => i.key !== key || i.scope);
}
