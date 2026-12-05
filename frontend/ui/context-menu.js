// Eigenes Rechtsklickmenü. Das Browsermenü (Zurück, Aktualisieren, Drucken) ist in einem Programm nicht sinnvoll.
let open = null;

export function closeMenu() {
  open?.remove();
  open = null;
}

/** items: [{label, key?, disabled?, run}] oder null als Trennlinie. */
export function showMenu(x, y, items) {
  closeMenu();
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.setAttribute('role', 'menu');
  for (const item of items) {
    if (!item) {
      menu.append(document.createElement('hr'));
      continue;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.disabled = !!item.disabled;
    const label = document.createElement('span');
    label.textContent = item.label;
    const key = document.createElement('small');
    key.textContent = item.key || '';
    button.append(label, key);
    button.addEventListener('click', () => {
      closeMenu();
      item.run();
    });
    menu.append(button);
  }
  document.body.append(menu);
  const box = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(2, Math.min(x, innerWidth - box.width - 2))}px`;
  menu.style.top = `${Math.max(2, Math.min(y, innerHeight - box.height - 2))}px`;
  open = menu;
}

export const menuContains = node => !!open?.contains(node);
export const menuOpen = () => !!open;
