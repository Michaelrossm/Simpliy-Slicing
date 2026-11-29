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
  return color.transparent
    ? `background-image:${foreground},conic-gradient(#888 25%,#ddd 0 50%,#888 0 75%,#ddd 0);background-size:100% 100%,8px 8px`
    : `background-image:${foreground}`;
}
