// Geladene Modelldateien beobachten: Wird eine Datei überschrieben, fragt Simpliy, ob sie neu geladen werden soll.

/**
 * @param env {stamps(paths), confirm(text, opts), reload(path), busy(), notify(text, isError)}
 */
export function createFileWatch(env) {
  const loaded = new Map();   // Pfad -> Stand der angezeigten Datei
  const pending = new Map();  // geändert, aber vielleicht noch beim Schreiben
  const declined = new Map(); // dieser Stand wurde abgelehnt
  let running = false;

  const name = path => path.split(/[\\/]/).pop();

  async function reload(path, stamp) {
    if (!await env.reload(path)) return false;
    loaded.set(path, stamp);
    pending.delete(path);
    declined.delete(path);
    return true;
  }

  const ask = (path, extra) => env.confirm(`Die Datei „${name(path)}“ wurde geändert.\n\n${extra}`,
    {title: 'Modell neu laden?', ok: 'Neu laden', cancel: 'Nicht laden'});

  return {
    remember(path, stamp) {
      if (!stamp) return;
      loaded.set(path, stamp);
      pending.delete(path);
      declined.delete(path);
    },

    /** Gespeicherter Stand einer Datei, die gerade nicht selbst angezeigt wird. */
    baseline(path, stamp) {
      if (stamp && !loaded.has(path)) loaded.set(path, stamp);
    },

    /** Regelmäßige Prüfung. Gefragt wird erst, wenn sich die Datei zwischen zwei Prüfungen nicht mehr ändert. */
    async check(paths) {
      const watched = paths.filter(p => loaded.has(p));
      if (running || !watched.length || env.busy()) return;
      running = true;
      try {
        const now = await env.stamps(watched);
        for (const [i, path] of watched.entries()) {
          const stamp = now[i];
          if (!stamp || stamp === loaded.get(path)) { pending.delete(path); continue; }
          if (declined.get(path) === stamp) continue;
          if (pending.get(path) !== stamp) { pending.set(path, stamp); continue; }
          if (env.busy()) break;
          pending.delete(path);
          if (!await ask(path, 'Soll das Modell auf der Platte neu geladen werden?')) declined.set(path, stamp);
          else if (!await reload(path, stamp)) declined.set(path, stamp);
        }
      } finally {
        running = false;
      }
    },

    /** Vor dem Slicen: Die Engine liest die Datei von der Platte, also darf nichts Veraltetes angezeigt werden. */
    async ensureCurrent(paths) {
      const watched = [...new Set(paths)].filter(p => loaded.has(p));
      if (!watched.length) return true;
      const now = await env.stamps(watched);
      for (const [i, path] of watched.entries()) {
        if (!now[i] || now[i] === loaded.get(path)) continue;
        if (!await ask(path, 'Zum Fortfahren muss sie neu geladen werden.') || !await reload(path, now[i])) return false;
      }
      return true;
    },
  };
}
