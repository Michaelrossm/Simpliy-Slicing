// Nur die Darstellung der Filamentfarbe; Druckdaten und Materialwerte bleiben unverändert.
const hex = (value, fallback = '#808080') => /^#[0-9a-f]{6}$/i.test(value || '') ? value : fallback;

export function swatchStyle(color = {}) {
  const first = hex(color.colour);
  const second = hex(color.colour2, '#1e88e5');
  const alpha = color.transparent ? '99' : 'ff';
  const foreground = color.rainbow
    ? `linear-gradient(90deg,#e53935${alpha},#f9a825${alpha},#fdd835${alpha},#43a047${alpha},#1e88e5${alpha},#8e24aa${alpha})`
    : color.colour2 ? `linear-gradient(90deg,${first}${alpha} 50%,${second}${alpha} 50%)`
      : `linear-gradient(${first}${alpha},${first}${alpha})`;
  // Leuchtet im Dunkeln: heller Schein in der Mitte und grünlicher Glühring; Neon: sehr kräftige, leuchtende Farbe mit Farbschein
  const glowLayer = color.glow ? 'radial-gradient(circle at 50% 50%,#ffffffcc 0,#eaffd966 38%,#00000000 72%),' : '';
  const effects = [color.neon ? `filter:saturate(2.2) brightness(1.18);box-shadow:0 0 7px 1px ${first}` : '', color.glow ? 'box-shadow:0 0 9px 2px #b6ff7acc,inset 0 0 5px #eaffd9' : ''].filter(Boolean);
  // beides zugleich: Neon-Filter und grüner Glühring (der zweite box-shadow gewinnt)
  const base = color.transparent
    ? `background-image:${glowLayer}${foreground},conic-gradient(#888 25%,#ddd 0 50%,#888 0 75%,#ddd 0);background-size:100% 100%,${color.glow ? '100% 100%,' : ''}8px 8px`
    : `background-image:${glowLayer}${foreground}`;
  return effects.length ? `${base};${effects.join(';')}` : base;
}
