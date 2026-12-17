// Einstellungen, die die installierte Engine kennt, Simpliy aber noch nicht: aus dem Schema der Engine (--export-config-schema).
// Text- und Listenwerte bleiben außen vor (Skripte, Werte je Extruder): dafür braucht es eine geprüfte Darstellung.
const TYPES = new Set(['Bool', 'Int', 'Float', 'Percentage', 'FloatOrPercentage', 'Enum']);
const BOXES = ['printer', 'print', 'filament'];
const IGNORED = new Set(['printer_technology']);

const readable = key => { const t = key.replace(/_/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };

/** Katalogeinträge für alle unbekannten, darstellbaren Einstellungen des Schemas. */
export function newSpecs(schema, catalog) {
  const known = new Set(catalog.map(c => c.key));
  const out = [];
  for (const box of BOXES) {
    const items = schema?.[box]?.items ?? schema?.[box];
    if (!Array.isArray(items)) continue;
    for (const i of items) {
      if (typeof i?.name !== 'string' || !/^[a-z0-9_]+$/.test(i.name)) continue;
      if (known.has(i.name) || IGNORED.has(i.name) || !TYPES.has(i.type)) continue;
      known.add(i.name);
      const scopes = Array.isArray(i.overrides_in) ? i.overrides_in : [];
      out.push({
        key: i.name, box, perObject: box === 'print' && scopes.includes('Object'), perVolume: box === 'print' && scopes.includes('Volume'),
        label: readable(i.name), tab: 'Fortgeschritten', group: '', category: '', order: 0, unit: '',
        type: i.type, min: i.min ?? null, max: i.max ?? null, default: i.value, multiline: false,
        options: (i.enum_values || []).map(v => ({value: v, label: v})),
        tip: 'Neu in deiner PrusaSlicer-Version. Simpliy kennt und prüft diese Einstellung noch nicht; Name und Wirkung kommen von der Engine.',
      });
    }
  }
  return out;
}
