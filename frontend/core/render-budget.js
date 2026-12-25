/* Auflösung der 3D-Ansicht: doppelt fein rechnen, solange die Bildfläche klein genug ist.
 * Große Fenster (z. B. 2560 × 1440) rechneten bisher rund 15 Millionen Pixel mit Kantenglättung und Schatten;
 * das kostet Grafikspeicher und Leistung, ohne sichtbar zu helfen. */
export const PIXEL_BUDGET = 6_000_000;

/** Rechenpixel je Bildschirmpixel und Richtung: höchstens 2, nie gröber als der Bildschirm selbst. */
export function renderRatio(width, height, device = 1, budget = PIXEL_BUDGET) {
  const screen = device > 0 ? device : 1;
  const fit = width > 0 && height > 0 ? Math.sqrt(budget / (width * height)) : 2;
  return Math.max(Math.min(screen, 2), Math.min(2, fit));
}
