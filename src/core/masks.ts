import { newId } from './timeline';
import type { Clip, Mask, MaskPoint, MaskShape } from './types';

export type MaskShapeType = MaskShape['type'];
/** Shapes placed by a centre, a size and a turn. Paths are a list of points instead. */
export type BoxShape = Exclude<MaskShape, { type: 'path' }>;

export const isBoxShape = (shape: MaskShape): shape is BoxShape => shape.type !== 'path';

const NAMES: Record<MaskShapeType, string> = { rect: 'Rectángulo', ellipse: 'Elipse', path: 'Trazado', image: 'Imagen' };

export function createMask(shape: MaskShape): Mask {
  return { id: newId(), name: NAMES[shape.type], shape, mode: 'add', invert: false, feather: 0, opacity: 100 };
}

export const rectShape = (): MaskShape => ({ type: 'rect', x: 0.5, y: 0.5, width: 0.5, height: 0.5, rotation: 0, radius: 0 });
export const ellipseShape = (): MaskShape => ({ type: 'ellipse', x: 0.5, y: 0.5, width: 0.5, height: 0.5, rotation: 0 });
export const pathShape = (points: readonly MaskPoint[]): MaskShape => ({ type: 'path', points });
export const imageShape = (assetId: string): MaskShape => ({ type: 'image', assetId, x: 0.5, y: 0.5, width: 1, height: 1, rotation: 0 });

export function addMask(clip: Clip, mask: Mask): Clip {
  return { ...clip, masks: [...clip.masks, mask] };
}

export function updateMask(clip: Clip, id: string, change: (mask: Mask) => Mask): Clip {
  return { ...clip, masks: clip.masks.map((m) => (m.id === id ? change(m) : m)) };
}

export function removeMask(clip: Clip, id: string): Clip {
  return { ...clip, masks: clip.masks.filter((m) => m.id !== id) };
}

export type Point = readonly [number, number];
/** One cubic curve of an outline: it starts where the previous one ended. */
export interface Curve {
  readonly c1: Point;
  readonly c2: Point;
  readonly to: Point;
}

/** How far a smooth point pulls the outline towards its neighbours (Catmull-Rom). */
const SMOOTHNESS = 1 / 6;

/**
 * The closed outline through the points of a path, as cubic curves. A smooth point bends
 * the line through itself; a corner point makes it turn sharply.
 */
export function pathCurves(points: readonly MaskPoint[]): { start: Point; curves: Curve[] } | null {
  const count = points.length;
  if (count < 2) return null;
  const at = (index: number) => points[((index % count) + count) % count];
  const pull = (index: number): Point => {
    const point = at(index);
    if (!point.smooth) return [0, 0];
    return [(at(index + 1).x - at(index - 1).x) * SMOOTHNESS, (at(index + 1).y - at(index - 1).y) * SMOOTHNESS];
  };
  const curves = points.map((point, index): Curve => {
    const next = at(index + 1);
    const out = pull(index);
    const into = pull(index + 1);
    return { c1: [point.x + out[0], point.y + out[1]], c2: [next.x - into[0], next.y - into[1]], to: [next.x, next.y] };
  });
  return { start: [points[0].x, points[0].y], curves };
}

/** Index after which a new point at `x, y` belongs: the side of the outline closest to it. */
export function closestSide(points: readonly MaskPoint[], x: number, y: number): number {
  let best = 0;
  let bestDistance = Infinity;
  points.forEach((a, index) => {
    const b = points[(index + 1) % points.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const along = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    const distance = Math.hypot(x - (a.x + dx * along), y - (a.y + dy * along));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  return best;
}
