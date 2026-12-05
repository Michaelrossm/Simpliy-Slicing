/** Dual und Regenbogen sind alternative Farbmuster; Transparenz, Neon und „Leuchtet im Dunkeln“ sind unabhängig davon. Nur Darstellung, kein G-Code. */
export function setAppearance(material, field, value) {
  if (field === 'dual') {
    if (value) { material.colour2 ||= '#1e88e5'; delete material.rainbow; }
    else delete material.colour2;
  } else if (field === 'rainbow') {
    if (value) { material.rainbow = true; delete material.colour2; }
    else delete material.rainbow;
  } else if (field === 'transparent') {
    if (value) material.transparent = true; else delete material.transparent;
  } else if (field === 'neon') {
    if (value) material.neon = true; else delete material.neon;
  } else if (field === 'glow') {
    if (value) material.glow = true; else delete material.glow;
  } else if (field === 'colour2' && /^#[0-9a-f]{6}$/i.test(value || '')) material.colour2 = value;
}
