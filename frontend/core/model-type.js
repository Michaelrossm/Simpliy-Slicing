// „Modelltyp ändern“: Ein Modell wird Zusatzkörper eines anderen Teils. Sein Netz wandert in dessen Koordinaten.
export const TYPE_LIMIT = 50000; // Das Netz wird im Arbeitsbereich gespeichert.

const inverse = m => {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!det) return null;
  return [[e * i - f * h, c * h - b * i, b * f - c * e], [f * g - d * i, a * i - c * g, c * d - a * f], [d * h - e * g, b * g - a * h, a * e - b * d]].map(r => r.map(v => v / det));
};
const determinant = ([[a, b, c], [d, e, f], [g, h, i]]) => a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
const apply = (m, p) => m.map(row => row[0] * p[0] + row[1] * p[1] + row[2] * p[2]);

/** Liefert den Zusatzkörper oder eine Fehlermeldung. box/targetBox: placement von Quelle und Ziel. */
export function asVolume(model, mesh, box, targetBox, kind) {
  const count = mesh.indices.length / 3;
  if (count > TYPE_LIMIT) return `„${model.name}“ hat ${count} Dreiecke. Als Zusatzkörper sind höchstens ${TYPE_LIMIT} möglich.`;
  if (model.volumes?.length) return `„${model.name}“ hat selbst Modifikatoren oder Schnitte. Diese bitte zuerst entfernen.`;
  const back = inverse(targetBox.rows);
  if (!back) return 'Das Zielteil hat eine Größe von 0.';
  const vertices = [];
  for (let i = 0; i < mesh.vertices.length; i += 3) {
    const world = apply(box.rows, [mesh.vertices[i], mesh.vertices[i + 1], mesh.vertices[i + 2]]).map((v, a) => v + box.offset[a] - targetBox.offset[a]);
    vertices.push(apply(back, world).map(v => Math.round(v * 1e5) / 1e5));
  }
  // Der Körper erhält die Spiegelung des Ziels beim Drucken erneut.
  const flip = determinant(box.rows) * determinant(targetBox.rows) < 0;
  const triangles = [];
  for (let i = 0; i < mesh.indices.length; i += 3) triangles.push([mesh.indices[i], mesh.indices[i + (flip ? 2 : 1)], mesh.indices[i + (flip ? 1 : 2)]]);
  const settings = kind === 'ParameterModifier' ? {perimeters: 4} : kind === 'ModelPart' && model.tool ? {extruder: model.tool} : {};
  return {kind, shape: 'mesh', name: model.name, mesh: {vertices, triangles}, settings, source: structuredClone(model)};
}
