// Updates von Simpliy: bei jedem Start still nachsehen; geladen wird nur nach Rückfrage, ausgeführt nie.
// Alpha- und Beta-Versionen sehen alle, die selbst eine Vorabversion nutzen. Wer eine normale Version hat, muss sie ausdrücklich anhaken.

/** Kanal für die Suche: ohne eigene Wahl entscheidet die installierte Version („auto“). */
export function updateChannel(ui = {}) {
  if (ui.update_beta !== undefined) return ui.update_beta ? 'alpha' : 'release';
  return ui.update_channel || 'auto';
}

/** Zustand des Hakens „Auch Beta- und Alpha-Versionen anzeigen“. */
export function showsPreviews(ui = {}, current = '') {
  const channel = updateChannel(ui);
  return channel === 'auto' ? String(current).includes('-') : channel !== 'release';
}

/** env: {state (Getter), invoke, notify, update, render, confirmRemove, modalOpen, setUpdateInfo, resetUpdateInfo} */
export function createAppUpdateActions(env) {
  async function check() {
    const state = env.state;
    if (!globalThis.window?.__TAURI__ || !state) return;
    state.ui ??= {};
    let info;
    try {
      info = await env.invoke('check_app_update', {repo: state.ui.update_repo || '', channel: updateChannel(state.ui)});
    } catch {
      return; // ohne Netz still bleiben
    }
    if (!info?.newer) return;
    env.setUpdateInfo(info);
    env.render();
    const later = `Neue Version ${info.latest} verfügbar: Hilfe › Updates.`;
    // Kein Dialog über einem offenen Fenster (Einrichtung) und keine zweite Frage zur selben Version.
    if (!info.asset || env.modalOpen() || state.ui.update_declined === info.latest) return env.notify(later);
    const ok = await env.confirmRemove(`Neue Version ${info.latest} verfügbar (installiert: ${info.current}).\n\nJetzt herunterladen? Sie wird in den Download-Ordner geladen und nicht automatisch ausgeführt.`, {title: 'Update verfügbar', ok: 'Herunterladen', cancel: 'Später'});
    if (!ok) {
      state.ui.update_declined = info.latest;
      env.update();
      return;
    }
    try {
      env.notify(`Update gespeichert: ${await env.invoke('download_app_update', {url: info.asset.url, name: info.asset.name})}`);
    } catch (error) {
      env.notify(String(error), true);
    }
  }

  const fields = {
    'update-beta': async ({el}) => {
      env.state.ui.update_beta = el.checked;
      env.resetUpdateInfo();
      env.update();
      return true;
    },
  };

  return {fields, check};
}
