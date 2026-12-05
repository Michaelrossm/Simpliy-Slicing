// Rahmen aller Dialoge (Kopf, scrollbarer Inhalt, Fuß). Eigene Dialoge statt der Browser-Fenster; keine Zustandsabhängigkeit.
import {esc} from './process-dialog.js';

/** @returns {string} HTML eines Dialogs; `foot` sind zusätzliche Schaltflächen, `close` fügt „Schließen“ hinzu. */
export function shell(title,subtitle,body,foot='',close=true){
  return `<div class="overlay" data-action="click-backdrop"><section class="dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="dialog-head"><div><h2>${title}</h2><div class="subtitle">${subtitle}</div></div><button class="x" data-action="close-modal" title="Schließen">×</button></div>
    <div class="dialog-body" data-keep-scroll="dialog:${esc(title)}">${body}</div>
    <div class="dialog-foot"><span class="grow"></span>${foot}${close?'<button class="primary" data-action="close-modal">Schließen</button>':''}</div>
  </section></div>`;
}
