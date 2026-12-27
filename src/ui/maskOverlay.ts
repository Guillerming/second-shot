import { evaluateAll } from '../core/keyframes';
import { closestSide, isBoxShape, pathCurves, updateMask, type BoxShape } from '../core/masks';
import { clipBox, masksFollowClip } from '../core/project';
import type { Clip, Mask, MaskPoint, MaskShape } from '../core/types';
import type { AppContext } from './context';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MIN_SIZE = 0.01;
const MIN_PATH_POINTS = 3;
/** Distance of the turning handle above the shape, in screen pixels. */
const ROTATE_REACH = 26;

type Attrs = Record<string, string | number>;

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs, ...children: SVGElement[]): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  element.append(...children);
  return element;
}

const degrees = (radians: number) => (radians * 180) / Math.PI;

/**
 * The mask being edited, drawn over the monitor with handles: drag the shape to move it,
 * its corners to resize it, the knob above it to turn it. A path is edited point by point.
 */
export function createMaskOverlay(app: AppContext, canvas: HTMLCanvasElement): { element: SVGSVGElement; render: () => void } {
  const { store, actions } = app;
  const space = svg('g', {});
  const element = svg('svg', { class: 'mask-overlay', 'aria-label': 'Editor de máscara' }, space);
  /** Size in screen pixels of the area the mask coordinates refer to: the frame, or the clip the mask follows. */
  let size = { width: 1, height: 1 };

  const editing = (): { clip: Clip; mask: Mask } | null => {
    const clip = actions.selectedClip();
    const mask = clip?.masks.find((m) => m.id === store.ui.maskId);
    return clip && mask ? { clip, mask } : null;
  };

  /** Pointer position in the pixels of the mask area. */
  function pointer(event: PointerEvent | MouseEvent): { x: number; y: number } {
    const matrix = space.getScreenCTM();
    if (!matrix) return { x: 0, y: 0 };
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { x: point.x, y: point.y };
  }

  function setShape(clipId: string, maskId: string, shape: MaskShape): void {
    actions.dragClip(clipId, (clip) => updateMask(clip, maskId, (mask) => ({ ...mask, shape })));
  }

  function boxNodes(shape: BoxShape): SVGElement[] {
    const w = shape.width * size.width;
    const h = shape.height * size.height;
    const outline = shape.type === 'ellipse'
      ? svg('ellipse', { rx: Math.abs(w) / 2, ry: Math.abs(h) / 2, class: 'mask-outline', 'data-handle': 'body' })
      : svg('rect', {
        x: -w / 2, y: -h / 2, width: w, height: h, class: 'mask-outline', 'data-handle': 'body',
        rx: shape.type === 'rect' ? (shape.radius * Math.min(w, h)) / 2 : 0,
      });
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) =>
      svg('circle', { cx: (sx * w) / 2, cy: (sy * h) / 2, r: 5, class: 'mask-handle', 'data-handle': 'corner' }));
    const knobY = -h / 2 - ROTATE_REACH;
    return [svg('g', { transform: `translate(${shape.x * size.width} ${shape.y * size.height}) rotate(${shape.rotation})` },
      outline,
      svg('line', { x1: 0, y1: -h / 2, x2: 0, y2: knobY, class: 'mask-stem' }),
      svg('circle', { cx: 0, cy: knobY, r: 5, class: 'mask-handle mask-handle-rotate', 'data-handle': 'rotate' }),
      ...corners)];
  }

  function pathNodes(points: readonly MaskPoint[]): SVGElement[] {
    const outline = pathCurves(points);
    const px = (point: readonly [number, number]) => `${point[0] * size.width} ${point[1] * size.height}`;
    const d = outline ? `M${px(outline.start)}${outline.curves.map((c) => `C${px(c.c1)} ${px(c.c2)} ${px(c.to)}`).join('')}Z` : '';
    return [
      svg('path', { d, class: 'mask-outline', 'data-handle': 'body' }),
      ...points.map((point, index) => svg('circle', {
        cx: point.x * size.width, cy: point.y * size.height, r: 5,
        class: `mask-handle ${point.smooth ? 'is-smooth' : ''}`, 'data-handle': 'point', 'data-index': index,
      })),
    ];
  }

  function render(): void {
    const target = editing();
    element.style.display = target ? '' : 'none';
    if (!target) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    Object.assign(element.style, { left: `${canvas.offsetLeft}px`, top: `${canvas.offsetTop}px`, width: `${width}px`, height: `${height}px` });
    element.setAttribute('viewBox', `0 0 ${width} ${height}`);

    const { clip, mask } = target;
    const box = masksFollowClip(store.project, store.sequence, clip)
      ? clipBox(store.project, store.sequence, clip, evaluateAll(clip, actions.clipTime(clip)))
      : null;
    if (box) {
      size = { width: box.width * width, height: box.height * height };
      space.setAttribute('transform', `translate(${box.x * width} ${box.y * height}) rotate(${box.rotation}) translate(${-size.width / 2} ${-size.height / 2})`);
    } else {
      size = { width, height };
      space.removeAttribute('transform');
    }
    space.replaceChildren(...(isBoxShape(mask.shape) ? boxNodes(mask.shape) : pathNodes(mask.shape.points)));
  }

  function drag(onMove: (event: PointerEvent) => void): void {
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  }

  /** Pointer position relative to the centre of a box shape, with the turn of the shape undone. */
  function inShape(shape: BoxShape, event: PointerEvent): { x: number; y: number; dx: number; dy: number } {
    const at = pointer(event);
    const dx = at.x - shape.x * size.width;
    const dy = at.y - shape.y * size.height;
    const turn = (-shape.rotation * Math.PI) / 180;
    return { x: dx * Math.cos(turn) - dy * Math.sin(turn), y: dx * Math.sin(turn) + dy * Math.cos(turn), dx, dy };
  }

  function editBox(clip: Clip, mask: Mask, shape: BoxShape, handle: string, event: PointerEvent): void {
    const from = pointer(event);
    drag((move) => {
      if (handle === 'corner') {
        const local = inShape(shape, move);
        setShape(clip.id, mask.id, {
          ...shape,
          width: Math.max(MIN_SIZE, (Math.abs(local.x) * 2) / size.width),
          height: Math.max(MIN_SIZE, (Math.abs(local.y) * 2) / size.height),
        });
      } else if (handle === 'rotate') {
        const local = inShape(shape, move);
        const turned = Math.round(degrees(Math.atan2(local.dx, -local.dy)));
        setShape(clip.id, mask.id, { ...shape, rotation: move.shiftKey ? Math.round(turned / 15) * 15 : turned });
      } else {
        const at = pointer(move);
        setShape(clip.id, mask.id, { ...shape, x: shape.x + (at.x - from.x) / size.width, y: shape.y + (at.y - from.y) / size.height });
      }
    });
  }

  function editPath(clip: Clip, mask: Mask, points: readonly MaskPoint[], target: SVGElement, event: PointerEvent): void {
    const handle = target.dataset.handle;
    const from = pointer(event);
    const at = { x: from.x / size.width, y: from.y / size.height };
    const write = (next: readonly MaskPoint[]) => setShape(clip.id, mask.id, { type: 'path', points: next });

    if (handle === 'point') {
      const index = Number(target.dataset.index);
      if (event.altKey) {
        if (points.length > MIN_PATH_POINTS) write(points.filter((_, i) => i !== index));
        return;
      }
      drag((move) => {
        const p = pointer(move);
        write(points.map((point, i) => (i === index ? { ...point, x: p.x / size.width, y: p.y / size.height } : point)));
      });
      return;
    }
    // A click on the outline or on empty space adds a point: at the end while the shape
    // is still being drawn, into the closest side once it is closed.
    if (handle !== 'body') {
      const after = points.length < MIN_PATH_POINTS ? points.length - 1 : closestSide(points, at.x, at.y);
      write([...points.slice(0, after + 1), { ...at, smooth: false }, ...points.slice(after + 1)]);
      return;
    }
    drag((move) => {
      const p = pointer(move);
      const dx = (p.x - from.x) / size.width;
      const dy = (p.y - from.y) / size.height;
      write(points.map((point) => ({ ...point, x: point.x + dx, y: point.y + dy })));
    });
  }

  element.addEventListener('pointerdown', (event) => {
    const target = editing();
    if (!target || event.button !== 0) return;
    event.preventDefault();
    const { clip, mask } = target;
    const node = event.target as SVGElement;
    store.begin();
    if (isBoxShape(mask.shape)) {
      if (node.dataset.handle) editBox(clip, mask, mask.shape, node.dataset.handle, event);
    } else {
      editPath(clip, mask, mask.shape.points, node, event);
    }
  });

  // Double click on a point of a path switches it between a corner and a curve.
  element.addEventListener('dblclick', (event) => {
    const target = editing();
    const node = event.target as SVGElement;
    if (!target || target.mask.shape.type !== 'path' || node.dataset.handle !== 'point') return;
    const index = Number(node.dataset.index);
    const { points } = target.mask.shape;
    actions.changeClip(target.clip.id, (clip) => updateMask(clip, target.mask.id, (mask) => ({
      ...mask, shape: { type: 'path', points: points.map((point, i) => (i === index ? { ...point, smooth: !point.smooth } : point)) },
    })));
  });

  return { element, render };
}
