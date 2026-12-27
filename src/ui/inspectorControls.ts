import type { Store } from '../core/store';
import { clamp, h } from './dom';

export type Refreshers = (() => void)[];

interface NumberAttrs {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly label?: string;
}

export type Controls = ReturnType<typeof createControls>;

/**
 * Form controls bound to a value of the project. Each one reads its value again on every
 * refresh (unless it is being typed in) and writes changes as part of a drag, so that a
 * burst of them, a colour being picked or a text being typed, undoes in one step.
 * `set` must therefore change the project with `store.mutate`.
 */
export function createControls(store: Store, refreshers: Refreshers) {
  const field = (label: string, control: HTMLElement) => h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), control);

  function number(get: () => number | undefined, set: (value: number) => void, attrs: NumberAttrs): HTMLInputElement {
    const input = h('input', {
      class: 'num', type: 'number', min: attrs.min, max: attrs.max, step: attrs.step, 'aria-label': attrs.label,
      onchange: () => {
        const value = Number(input.value);
        if (!Number.isFinite(value)) return;
        store.begin();
        set(clamp(value, attrs.min, attrs.max));
      },
    });
    refreshers.push(() => {
      const value = get();
      if (value !== undefined && document.activeElement !== input) input.value = String(Math.round(value * 100) / 100);
    });
    return input;
  }

  /** A box whose every keystroke shows at once: a single line, or several with `rows`. */
  function text(get: () => string | undefined, set: (value: string) => void, attrs: { label?: string; rows?: number; list?: string } = {}): HTMLInputElement | HTMLTextAreaElement {
    let typing = false;
    const common = {
      'aria-label': attrs.label,
      oninput: () => {
        if (!typing) store.begin();
        typing = true;
        set(input.value);
      },
      onblur: () => { typing = false; },
    };
    const input = attrs.rows
      ? h('textarea', { class: 'text text-area', rows: attrs.rows, ...common })
      : h('input', { class: 'text', type: 'text', list: attrs.list, ...common });
    refreshers.push(() => {
      const value = get();
      if (value !== undefined && document.activeElement !== input) input.value = value;
    });
    return input;
  }

  function color(get: () => string | undefined, set: (value: string) => void, label: string): HTMLInputElement {
    let picking = false;
    const input = h('input', {
      class: 'color', type: 'color', 'aria-label': label,
      oninput: () => {
        if (!picking) store.begin();
        picking = true;
        set(input.value);
      },
      onchange: () => { picking = false; },
    });
    refreshers.push(() => {
      const value = get();
      if (value !== undefined && !picking) input.value = value;
    });
    return input;
  }

  function select<T extends string>(get: () => T | undefined, set: (value: T) => void, options: readonly (readonly [T, string])[], label?: string): HTMLSelectElement {
    const input = h('select', {
      class: 'select', 'aria-label': label,
      onchange: () => {
        store.begin();
        set(input.value as T);
      },
    }, ...options.map(([value, text]) => h('option', { value }, text)));
    refreshers.push(() => {
      const value = get();
      if (value !== undefined) input.value = value;
    });
    return input;
  }

  function check(get: () => boolean | undefined, set: (value: boolean) => void, label: string): HTMLElement {
    const input = h('input', {
      type: 'checkbox',
      onchange: () => {
        store.begin();
        set(input.checked);
      },
    });
    refreshers.push(() => {
      const value = get();
      if (value !== undefined) input.checked = value;
    });
    return h('label', { class: 'check' }, input, label);
  }

  return { field, number, text, color, select, check };
}
