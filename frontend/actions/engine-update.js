// Prusa-Engine: beim Start (höchstens alle 12 Stunden) nach einer neueren Version suchen, wenn der Nutzer das eingestellt hat.
// Installiert wird nie ohne Rückfrage: Die Warnung nennt, dass eine Engine, die neuer ist als die von Simpliy geprüfte,
// zu Problemen führen kann. Die bisherige Engine bleibt installiert.

/** Warntext vor dem Installieren einer Engine-Version. `tested`: ist sie von Simpliy geprüft; `known`: zuletzt geprüfte Version. */
export function updateWarning(version, tested, known) {
  const base = `PrusaSlicer ${version} installieren und verwenden?\n\n`;
  return tested
    ? `${base}Diese Version hat Simpliy geprüft. Die bisherige Version bleibt installiert und lässt sich unter Hilfe › Slicing-Engine wieder wählen.`
    : `${base}Warnung: Diese Version ist neuer als die von Simpliy zuletzt geprüfte (${known || 'unbekannt'}). Das kann zu Problemen führen: abweichende Einstellungen, Fehler beim Slicen, falscher G-Code oder Abstürze. Bitte jeden G-Code vor dem Druck in der Vorschau prüfen. Die bisherige Version bleibt installiert und lässt sich wieder wählen.`;
}

/** env: {state (Getter), notify, update, setJobStatus, resetEngine, confirmRemove} */
export function createEngineUpdateActions(env) {
  const HOURS = 12;
  let running = false;

  /** Neueste Version aus der Liste, die nicht schon die aktive ist. */
  const newest = (list, active) => (list?.releases || []).find(r => r.path?.toLowerCase() !== String(active || '').toLowerCase()) || null;

  /**
   * Sucht eine neuere Engine und fragt vor dem Installieren (immer mit Warnung bei ungeprüften Versionen).
   * `force`: auch wenn die Prüfung abgeschaltet ist oder kürzlich lief, und auch mit Meldung „bereits neueste“.
   */
  async function check({force = false} = {}) {
    const state = env.state;
    if (running || !window.__TAURI__ || !state?.engine_path) return;
    state.ui ??= {};
    if (!force) {
      if (state.ui.engine_auto_update === false) return;
      if (Date.now() - Number(state.ui.engine_checked_at || 0) < HOURS * 3600 * 1000) return;
    }
    running = true;
    state.ui.engine_checked_at = Date.now();
    try {
      env.setJobStatus('Suche nach neuer Prusa-Engine');
      const list = await window.__TAURI__.core.invoke('engine_releases');
      const next = (list?.releases || [])[0];
      const active = (list?.releases || []).find(r => r.path && r.path.toLowerCase() === state.engine_path.toLowerCase());
      // Die erste Version der Liste ist die neueste; ist sie schon aktiv (oder älter als die aktive), gibt es nichts anzubieten.
      if (!next || next.version === active?.version) {
        if (force) env.notify('Die Prusa-Engine ist bereits die neueste Version.');
        return;
      }
      if (!force && state.ui.engine_declined === next.version) return;
      const ok = await env.confirmRemove(`Neue Prusa-Engine ${next.version} verfügbar${active ? ` (aktiv: ${active.version})` : ''}.\n\n${updateWarning(next.version, next.tested, list.tested)}`);
      if (!ok) {
        state.ui.engine_declined = next.version;
        return;
      }
      env.setJobStatus('Prusa-Engine wird installiert');
      const path = await window.__TAURI__.core.invoke('install_engine', {version: next.version, url: next.url, confirmed: true});
      state.engine_path = path;
      env.resetEngine();
      env.update();
      env.notify(`Prusa-Engine ${next.version} installiert und aktiv. Die alte Version bleibt installiert und ist unter Hilfe › Slicing-Engine wählbar.`);
    } catch (error) {
      // Kein Netz: still bleiben. Ausdrücklicher Aufruf oder Unverträglichkeit: melden.
      if (force || /nicht übernommen|nicht kompatibel/.test(String(error))) env.notify(String(error), true);
    } finally {
      running = false;
      env.setJobStatus('Bereit');
    }
  }

  const actions = {
    async 'engine-check-now'() {
      await check({force: true});
    },
  };

  const fields = {
    // Update-Kanal für Simpliy und die Prusa-Engine: alpha, beta oder release.
    'update-channel': async ({el}) => {
      env.state.ui.update_channel = ['alpha', 'beta', 'release'].includes(el.value) ? el.value : 'alpha';
      env.state.ui.engine_checked_at = 0;
      env.resetUpdateInfo();
      env.update();
      return true;
    },
    'engine-auto-update': async ({el}) => {
      env.state.ui.engine_auto_update = el.checked;
      env.update();
      return true;
    },
  };

  return {actions, fields, check, newest};
}
