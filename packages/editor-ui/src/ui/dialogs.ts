import { Modal } from 'bootstrap';
import { h } from '../util/dom.ts';

export interface DialogButton<T> {
  label: string;
  value: T;
  variant?: string;
  /** Activated by Enter. */
  primary?: boolean;
}

/** Show a Bootstrap modal with buttons; resolves with the clicked value (or `dismissValue`). */
export function choose<T>(opts: {
  title: string;
  body: string | Node;
  buttons: DialogButton<T>[];
  dismissValue: T;
}): Promise<T> {
  return new Promise((resolve) => {
    let result = opts.dismissValue;
    const footer = h('div.modal-footer');
    const modalEl = h('div.modal.fade.fse-dialog', { tabindex: -1, 'aria-modal': 'true', role: 'dialog' },
      h('div.modal-dialog.modal-dialog-centered',
        null,
        h('div.modal-content.border-secondary',
          null,
          h('div.modal-header.border-secondary', null, h('h5.modal-title', null, opts.title),
            h('button.btn-close', { type: 'button', 'data-bs-dismiss': 'modal', 'aria-label': 'Close' })),
          h('div.modal-body', null, opts.body),
          footer)));
    let primaryBtn: HTMLButtonElement | null = null;
    for (const b of opts.buttons) {
      const btn = h('button.btn', {
        type: 'button',
        class: `btn-${b.variant ?? 'secondary'}`,
        onclick: () => {
          result = b.value;
          modal.hide();
        },
      }, b.label);
      if (b.primary) primaryBtn = btn;
      footer.append(btn);
    }
    document.body.append(modalEl);
    const modal = new Modal(modalEl, { backdrop: true, keyboard: true });
    modalEl.addEventListener('shown.bs.modal', () => (primaryBtn ?? modalEl.querySelector<HTMLElement>('.btn'))?.focus());
    modalEl.addEventListener('hidden.bs.modal', () => {
      modal.dispose();
      modalEl.remove();
      resolve(result);
    });
    modal.show();
  });
}

export function confirmDialog(title: string, body: string | Node, confirmLabel = 'OK', variant = 'danger'): Promise<boolean> {
  return choose({
    title,
    body,
    dismissValue: false,
    buttons: [
      { label: 'Cancel', value: false, variant: 'outline-secondary' },
      { label: confirmLabel, value: true, variant, primary: true },
    ],
  });
}

export type UnsavedChoice = 'save' | 'discard' | 'cancel';

export function unsavedChangesDialog(what: string): Promise<UnsavedChoice> {
  return choose<UnsavedChoice>({
    title: 'Unsaved changes',
    body: h('p.mb-0', null, `You have unsaved changes. Save them before ${what}?`),
    dismissValue: 'cancel',
    buttons: [
      { label: 'Cancel', value: 'cancel', variant: 'outline-secondary' },
      { label: 'Discard', value: 'discard', variant: 'outline-danger' },
      { label: 'Save', value: 'save', variant: 'primary', primary: true },
    ],
  });
}

/** Small transient notification in the bottom-right corner. */
export type RecoveryChoice = 'restore' | 'discard' | 'later';

/** Unsaved work of an earlier session was found for the file being opened. */
export function recoveryDialog(path: string, time: number): Promise<RecoveryChoice> {
  return choose<RecoveryChoice>({
    title: 'Restore unsaved changes?',
    body: h('div', null,
      h('p', null, 'Unsaved changes to ', h('strong', null, path), ` from ${new Date(time).toLocaleString()} were found: the page was closed or crashed before they were saved.`),
      h('p.mb-0.text-secondary.small', null, 'Restore opens them (save to keep them). Discard deletes them. Closing this dialog opens the saved version and asks again next time.')),
    dismissValue: 'later',
    buttons: [
      { label: 'Discard', value: 'discard', variant: 'outline-danger' },
      { label: 'Restore', value: 'restore', variant: 'primary', primary: true },
    ],
  });
}

export function toast(message: string, variant: 'info' | 'success' | 'warning' | 'danger' = 'info', timeoutMs = 3500): void {
  let host = document.querySelector<HTMLElement>('.fse-toasts');
  if (!host) {
    host = h('div.fse-toasts');
    document.body.append(host);
  }
  const el = h('div.fse-toast', { class: `border-${variant}`, role: 'status' }, message);
  host.append(el);
  setTimeout(() => {
    el.classList.add('fse-toast-out');
    setTimeout(() => el.remove(), 300);
  }, timeoutMs);
}
