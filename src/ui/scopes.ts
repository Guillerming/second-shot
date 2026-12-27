import { BINS, histogramOf, histogramPeak, type Histogram } from '../core/histogram';
import { evaluate, setValue } from '../core/keyframes';
import { MIN_LEVELS_GAP, autoLevels, blackPoint, gammaAt, midPoint, whitePoint, type Levels } from '../core/levels';
import { PROPS } from '../core/props';
import type { PropName } from '../core/types';
import type { AppContext } from './context';
import { clamp, h } from './dom';

const BAR = 2;
const WIDTH = BINS * BAR;
const HEIGHT = 132;
/** Drawing colours of the scope. Canvas cannot read the style sheet, so they live here. */
const INK = {
  luma: 'rgba(222, 214, 202, 0.28)',
  red: 'rgba(238, 92, 78, 0.6)',
  green: 'rgba(98, 204, 116, 0.6)',
  blue: 'rgba(92, 146, 248, 0.6)',
  shade: 'rgba(0, 0, 0, 0.6)',
  mark: 'rgba(255, 255, 255, 0.5)',
} as const;

export interface HistogramView {
  readonly element: HTMLElement;
  /** What was measured last. Null before the first measure or when there was nothing to measure. */
  readonly histogram: Histogram | null;
  /** Measures the picture again and draws it. */
  update(): void;
  /** Draws what was measured last, with the marks where they are now. */
  redraw(): void;
}

/**
 * A histogram of a picture read with `read`. With `marks`, the part of the range the
 * levels cut off is shaded and the middle point is drawn.
 */
export function histogramView(read: () => Uint8Array | null, label: string, emptyText: string, marks?: () => Levels | null): HistogramView {
  const canvas = h('canvas', { class: 'scope-canvas', width: WIDTH, height: HEIGHT, role: 'img', 'aria-label': label });
  const empty = h('p', { class: 'scope-empty', hidden: true }, emptyText);
  const element = h('div', { class: 'scope' }, canvas, empty);
  const context = canvas.getContext('2d');
  let histogram: Histogram | null = null;

  const area = (ctx: CanvasRenderingContext2D, channel: Uint32Array, peak: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, HEIGHT);
    for (let level = 0; level < BINS; level++) {
      // The square root keeps the small bars readable next to the tall ones.
      const y = HEIGHT - Math.sqrt(Math.min(1, channel[level] / peak)) * (HEIGHT - 6);
      ctx.lineTo(level * BAR, y);
      ctx.lineTo((level + 1) * BAR, y);
    }
    ctx.lineTo(WIDTH, HEIGHT);
    ctx.fill();
  };

  function redraw(): void {
    if (!context) return;
    context.clearRect(0, 0, WIDTH, HEIGHT);
    empty.hidden = histogram !== null;
    if (!histogram) return;
    const peak = histogramPeak(histogram);
    area(context, histogram.luma, peak, INK.luma);
    context.globalCompositeOperation = 'lighter';
    area(context, histogram.red, peak, INK.red);
    area(context, histogram.green, peak, INK.green);
    area(context, histogram.blue, peak, INK.blue);
    context.globalCompositeOperation = 'source-over';
    const levels = marks?.();
    if (!levels) return;
    context.fillStyle = INK.shade;
    context.fillRect(0, 0, blackPoint(levels) * WIDTH, HEIGHT);
    context.fillRect(whitePoint(levels) * WIDTH, 0, WIDTH, HEIGHT);
    context.fillStyle = INK.mark;
    context.fillRect(Math.round(midPoint(levels) * WIDTH), 0, 1, HEIGHT);
  }

  return {
    element,
    get histogram() { return histogram; },
    update() {
      const pixels = read();
      const measured = pixels ? histogramOf(pixels) : null;
      histogram = measured && measured.count > 0 ? measured : null;
      redraw();
    },
    redraw,
  };
}

const HANDLE = '<svg viewBox="0 0 12 11" aria-hidden="true"><path d="M6 1 11 10H1z"/></svg>';
type Point = 'blacks' | 'gamma' | 'whites';
const POINT_LABEL: Record<Point, string> = { blacks: 'Punto negro', gamma: 'Medios tonos', whites: 'Punto blanco' };
const KEY_STEP: Record<Point, number> = { blacks: 0.5, gamma: 0.02, whites: 0.5 };

/**
 * The levels of a clip the way a darkroom print is judged: the histogram of what goes in,
 * and under it the black point, the middle tone and the white point to drag onto it.
 */
export function levelsControl(app: AppContext, clipId: string, refreshers: (() => void)[]): { element: HTMLElement; view: HistogramView } {
  const { store, engine, actions } = app;
  const current = (): Levels | null => {
    const clip = actions.selectedClip();
    if (!clip || clip.id !== clipId) return null;
    const time = actions.clipTime(clip);
    return { blacks: evaluate(clip, 'blacks', time), whites: evaluate(clip, 'whites', time), gamma: evaluate(clip, 'gamma', time) };
  };
  const view = histogramView(() => engine.probe(clipId), 'Histograma de la imagen antes de los niveles',
    'Lleva el cursor sobre el clip para ver su histograma.', current);
  const track = h('div', { class: 'levels-track' });

  /** The value a point takes when its handle is dropped at a fraction of the range. */
  const valueAt = (point: Point, position: number, levels: Levels): number => {
    if (point === 'blacks') return clamp(position * 100, 0, Math.min(PROPS.blacks.max, 100 - levels.whites - MIN_LEVELS_GAP));
    if (point === 'whites') return clamp((1 - position) * 100, 0, Math.min(PROPS.whites.max, 100 - levels.blacks - MIN_LEVELS_GAP));
    return clamp(gammaAt(levels, position), PROPS.gamma.min, PROPS.gamma.max);
  };
  const positionOf = (point: Point, levels: Levels): number =>
    (point === 'blacks' ? blackPoint(levels) : point === 'whites' ? whitePoint(levels) : midPoint(levels));

  const handle = (point: Point): HTMLButtonElement => {
    const button = h('button', { class: `levels-handle levels-handle-${point}`, type: 'button', role: 'slider', 'aria-label': POINT_LABEL[point], title: `${POINT_LABEL[point]}. Doble clic lo devuelve a su sitio.` });
    button.innerHTML = HANDLE;
    const put = (position: number) => {
      const levels = current();
      if (levels) actions.setProp(clipId, point as PropName, valueAt(point, clamp(position, 0, 1), levels));
    };
    button.addEventListener('pointerdown', (event) => {
      button.setPointerCapture(event.pointerId);
      store.begin();
      const move = (e: PointerEvent) => {
        const box = track.getBoundingClientRect();
        put((e.clientX - box.left) / box.width);
      };
      button.addEventListener('pointermove', move);
      button.addEventListener('pointerup', () => button.removeEventListener('pointermove', move), { once: true });
    });
    button.addEventListener('dblclick', () => {
      store.begin();
      actions.setProp(clipId, point as PropName, PROPS[point].def);
    });
    button.addEventListener('keydown', (event) => {
      const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      const levels = current();
      if (!direction || !levels) return;
      event.preventDefault();
      store.begin();
      // The white handle and the mid tones move left as their number grows.
      const sign = point === 'blacks' ? 1 : -1;
      const step = KEY_STEP[point] * (event.shiftKey ? 10 : 1);
      actions.setProp(clipId, point as PropName, clamp(levels[point] + direction * sign * step, PROPS[point].min, PROPS[point].max));
    });
    refreshers.push(() => {
      const levels = current();
      if (!levels) return;
      button.style.left = `${positionOf(point, levels) * 100}%`;
      button.setAttribute('aria-valuenow', String(Math.round(levels[point] * 100) / 100));
      button.setAttribute('aria-valuemin', String(PROPS[point].min));
      button.setAttribute('aria-valuemax', String(PROPS[point].max));
    });
    return button;
  };
  track.append(handle('blacks'), handle('gamma'), handle('whites'));
  refreshers.push(() => view.redraw());

  const auto = h('button', {
    class: 'btn btn-quiet btn-small', type: 'button', title: 'Pone el punto negro y el blanco donde empieza y acaba la imagen',
    onclick: () => {
      if (!view.histogram) return;
      const { blacks, whites } = autoLevels(view.histogram);
      actions.changeClip(clipId, (clip) => {
        const time = actions.clipTime(clip);
        return setValue(setValue(clip, 'blacks', time, blacks), 'whites', time, whites);
      });
    },
  }, 'Automático');

  return { element: h('div', { class: 'levels' }, view.element, track, h('div', { class: 'levels-actions' }, auto)), view };
}
