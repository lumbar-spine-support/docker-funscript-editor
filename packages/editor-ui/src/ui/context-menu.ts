import { h, icon } from '../util/dom.ts';

export type MenuItem =
  | { label: string; icon?: string; shortcut?: string; disabled?: boolean; danger?: boolean; action: () => void }
  | 'divider';

let current: HTMLElement | null = null;

function close(): void {
  current?.remove();
  current = null;
  document.removeEventListener('pointerdown', onOutside, true);
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('blur', close);
}

function onOutside(e: Event): void {
  if (!current || current.contains(e.target as Node)) return;
  close();
  // A left click outside only dismisses the menu: don't let it place points, seek, etc.
  if (e instanceof PointerEvent && e.button === 0) {
    e.stopPropagation();
    e.preventDefault();
  }
}

/** True while a context menu is open. */
export function isContextMenuOpen(): boolean {
  return current !== null;
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.stopPropagation();
    close();
  }
}

/** Show a context menu at viewport coordinates. */
export function showContextMenu(x: number, y: number, items: MenuItem[]): void {
  close();
  const menu = h('ul.dropdown-menu.show.fse-context-menu', { role: 'menu' });
  for (const item of items) {
    if (item === 'divider') {
      menu.append(h('li', null, h('hr.dropdown-divider')));
      continue;
    }
    const btn = h('button.dropdown-item.d-flex.align-items-center.gap-2', {
      type: 'button',
      disabled: item.disabled,
      class: item.danger ? 'text-danger' : undefined,
      onclick: () => {
        close();
        item.action();
      },
    },
    item.icon ? icon(item.icon) : h('span.fse-menu-icon-spacer'),
    h('span.flex-grow-1', null, item.label),
    item.shortcut ? h('kbd.fse-kbd-hint', null, item.shortcut) : null);
    menu.append(h('li', null, btn));
  }
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - r.width - 4)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - r.height - 4)}px`;
  current = menu;
  setTimeout(() => {
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', close);
  });
}
