// Vorschlagslisten für das Material: gängige Hersteller (im deutschsprachigen Handel) und Materialarten.
// Es sind nur Vorschläge; Hersteller und Art lassen sich immer auch von Hand eintragen.

export const MANUFACTURERS = [
  '3DJake', 'Add:north', 'Amazon Basics', 'Anycubic', 'BASF Forward AM (Ultrafuse)', 'Bambu Lab', 'colorFabb', 'Creality', 'CR-3D', 'Das Filament',
  'Devil Design', 'Elegoo', 'Eolas Prints', 'Eryone', 'eSUN', 'Extrudr', 'Fiberlogy', 'Fillamentum', 'Filamentworld', 'Formfutura', 'Geeetech',
  'Generic', 'Gembird', 'Hatchbox', 'Kimya', 'Numakers', 'Overture', 'Polymaker', 'Print With Smile', 'Prusa Research (Prusament)', 'Raise3D', 'Recreus',
  'Rosa3D', 'Sakata 3D', 'Spectrum', 'Sunlu', 'Ultimaker', 'Verbatim', 'Sonstige',
];

export const MATERIAL_TYPES = [
  'PLA', 'PLA+', 'PLA-CF', 'PETG', 'PETG-CF', 'PET', 'PCTG', 'ABS', 'ASA', 'TPU', 'TPE', 'FLEX', 'PA', 'PA-CF', 'PA12', 'PC', 'PC-CF', 'PP', 'PVA', 'BVOH',
  'HIPS', 'PEI', 'PEEK', 'PPS', 'PPA', 'Nylon',
];

/** Hersteller-Vorschläge samt der bereits benutzten (aus der Materialliste), ohne Doppelte. */
export const vendorSuggestions = (used = []) => [...new Set([...MANUFACTURERS, ...used.filter(Boolean)])].sort((a, b) => a.localeCompare(b, 'de'));
