// Herstellerunabhängige Zusatzangaben eines Druckers: Sperrflächen und Druckplatten. Beide sind im Druckerprofil bearbeitbar (Textfelder)
// und werden als normale Listen im Profil gespeichert; der Katalog liefert nur die Vorbelegung.

/** Sperrflächen als Text: eine je Zeile, „minX, minY, maxX, maxY“ in mm. */
export const formatAreas = areas => (areas || []).map(a => a.join(', ')).join('\n');

/**
 * Text -> Sperrflächen. Ungültige Zeilen werden gemeldet, nicht stillschweigend übergangen.
 * @returns {{areas: number[][], errors: string[]}}
 */
export function parseAreas(text) {
  const areas = [], errors = [];
  String(text || '').split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const n = line.split(/[,;\s]+/).filter(Boolean).map(Number);
    if (n.length !== 4 || n.some(v => !Number.isFinite(v))) errors.push(`Zeile ${i + 1}: vier Zahlen erwartet (minX, minY, maxX, maxY)`);
    else if (!(n[0] < n[2] && n[1] < n[3])) errors.push(`Zeile ${i + 1}: Minimum muss kleiner als Maximum sein`);
    else areas.push(n);
  });
  return {areas, errors};
}

/** Druckplatten als Text: eine je Zeile. */
export const formatPlates = plates => (plates || []).join('\n');

/** Text -> Plattenliste ohne Leerzeilen und Doppelte. */
export const parsePlates = text => [...new Set(String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean))];
