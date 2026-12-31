import type { MagicResult } from '../magic/run';
import { say } from '../platform/voice';
import type { AppContext } from './context';
import { h, icon, iconButton } from './dom';
import { openExportDialog } from './exportDialog';
import { openMagicDialog } from './magicDialog';
import { createOrb, type Place } from './magicOrb';

const OFFER = 'Aquí lo tienes. Si te gusta el resultado, puedo exportarlo.';

/** Radius of the ball as a share of the width of its picture: the rest is for its light. */
const GEM_RADIUS = 0.29;

export interface MagicButton {
  readonly element: HTMLElement;
  open(settings?: boolean): void;
}

/** The big button in the corner, and what it says once the video is on the timeline. */
export function createMagicButton(app: AppContext): MagicButton {
  const { store } = app;
  const gem = h('canvas', { class: 'magic-gem', 'aria-hidden': 'true' });
  const button = h('button', { class: 'magic-button', type: 'button', onclick: () => void open() }, gem, h('span', null, 'Magic Edit'));
  const element = h('div', { class: 'magic-corner' }, button);
  let dismiss = () => {};
  let isOpen = false;

  // Still until the pointer comes near, so it costs nothing while editing.
  const orb = createOrb(gem);
  requestAnimationFrame(() => orb.moveTo({ x: gem.clientWidth / 2, y: gem.clientHeight / 2, radius: gem.clientWidth * GEM_RADIUS }));
  button.addEventListener('pointerenter', () => {
    orb.setMood('thinking');
    orb.start();
  });
  button.addEventListener('pointerleave', () => orb.stop());

  /** The ball leaves from the button and comes back to it. */
  const home = (): Place => {
    const box = gem.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, radius: box.width * GEM_RADIUS };
  };

  function offer({ sequences, missing }: MagicResult): void {
    const quiet = new AbortController();
    const exists = (id: string) => store.project.sequences.some((s) => s.id === id);
    const exportIt = (id: string) => {
      quiet.abort();
      store.openSequence(id);
      openExportDialog(app);
    };
    const card = h('section', { class: 'magic-offer', 'aria-label': 'Magic Edit' },
      h('p', null, OFFER),
      missing && h('p', { class: 'note' }, missing),
      h('div', { class: 'magic-row' }, ...sequences.map((s) => h('button', { class: 'magic-pill magic-pill-strong', type: 'button', onclick: () => exportIt(s.id) },
        icon('export'), sequences.length > 1 ? `Exportar ${s.name.split(' · ').at(-1)}` : 'Exportar'))),
      iconButton('close', 'Cerrar', () => dismiss()));
    // Undoing the edit takes the offer with it.
    const unsubscribe = store.subscribe(() => { if (!sequences.every((s) => exists(s.id))) dismiss(); });
    dismiss = () => {
      quiet.abort();
      unsubscribe();
      card.remove();
      dismiss = () => {};
    };
    element.prepend(card);
    void say(OFFER, quiet.signal);
  }

  async function open(settings = false): Promise<void> {
    if (isOpen) return;
    isOpen = true;
    dismiss();
    orb.stop();
    button.classList.add('is-away');
    try {
      const result = await openMagicDialog(app, home(), settings);
      if (result) offer(result);
    } finally {
      button.classList.remove('is-away');
      isOpen = false;
    }
  }
  return { element, open: (settings) => void open(settings) };
}
