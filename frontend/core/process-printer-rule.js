// Regel: Ein Bauteil wird auf genau einem Drucker gedruckt. Es darf mehrere Prozesse mit verschiedenen Druckern geben,
// aber die Prozesse EINES Bauteils (Hauptprozess und zusätzliche Zonen-Prozesse) müssen denselben Drucker verwenden.

/**
 * @param model Bauteil ({name, process, zone_processes})
 * @param ids   Prozess-IDs dieses Bauteils (Haupt- und Zonenprozesse)
 * @param processes alle Prozesse
 * @param printerOf (Prozess) -> Drucker ({id, name}) oder undefined
 * @returns {string} Fehlermeldung oder '' wenn alles passt
 */
export function printerConflict(model, ids, processes, printerOf) {
  const used = new Map(); // Drucker-ID -> {name, prozesse[]}
  for (const id of [...new Set(ids.filter(Boolean))]) {
    const process = processes.find(p => p.id === id);
    if (!process) continue;
    const printer = printerOf(process);
    const key = printer?.id ?? '';
    if (!used.has(key)) used.set(key, {name: printer?.name || 'kein Drucker', processes: []});
    used.get(key).processes.push(process.name);
  }
  if (used.size < 2) return '';
  const parts = [...used.values()].map(u => `${u.processes.map(n => `„${n}“`).join(', ')} → ${u.name}`);
  return `Das Bauteil „${model.name}“ kann nur auf einem Drucker gedruckt werden, die gewählten Prozesse verwenden verschiedene: ${parts.join('; ')}. Bitte Prozesse mit demselben Drucker wählen oder den Drucker angleichen.`;
}

/** Prozess-IDs eines Bauteils: Hauptprozess (oder Ersatz, wenn keiner gesetzt ist) plus Zonenprozesse. */
export function modelProcessIds(model, fallbackId = '') {
  return [model.process || fallbackId, ...(model.zone_processes || [])];
}

/** Alle Bauteile mit Widerspruch. Liefert die Meldungen (leer = alles in Ordnung). */
export function printerConflicts(models, processes, printerOf, fallbackId = '') {
  return models.map(m => printerConflict(m, modelProcessIds(m, fallbackId), processes, printerOf)).filter(Boolean);
}
