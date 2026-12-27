type Child = Node | string | number | null | false | undefined;
type Attrs = Record<string, unknown> | null;

/** Tiny hyperscript: `h('button', { class: 'x', onclick }, 'Label')`. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2), value as EventListener);
    else if (key === 'dataset') Object.assign(element.dataset, value);
    else if (key in element && key !== 'style' && key !== 'list') (element as unknown as Record<string, unknown>)[key] = value;
    else element.setAttribute(key, value === true ? '' : String(value));
  }
  element.append(...children.filter((c): c is Node | string | number => c !== null && c !== false && c !== undefined).map((c) => (typeof c === 'number' ? String(c) : c)));
  return element;
}

const path = (d: string, extra = '') =>
  `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${d}</svg>`;

/** Static inline icons. Safe to inject: none of this comes from user input. */
const ICONS = {
  play: path('<path d="M4.5 2.8v10.4L13 8z" fill="currentColor"/>'),
  pause: path('<path d="M5 3v10M11 3v10" stroke-width="2.4"/>'),
  prev: path('<path d="M10.5 3.5 6 8l4.5 4.5"/>'),
  next: path('<path d="M5.5 3.5 10 8l-4.5 4.5"/>'),
  start: path('<path d="M4 3v10M12.5 3.5 7 8l5.5 4.5z" fill="currentColor"/>'),
  end: path('<path d="M12 3v10M3.5 3.5 9 8l-5.5 4.5z" fill="currentColor"/>'),
  cut: path('<circle cx="4" cy="4.5" r="1.8"/><circle cx="4" cy="11.5" r="1.8"/><path d="M5.6 5.5 14 12M5.6 10.5 14 4"/>'),
  trash: path('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>'),
  ripple: path('<path d="M2 4.5h6M4 4.5l.4 8.5h3.2L8 4.5M10 8h4.5M12.5 6l2 2-2 2"/>'),
  undo: path('<path d="M5.5 3 2.5 6l3 3"/><path d="M2.5 6h6.2a4 4 0 0 1 0 8H6"/>'),
  redo: path('<path d="M10.5 3l3 3-3 3"/><path d="M13.5 6H7.3a4 4 0 0 0 0 8H10"/>'),
  plus: path('<path d="M8 3v10M3 8h10"/>'),
  minus: path('<path d="M3 8h10"/>'),
  clock: path('<circle cx="8" cy="9" r="5"/><path d="M8 6.5V9l1.8 1.2M6.5 1.8h3"/>'),
  diamond: path('<path d="M8 2.5 13.5 8 8 13.5 2.5 8z"/>'),
  sound: path('<path d="M2.5 6v4h2.5l3.5 3V3L5 6zM11 5.5a3.5 3.5 0 0 1 0 5"/>'),
  muted: path('<path d="M2.5 6v4h2.5l3.5 3V3L5 6zM11 6l3 4M14 6l-3 4"/>'),
  eye: path('<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.8"/>'),
  eyeOff: path('<path d="M2 2l12 12M6.2 4A6.5 6.5 0 0 1 8 3.5c4 0 6.5 4.5 6.5 4.5a11 11 0 0 1-2 2.5M9.8 12.2A6 6 0 0 1 8 12.5C4 12.5 1.5 8 1.5 8a11 11 0 0 1 2.3-2.8"/>'),
  sphere: path('<circle cx="8" cy="8" r="5.8"/><path d="M2.2 8h11.6M8 2.2c2 1.6 2 10 0 11.6M8 2.2c-2 1.6-2 10 0 11.6"/>'),
  film: path('<rect x="2.5" y="3" width="11" height="10" rx="1.2"/><path d="M5.5 3v10M10.5 3v10M2.5 8h3M10.5 8h3"/>'),
  music: path('<path d="M6 12V3.5l7-1.5v8.5"/><circle cx="4.3" cy="12" r="1.7"/><circle cx="11.3" cy="10.5" r="1.7"/>'),
  import: path('<path d="M8 2.5v8M5 7.5l3 3 3-3M2.5 13.5h11"/>'),
  export: path('<path d="M8 10.5v-8M5 5.5l3-3 3 3M2.5 13.5h11"/>'),
  link: path('<path d="M6.8 9.2a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4l-.8.8M9.2 6.8a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l.8-.8"/>'),
  close: path('<path d="M4 4l8 8M12 4l-8 8"/>'),
  text: path('<path d="M3.5 4V3h9v1M8 3v10M6 13h4"/>'),
  image: path('<rect x="2.5" y="3" width="11" height="10" rx="1.2"/><circle cx="6" cy="6.5" r="1.1"/><path d="M2.8 11.5 6.5 8.5l2.5 2 2-1.6 2.2 2"/>'),
  adjust: path('<circle cx="8" cy="8" r="5.5"/><path d="M8 2.5v11a5.5 5.5 0 0 0 0-11z" fill="currentColor"/>'),
  sequence: path('<rect x="2.5" y="5.5" width="8.5" height="7.5" rx="1"/><path d="M5 5.5V3h8.5v7.5H11"/>'),
  subtitle: path('<rect x="2" y="3.5" width="12" height="9" rx="1.5"/><path d="M4.5 10h3M9 10h2.5M4.5 7.5h1.5M7.5 7.5h4"/>'),
  mask: path('<rect x="2.5" y="2.5" width="11" height="11" rx="1.2"/><circle cx="8" cy="8" r="3" fill="currentColor"/>'),
  chevron: path('<path d="M4.5 6.5 8 10l3.5-3.5"/>'),
  wand: path('<path d="M3 13 10.5 5.5M9.5 4.5l2 2M12 2v2M11 3h2M13.5 7.5v1.6M12.7 8.3h1.6M5.5 2.5v1.6M4.7 3.3h1.6"/>'),
  mic: path('<rect x="6" y="2" width="4" height="7.5" rx="2"/><path d="M3.5 8a4.5 4.5 0 0 0 9 0M8 12.5V14"/>'),
  pencil: path('<path d="M3 13l.6-2.8L10.8 3l2.2 2.2-7.2 7.2zM9.5 4.3l2.2 2.2"/>'),
} as const;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName): HTMLElement {
  const span = h('span', { class: 'icon' });
  span.innerHTML = ICONS[name];
  return span;
}

export function iconButton(name: IconName, label: string, onclick: (event: MouseEvent) => void, extraClass = ''): HTMLButtonElement {
  return h('button', { class: `icon-btn ${extraClass}`, type: 'button', title: label, 'aria-label': label, onclick }, icon(name));
}

let toastHost: HTMLElement | null = null;

/** Brief message at the bottom of the screen. Errors stay longer. */
export function toast(message: string, kind: 'info' | 'error' = 'info'): void {
  toastHost ??= document.body.appendChild(h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }));
  const item = h('div', { class: `toast toast-${kind}` }, message);
  toastHost.append(item);
  setTimeout(() => item.remove(), kind === 'error' ? 8000 : 3500);
}

export interface MenuItem {
  readonly label: string;
  readonly onSelect: () => void;
  readonly disabled?: boolean;
  /** Greyed text at the right: a shortcut or a short remark. */
  readonly hint?: string;
}

/** A button that opens a short list of commands under it. `items` is asked every time it opens; null draws a divider. */
export function menuButton(label: string, iconName: IconName | null, items: () => readonly (MenuItem | null)[], extraClass = ''): HTMLElement {
  const list = h('div', { class: 'menu', role: 'menu', hidden: true });
  const button = h('button', { class: `btn btn-quiet btn-small menu-button ${extraClass}`, type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
    iconName && icon(iconName), label, icon('chevron'));
  const wrap = h('div', { class: 'menu-wrap' }, button, list);
  const outside = (event: Event) => { if (!wrap.contains(event.target as Node)) close(); };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    close();
    button.focus();
  };
  function close(): void {
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    window.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('keydown', onKey, true);
  }
  button.addEventListener('click', () => {
    if (!list.hidden) {
      close();
      return;
    }
    list.replaceChildren(...items().map((item) => (item
      ? h('button', { class: 'menu-item', type: 'button', role: 'menuitem', disabled: item.disabled, onclick: () => { close(); item.onSelect(); } },
        h('span', null, item.label), item.hint && h('span', { class: 'menu-hint' }, item.hint))
      : h('hr', { class: 'menu-sep' }))));
    // Fixed to the window so no scrolling panel can clip it.
    const box = button.getBoundingClientRect();
    list.style.left = `${box.left}px`;
    list.style.top = `${box.bottom + 4}px`;
    list.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', onKey, true);
  });
  return wrap;
}

export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
