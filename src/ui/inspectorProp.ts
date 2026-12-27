import { evaluate, isAnimated, keyframeAt, neighborKeyframe, toggleAnimation, toggleKeyframe } from '../core/keyframes';
import { PROPS } from '../core/props';
import { timelineTime } from '../core/timeline';
import type { Clip, PropName } from '../core/types';
import type { AppContext } from './context';
import { clamp, h, iconButton } from './dom';
import type { Refreshers } from './inspectorControls';

/**
 * The stretch a slider covers when the property itself goes much further (a view can turn
 * ten times round, a picture can be scaled tenfold). The number box still takes the rest.
 */
const SLIDER_RANGE: Partial<Record<PropName, readonly [number, number]>> = {
  yaw: [-180, 180], x: [-100, 100], y: [-100, 100], scale: [1, 300], rotation: [-180, 180],
};

/**
 * One animatable property: a stopwatch that turns its animation on, a label that drags,
 * a number, a slider, and the way from one keyframe to the next.
 */
export function createPropRow(app: AppContext, refreshers: Refreshers) {
  const { store, engine, actions } = app;

  return function propRow(clipId: string, prop: PropName, labelText = PROPS[prop].label): HTMLElement {
    const meta = PROPS[prop];
    const [low, high] = SLIDER_RANGE[prop] ?? [meta.min, meta.max];
    const current = () => actions.selectedClip();
    const change = (update: (clip: Clip) => Clip) => actions.changeClip(clipId, update);
    const jump = (direction: -1 | 1) => {
      const clip = current();
      const time = clip && neighborKeyframe(clip, prop, actions.clipTime(clip), direction);
      if (clip && time !== null && time !== undefined) engine.seek(timelineTime(clip, time));
    };

    const input = h('input', {
      class: 'num', type: 'number', min: meta.min, max: meta.max, step: meta.step, 'aria-label': labelText,
      onchange: () => {
        const value = Number(input.value);
        if (!Number.isFinite(value)) return;
        store.begin();
        actions.setProp(clipId, prop, value);
      },
    });

    // One drag of the slider is one undo step; so is each press of an arrow key on it.
    let sliding = false;
    const slider = h('input', {
      class: 'slider', type: 'range', min: low, max: high, step: meta.step, 'aria-label': `${labelText}, deslizador`,
      title: 'Doble clic lo devuelve a su valor inicial',
      onpointerdown: () => { store.begin(); sliding = true; },
      onpointerup: () => { sliding = false; },
      onchange: () => { sliding = false; },
      oninput: () => {
        if (!sliding) store.begin();
        actions.setProp(clipId, prop, Number(slider.value));
      },
      ondblclick: () => {
        store.begin();
        actions.setProp(clipId, prop, meta.def);
      },
    });

    const stopwatch = iconButton('clock', `Animar ${labelText.toLowerCase()}`, () => change((cl) => toggleAnimation(cl, prop, actions.clipTime(cl))), 'prop-anim');
    const diamond = iconButton('diamond', 'Añadir o quitar keyframe aquí', () => change((cl) => toggleKeyframe(cl, prop, actions.clipTime(cl))), 'prop-key');
    const nav = h('span', { class: 'prop-nav' },
      iconButton('prev', 'Keyframe anterior', () => jump(-1)), diamond, iconButton('next', 'Keyframe siguiente', () => jump(1)));

    const label = h('span', { class: 'prop-label', title: 'Arrastra para cambiar el valor' }, labelText);
    label.addEventListener('pointerdown', (event) => {
      const clip = current();
      if (!clip) return;
      label.setPointerCapture(event.pointerId);
      store.begin();
      const startX = event.clientX;
      const startValue = evaluate(clip, prop, actions.clipTime(clip));
      const move = (e: PointerEvent) => {
        const raw = startValue + (e.clientX - startX) * meta.step * (e.shiftKey ? 10 : 1);
        actions.setProp(clipId, prop, Math.round(raw / meta.step) * meta.step);
      };
      label.addEventListener('pointermove', move);
      label.addEventListener('pointerup', () => label.removeEventListener('pointermove', move), { once: true });
    });

    const along = (value: number) => clamp((value - low) / (high - low), 0, 1) * 100;
    refreshers.push(() => {
      const clip = current();
      if (!clip) return;
      const time = actions.clipTime(clip);
      const animated = isAnimated(clip, prop);
      const value = evaluate(clip, prop, time);
      if (document.activeElement !== input) input.value = String(Math.round(value * 100) / 100);
      if (!sliding) slider.value = String(clamp(value, low, high));
      // The bar is filled from where the property rests to where it is now.
      const [from, to] = [along(meta.def), along(value)].sort((a, b) => a - b);
      slider.style.setProperty('--from', `${from}%`);
      slider.style.setProperty('--to', `${to}%`);
      slider.classList.toggle('is-changed', Math.abs(value - meta.def) > meta.step / 2);
      stopwatch.classList.toggle('is-on', animated);
      stopwatch.setAttribute('aria-pressed', String(animated));
      nav.hidden = !animated;
      diamond.classList.toggle('is-on', !!keyframeAt(clip, prop, time));
    });
    return h('div', { class: 'prop' }, stopwatch, label, nav, input, h('span', { class: 'prop-unit' }, meta.unit), slider);
  };
}
