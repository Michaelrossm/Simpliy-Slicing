// Eigene Bezeichnungen von Simpliy fuer Auswahlwerte, die die Uebersetzung der installierten Engine nicht enthaelt.
export const OPTION_LABELS = {
  gcode_flavor: {reprap: 'RepRap (alt)', reprapfirmware: 'RepRapFirmware / Duet', repetier: 'Repetier', teacup: 'Teacup', makerware: 'MakerWare',
    marlin: 'Marlin', marlin2: 'Marlin 2', prusabuddy: 'Prusa-Firmware (Buddy)', klipper: 'Klipper', sailfish: 'Sailfish', mach3: 'Mach3 / LinuxCNC',
    machinekit: 'Machinekit', smoothie: 'Smoothieware'},
  thumbnails_format: {PNG: 'PNG', JPG: 'JPG', QOI: 'QOI'},
  arc_fitting: {emit_center: 'Bögen mit Mittelpunkt (G2/G3 I J)'},
  ensure_vertical_shell_thickness: {partial: 'Teilweise'},
  scarf_seam_placement: {nowhere: 'Nirgends', contours: 'Nur Konturen'},
  support_material: {none: 'Keine', enforcers_only: 'Nur erzwungene Stellen', everywhere: 'Überall'},
  toolchange_ordering: {optimized: 'Optimiert', cyclic: 'Zyklisch'},
  cooling_slowdown_logic: {uniform_cooling: 'Gleichmäßig kühlen', consistent_surface: 'Gleichmäßige Oberfläche'},
  pressure_advance: {automatic_calibration: 'Automatisch kalibrieren'},
  // 2026-12-08: in der Parameterhilfe als englische Rohwerte sichtbar (Galerieprüfung).
  top_one_perimeter_type: {top: 'Alle oberen Flächen', topmost: 'Nur oberste Fläche'},
  ironing_type: {top: 'Alle oberen Flächen', topmost: 'Nur oberste Fläche', solid: 'Alle massiven Flächen'},
  fuzzy_skin: {external: 'Nur Außenwand', all: 'Alle Wände'},
  draft_shield: {limited: 'Begrenzt'},
  gcode_label_objects: {octoprint: 'OctoPrint-Kommentare', firmware: 'Firmware (M486)'},
  slicing_mode: {regular: 'Normal', even_odd: 'Gerade/ungerade (Even-Odd)', close_holes: 'Löcher schließen'},
  brim_type: {no_brim: 'Kein Brim', outer_only: 'Nur außen', inner_only: 'Nur innen', outer_and_inner: 'Außen und innen'},
};
const PATTERNS = {rectilinear: 'Geradlinig', grid: 'Gitter', triangles: 'Dreiecke', stars: 'Sterne', cubic: 'Kubisch', line: 'Linie',
  concentric: 'Konzentrisch', honeycomb: 'Waben', gyroid: 'Gyroid', lightning: 'Blitz', monotonic: 'Monoton',
  monotoniclines: 'Monoton (Linien)', alignedrectilinear: 'Geradlinig ausgerichtet', '3dhoneycomb': '3D-Waben',
  hilbertcurve: 'Hilbert-Kurve', archimedeanchords: 'Archimedische Sehnen', octagramspiral: 'Achtstern-Spirale', adaptivecubic: 'Adaptiv kubisch',
  supportcubic: 'Stützend kubisch', zigzag: 'Zickzack'};
for (const key of ['fill_pattern', 'top_fill_pattern', 'bottom_fill_pattern']) OPTION_LABELS[key] = PATTERNS;

// Eigene Hilfetexte für Einstellungen, zu denen die installierte Engine keinen Text liefert.
export const OWN_TIPS = {
  nozzle_diameter: 'Durchmesser der Düsenöffnung. Davon hängen sinnvolle Linienbreiten und Schichthöhen ab.',
  filament_vendor: 'Hersteller des Filaments; dient der Zuordnung und ändert den Druck nicht.',
  bed_shape: 'Umriss der bedruckbaren Fläche des Betts.',
  bed_custom_model: 'Datei für die Darstellung des Betts; ändert den Druck nicht.',
  bed_custom_texture: 'Bilddatei für die Darstellung des Betts; ändert den Druck nicht.',
  over_support_interface_speed: 'Höchstgeschwindigkeit für Bauteilbahnen direkt über dem Stützkontakt.',
  over_support_interface_acceleration: 'Höchstbeschleunigung für Bauteilbahnen direkt über dem Stützkontakt.',
  thick_internal_bridges: 'Druckt Brücken im Inneren des Bauteils (erste geschlossene Schicht über der Füllung) als dickere, runde Bahnen. Trägt besser über lockerer Füllung, braucht etwas mehr Material. Ab PrusaSlicer 3.0.0-beta1.',
  internal_bridge_flow_ratio: 'Materialmenge für Brücken im Inneren. 0 = Standard der Engine. 1,2 = 20 % mehr. Werte unter 1 wirken nur bei dicken inneren Brücken. Ab PrusaSlicer 3.0.0-beta1.',
  wipe_into_infill: 'Nutzt das Material, das beim Farb- oder Materialwechsel gespült werden muss, für die Füllung. Spart Filament und macht den Reinigungsturm kleiner. Bei dünnen oder hellen Wänden kann die Mischfarbe durchscheinen. Nur bei Mehrfarbdruck mit Reinigungsturm. Ab PrusaSlicer 3.0.0-beta1.',
  wipe_into_objects: 'Druckt das Spülmaterial in dieses Objekt, es bekommt dadurch zufällige Farben. Nur für Teile, deren Farbe egal ist: am besten einen eigenen Prozess anlegen und nur diesem Modell zuweisen. Nur bei Mehrfarbdruck mit Reinigungsturm. Ab PrusaSlicer 3.0.0-beta1.',
};
['Brücke, keine Auflage', '25 % Auflage', '50 % Auflage', '75 % Auflage'].forEach((share, i) => {
  OWN_TIPS[`overhang_speed_${i}`] = `Geschwindigkeit für Überhangbahnen mit ${share} auf der Schicht darunter.`;
  OWN_TIPS[`overhang_fan_speed_${i}`] = `Lüfterdrehzahl für Überhangbahnen mit ${share} auf der Schicht darunter.`;
});
for (const axis of ['x', 'y', 'z', 'e']) {
  const name = axis === 'e' ? 'des Extruders' : `der Achse ${axis.toUpperCase()}`;
  const use = ' Maschinengrenze: wird für die Zeitschätzung und je nach Einstellung auch im G-Code verwendet.';
  OWN_TIPS[`machine_max_feedrate_${axis}`] = `Höchstgeschwindigkeit ${name}.${use}`;
  OWN_TIPS[`machine_max_acceleration_${axis}`] = `Höchstbeschleunigung ${name}.${use}`;
  OWN_TIPS[`machine_max_jerk_${axis}`] = `Größte sprunghafte Geschwindigkeitsänderung (Jerk) ${name}.${use}`;
}

for (const [key, where] of [['extrusion_width', 'alle Bahnen ohne eigenen Wert'], ['first_layer_extrusion_width', 'die erste Schicht'], ['perimeter_extrusion_width', 'Innenwände'], ['external_perimeter_extrusion_width', 'die Außenwand'], ['infill_extrusion_width', 'die Füllung'], ['solid_infill_extrusion_width', 'massive Füllung'], ['top_infill_extrusion_width', 'die Oberseite']]) {
  OWN_TIPS[key] = `Breite der gedruckten Linie für ${where}.`;
}
OWN_TIPS.automatic_extrusion_widths = 'Die Engine berechnet die Linienbreiten selbst aus der Düse.';

/** Texte der installierten Engine (Pruefsumme -> Text) in den Katalog einsetzen; sonst eigene Texte oder der Rohwert. */
export function applyEngineTexts(catalog, texts = {}, language = 'de') {
  for (const c of catalog) {
    if (c.tipHash) c.tip = texts[c.tipHash] || '';
    if (!c.tip && language === 'de' && OWN_TIPS[c.key]) c.tip = OWN_TIPS[c.key];
    if (c.labelHash && texts[c.labelHash]) c.label = texts[c.labelHash];
    for (const o of c.options || []) o.label = (language === 'de' ? OPTION_LABELS[c.key]?.[o.value] : null) || (o.labelHash && texts[o.labelHash]) || o.value;
  }
  return catalog;
}
