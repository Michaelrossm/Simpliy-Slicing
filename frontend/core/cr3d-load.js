// CR-3D-Materialien in die Bibliothek laden und nur den gewählten Druckern freigeben. Reine Logik, bekommt `state` übergeben.

/** Düse eines Druckers als Zahl (erste Düse bei mehreren). */
export function nozzleOf(printer) {
  const raw = printer?.settings?.nozzle_diameter;
  const first = Array.isArray(raw) ? raw[0] : String(raw ?? '').split(',')[0];
  const n = Number(first);
  return n > 0 ? n : 0.4;
}

/**
 * Gewählte Materialien laden und nur den gewählten Druckern freigeben.
 * Wichtig: „Keine Freigabe“ bedeutet bei einem Drucker „alle Materialien“. Damit die neuen Materialien nicht bei jedem
 * Drucker auftauchen, bekommen Drucker ohne Freigabeliste zuerst ihre bisherigen Materialien als ausdrückliche Liste.
 * @returns {{added: string[], skipped: string[], released: number}}
 */
export function loadMaterials({state, materials, printerIds, byKey, pick, explicit = []}) {
  state.filaments ??= [];
  const before = state.filaments.map(m => m.id);
  for (const printer of state.printers) {
    if (!(printer.materials || []).length && !printer.materials_explicit && !explicit.includes(printer.id)) printer.materials = [...before];
  }
  const targets = state.printers.filter(p => printerIds.includes(p.id));
  const added = [], skipped = [];
  for (const printer of targets) {
    const resolved = [];
    printer.material_profiles ??= [];
    for (const source of materials) {
      const existing = printer.material_profiles.find(m => m.id === source.id);
      if (existing) { skipped.push(source.name); resolved.push(existing.id); continue; }
      const settings = pick(source.settings, byKey, ['filament']);
      const nozzle = nozzleOf(printer);
      const pressure = source.pressureByNozzle?.[String(nozzle)] ?? source.pressureByNozzle?.[nozzle.toFixed(1)];
      if (pressure !== undefined) Object.assign(settings, {pressure_advance: 'enabled', pressure_advance_value: pressure});
      printer.material_profiles.push({id: source.id, name: source.name, manufacturer: source.manufacturer, type: source.type, colour: source.colour, colors: structuredClone(source.colors || []), source_kind: 'manufacturer', settings, ...(source.vendor ? {vars: {...source.vendor.values, ...(source.vendor.byPrinter?.[printer.variant] || {}), ...(nozzle !== 0.4 ? source.vendor.byPrinter?.[`${printer.variant} ${nozzle}`] || {} : {})}, vendor_source: source.vendor.source} : {})});
      added.push(source.id);
      resolved.push(source.id);
    }
    printer.materials = [...new Set([...(printer.materials || []), ...resolved])];
    printer.materials_explicit = true;
    printer.disabled_materials = (printer.disabled_materials || []).filter(id => !resolved.includes(id));
  }
  return {added, skipped, released: targets.length};
}
