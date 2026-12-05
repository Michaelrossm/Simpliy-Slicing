// Mehrfachauswahl in Listen: Klick, Strg+Klick, Umschalt+Klick. Das Hauptelement bleibt im Arbeitsbereich,
// die zusätzlichen Markierungen gelten nur, solange das Hauptelement dazugehört.

/** Alle markierten Einträge in Listenreihenfolge; wurde das Hauptelement anderswo gewechselt, zählt nur dieses. */
export function marked(set, primary, ids) {
  if (!set.has(primary)) return ids.includes(primary) ? [primary] : [];
  return ids.filter(id => set.has(id));
}

/** Verändert `set` und liefert das neue Hauptelement. */
export function pick(set, primary, ids, id, {ctrl = false, shift = false} = {}) {
  const current = marked(set, primary, ids);
  set.clear();
  if (shift && ids.includes(primary)) {
    const [a, b] = [ids.indexOf(primary), ids.indexOf(id)].sort((x, y) => x - y);
    for (const x of [...(ctrl ? current : []), ...ids.slice(a, b + 1)]) set.add(x);
    return primary; // Anker bleibt, damit der Bereich erweitert oder verkleinert werden kann
  }
  if (!ctrl) {
    set.add(id);
    return id;
  }
  for (const x of current) set.add(x);
  if (!set.has(id)) {
    set.add(id);
    return id;
  }
  if (set.size === 1) return id; // das letzte markierte Element bleibt markiert
  set.delete(id);
  return id === primary ? [...set].at(-1) : primary;
}

/** Gruppierte Teile werden immer gemeinsam markiert. */
export function withGroups(ids, models) {
  const groups = new Set(models.filter(m => m.group && ids.includes(m.id)).map(m => m.group));
  return models.filter(m => ids.includes(m.id) || groups.has(m.group)).map(m => m.id);
}
