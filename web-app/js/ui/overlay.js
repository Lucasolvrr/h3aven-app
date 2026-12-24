// Floating UI primitives: modal stack, menus, toasts, confirm / prompt.
// Every overlay in the app is built on these so focus handling, Escape and
// click-outside behave the same everywhere.

import { h } from '../lib/dom.js';
import { iconEl } from '../lib/icons.js';

const overlayRoot = () => document.getElementById('overlays');
const stack = [];
let dialogUid = 0;

/**
 * Gives every app dialog the same frame: the title (and a first line of
 * description) with a round close button in a header, a hairline, then the
 * body. Works on the existing markup — a `.dialog` whose first child is its
 * `.dialog-title`, or a `.dialog-head` holding it — so each dialog keeps its
 * own content. Returns the ids for aria-labelledby / aria-describedby.
 */
function frameDialog(content, close) {
  if (!(content instanceof Element) || !content.classList.contains('dialog') || content.classList.contains('is-framed')) return null;
  const first = content.firstElementChild;
  const head = first?.classList.contains('dialog-head') ? first : null;
  const title = head ? head.querySelector('.dialog-title') : first?.classList.contains('dialog-title') ? first : null;
  if (!title) return null;
  const after = (head || title).nextElementSibling;
  const description = after?.matches('p.dialog-text') ? after : null;
  const id = `dlg-${++dialogUid}`;
  title.id ||= `${id}-title`;
  if (description) description.id ||= `${id}-desc`;
  head?.remove(); // its own close button is replaced by the frame's
  title.remove();
  description?.remove();
  const header = h(
    'div',
    { class: 'dialog-header' },
    h('div', { class: 'dialog-heading' }, title, description),
    h('button', { type: 'button', class: 'dialog-close', 'aria-label': 'Close dialog', onClick: close }, iconEl('x', 16))
  );
  const body = h('div', { class: 'dialog-body' });
  body.append(...content.childNodes);
  content.replaceChildren(header, body);
  content.classList.add('is-framed');
  return { titleId: title.id, descriptionId: description?.id || null };
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function hasOpenModal() {
  return stack.length > 0;
}

/**
 * openModal({ content, className, align: 'center' | 'top' | 'dock', label, onClose })
 * align 'dock': a glass sheet that grows out of the search dock (creation flows).
 * Returns { close, panel }.
 */
export function openModal({ content, className = '', align = 'center', label = 'Dialog', onClose, dismissible = true }) {
  const previousFocus = document.activeElement;
  const panel = h('div', { class: `modal ${className}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': label, tabindex: '-1' }, content);
  // Anchor to the dock when it is on screen; otherwise fall back to the centre.
  const dock = align === 'dock' ? document.querySelector('.dock') : null;
  const dockRect = dock && dock.getBoundingClientRect();
  const docked = Boolean(dockRect && dockRect.width && getComputedStyle(dock).visibility !== 'hidden');
  if (docked) {
    panel.classList.add('is-docked', 'glass');
    panel.style.left = `${dockRect.left + dockRect.width / 2}px`;
    panel.style.bottom = `${window.innerHeight - dockRect.top + 8}px`;
    panel.style.width = `${dockRect.width}px`;
    panel.style.maxHeight = `${Math.max(200, dockRect.top - 24)}px`;
  }
  const overlay = h('div', { class: `overlay ${align === 'top' ? 'overlay-top' : ''}${docked ? ' overlay-dock' : ''}` }, panel);
  const entry = { closed: false };
  const framed = frameDialog(content, () => entry.close());
  if (framed) {
    panel.removeAttribute('aria-label');
    panel.setAttribute('aria-labelledby', framed.titleId);
    if (framed.descriptionId) panel.setAttribute('aria-describedby', framed.descriptionId);
  }

  entry.close = () => {
    if (entry.closed) return;
    entry.closed = true;
    stack.splice(stack.indexOf(entry), 1);
    overlay.classList.add('is-closing');
    // Closing is shorter and quieter than opening (see .overlay.is-closing).
    setTimeout(() => overlay.remove(), 180);
    onClose?.();
    if (previousFocus && document.contains(previousFocus)) previousFocus.focus({ preventScroll: true });
  };

  // mousedown (not click) so a text selection dragged out of the panel
  // doesn't dismiss the dialog.
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay && dismissible) entry.close();
  });

  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const focusable = [...panel.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  overlayRoot().append(overlay);
  stack.push(entry);
  (panel.querySelector('[autofocus]') || panel).focus({ preventScroll: true });
  return { close: entry.close, panel };
}

// --- Menus -------------------------------------------------------------------

let activeMenu = null;

export function closeMenu() {
  if (!activeMenu) return false;
  const { menu, anchor, onOutside } = activeMenu;
  activeMenu = null;
  menu.remove();
  anchor?.removeAttribute('aria-expanded');
  document.removeEventListener('mousedown', onOutside, true);
  return true;
}

/**
 * items: { label, icon, onSelect, danger, checked, hint, indent, disabled }
 *        | { separator: true } | { heading: 'Text' } | null (skipped)
 */
/**
 * items: { label, icon, hint, onSelect, danger, indent, disabled, checked }
 *   checkbox: true  — a toggle; the menu stays open and onSelect(checked) gets the new state
 *   input: { placeholder, onSubmit(value) } — a text field; onSubmit may return an item to add above it
 *   heading / separator
 */
/**
 * A small radiogroup of icon buttons, e.g. Theme: sun / moon.
 * options: [{ value, icon, label }]; onChange(value) after each pick.
 */
export function iconToggle({ label, value, options, onChange }) {
  const group = h('div', { class: 'menu-seg', role: 'radiogroup', 'aria-label': label });
  const pick = (radio, option) => {
    for (const other of group.children) {
      other.setAttribute('aria-checked', String(other === radio));
      other.tabIndex = other === radio ? 0 : -1;
    }
    onChange(option.value);
  };
  for (const option of options) {
    const on = option.value === value;
    const radio = h('button', { type: 'button', role: 'radio', class: 'menu-seg-option', 'aria-checked': String(on), 'aria-label': option.label, tabindex: on ? '0' : '-1', dataset: { tip: option.label } }, iconEl(option.icon, 16));
    radio.addEventListener('click', () => pick(radio, option));
    group.append(radio);
  }
  group.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const radios = [...group.children];
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const next = radios[(radios.indexOf(document.activeElement) + step + radios.length) % radios.length];
    next.focus();
    next.click();
  });
  return group;
}

export function openMenu(anchor, items, { align = 'start', className = '' } = {}) {
  closeMenu();
  const menu = h('div', { class: `menu${className ? ` ${className}` : ''}`, role: 'menu' });

  const renderItem = (item) => {
    if (item.separator) return h('div', { class: 'menu-sep', role: 'separator' });
    if (item.heading) return h('div', { class: 'menu-label' }, item.heading);
    // segmented: { label, value, options, onChange } — a labelled row of icon
    // toggles (Theme: sun / moon); the menu stays open.
    if (item.segmented) return h('div', { class: 'menu-row' }, h('span', { class: 'menu-row-label' }, item.segmented.label), iconToggle(item.segmented));
    if (item.input) {
      const field = h('input', { class: 'menu-input', type: 'text', placeholder: item.input.placeholder, 'aria-label': item.input.placeholder, autocomplete: 'off', maxlength: '40' });
      const row = h('label', { class: 'menu-input-row' }, iconEl('plus', 14), field);
      field.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const value = field.value.trim();
        if (!value) return;
        field.value = '';
        const added = item.input.onSubmit(value);
        if (added) row.before(renderItem(added));
      });
      return row;
    }
    const button = h(
      'button',
      {
        type: 'button',
        role: item.checkbox ? 'menuitemcheckbox' : 'menuitem',
        'aria-checked': item.checkbox ? String(Boolean(item.checked)) : null,
        class: `menu-item${item.danger ? ' is-danger' : ''}${item.indent ? ' is-indent' : ''}${item.checkbox ? ' is-checkbox' : ''}${item.sub ? ' has-sub' : ''}`,
        disabled: item.disabled,
        onClick: () => {
          if (item.checkbox) {
            const next = button.getAttribute('aria-checked') !== 'true';
            button.setAttribute('aria-checked', String(next));
            item.onSelect?.(next);
            return;
          }
          closeMenu();
          item.onSelect?.();
        },
      },
      // media: an element in place of the icon (an avatar, say); sub: a second, quieter line.
      item.media || (item.checkbox ? h('span', { class: 'menu-box', 'aria-hidden': 'true' }, iconEl('check', 11)) : item.icon && iconEl(item.icon, 15)),
      item.sub
        ? h('span', { class: 'menu-text' }, h('span', { class: 'menu-title' }, item.label), h('span', { class: 'menu-sub' }, item.sub))
        : h('span', { class: 'menu-text' }, item.label),
      item.hint && h('span', { class: 'menu-hint' }, item.hint),
      !item.checkbox && item.checked && iconEl('check', 14, 'menu-tick')
    );
    return button;
  };
  for (const item of items) if (item) menu.append(renderItem(item));

  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = menu;
  let left = align === 'end' ? rect.right - width : rect.left;
  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
  left = Math.min(Math.max(8, left), window.innerWidth - width - 8);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  const onOutside = (event) => {
    if (!menu.contains(event.target)) closeMenu();
  };
  document.addEventListener('mousedown', onOutside, true);
  anchor.setAttribute('aria-expanded', 'true');

  menu.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const buttons = [...menu.querySelectorAll('.menu-item:not(:disabled), .menu-seg-option[aria-checked="true"]')];
    const index = buttons.indexOf(document.activeElement);
    const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : (index - 1 + buttons.length) % buttons.length;
    buttons[next]?.focus();
  });

  activeMenu = { menu, anchor, onOutside };
  menu.querySelector('.menu-item:not(:disabled)')?.focus({ preventScroll: true });
}

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (closeMenu()) {
    event.preventDefault();
    return;
  }
  const top = stack[stack.length - 1];
  if (top) {
    event.preventDefault();
    top.close();
  }
});
window.addEventListener('resize', closeMenu);
window.addEventListener('hashchange', closeMenu);

// --- Toasts ------------------------------------------------------------------

const TOAST_ICON = { success: 'check', error: 'alert', info: 'info' };

export function toast(message, { type = 'success', action } = {}) {
  const host = document.getElementById('toasts');
  const el = h(
    'div',
    { class: `toast is-${type}`, role: type === 'error' ? 'alert' : 'status' },
    iconEl(TOAST_ICON[type] || 'info', 15),
    h('span', null, message),
    action &&
      h(
        'button',
        {
          type: 'button',
          class: 'toast-action',
          onClick: () => {
            dismiss();
            action.onClick();
          },
        },
        action.label
      )
  );
  function dismiss() {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 200);
  }
  host.append(el);
  setTimeout(dismiss, type === 'error' ? 5200 : action ? 4600 : 3000);
}

/** Runs an async action and reports failure as a toast. Returns true on success. */
export async function attempt(action, successMessage) {
  try {
    await action();
    if (successMessage) toast(successMessage);
    return true;
  } catch (error) {
    console.error(error);
    toast(error.message || 'Something went wrong', { type: 'error' });
    return false;
  }
}

// --- Confirm / prompt ---------------------------------------------------------

export function confirmDialog({ title, message, confirmLabel = 'Delete', danger = true }) {
  return new Promise((resolve) => {
    let answer = false;
    const modal = openModal({
      label: title,
      onClose: () => resolve(answer),
      content: h(
        'div',
        { class: 'dialog' },
        h('h2', { class: 'dialog-title' }, title),
        message && h('p', { class: 'dialog-text' }, message),
        h(
          'div',
          { class: 'dialog-foot' },
          h('button', { type: 'button', class: 'btn btn-ghost', onClick: () => modal.close() }, 'Cancel'),
          h(
            'button',
            {
              type: 'button',
              class: `btn ${danger ? 'btn-subtle btn-danger' : 'btn-primary'}`,
              autofocus: true,
              onClick: () => {
                answer = true;
                modal.close();
              },
            },
            confirmLabel
          )
        )
      ),
    });
  });
}

/**
 * A one-field dialog. `onSubmit(value)` may throw: the message is shown
 * inline and the dialog stays open, so validation lives with the action.
 */
export function promptDialog({ title, label, value = '', placeholder = '', confirmLabel = 'Save', align = 'center', onSubmit }) {
  const input = h('input', { class: 'input', type: 'text', value, placeholder, autofocus: true, autocomplete: 'off', maxlength: '80' });
  const error = h('p', { class: 'field-error', hidden: true });
  const submit = h('button', { type: 'submit', class: 'btn btn-primary' }, confirmLabel);
  const form = h(
    'form',
    { class: 'dialog' },
    h('h2', { class: 'dialog-title' }, title),
    h('label', { class: 'field' }, label && h('span', { class: 'field-label' }, label), input, error),
    h('div', { class: 'dialog-foot' }, h('button', { type: 'button', class: 'btn btn-ghost', onClick: () => modal.close() }, 'Cancel'), submit)
  );
  const modal = openModal({ label: title, content: form, align });
  input.select();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      await onSubmit(input.value);
      modal.close();
    } catch (err) {
      error.textContent = err.message || 'Something went wrong';
      error.hidden = false;
      submit.disabled = false;
      input.focus();
    }
  });
  return modal;
}
