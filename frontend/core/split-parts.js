// Aus den Teilnetzen eines Modells eigene Modelle machen, die auf dem Bett genau dort liegen wie vorher.
// Jedes Teilnetz wird beim Laden neu zentriert; `anchor` ist seine alte Mitte (X/Y) und Unterkante im Netz des Originals.

/** `placed`: Ergebnis von `placement(model, mesh, bed)`. Jedes Teil steht auf dem Bett. */
export function partModels(model, placed, parts, id) {
  return parts.map((part, i) => {
    const moved = [0, 1].map(axis => placed.offset[axis] + placed.rows[axis].reduce((sum, v, k) => sum + v * part.anchor[k], 0));
    const made = {...structuredClone(model), id: id(), name: `${model.name} – Teil ${i + 1}`, path: part.path, position: moved};
    // Bemalung, Gruppe und Herkunft gehören zum ungeteilten Netz.
    for (const key of ['paint', 'signature', 'group', 'original_path', 'original_stamp', 'derived', 'repair_tolerance', 'simplify_tolerance', 'bedZ', 'sink', 'revision', 'straightSupports', 'supports', 'holes']) delete made[key];
    return made;
  });
}
