import type { Asset } from '../types';

/** A whole sentence somebody says in a file. The edit only ever keeps or drops whole ones. */
export interface Sentence {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** How loud a file is over time: one level each `step` seconds. */
export interface Loudness {
  readonly step: number;
  readonly levels: Float32Array;
}

/** A stretch of a file without camera cuts inside, with a picture of its middle. */
export interface Moment {
  readonly start: number;
  readonly end: number;
  /** A JPEG. For a 360 file, a sheet with the eight directions of `DIRECTIONS`. */
  readonly jpeg: Uint8Array;
}

/** Files one edit can work with. */
export const MAX_FILES = 40;

/** What was heard in a file, before looking at it. */
export interface Heard {
  readonly sentences: readonly Sentence[];
  /** Null when the file has no sound. */
  readonly loudness: Loudness | null;
  /** False when it has sound but there was no speech model to listen with. */
  readonly listened: boolean;
}

/** A file and everything found out about it. */
export interface Footage extends Heard {
  readonly asset: Asset;
  /** Seconds at which the picture jumps to another shot. */
  readonly cuts: readonly number[];
  readonly moments: readonly Moment[];
}

export const isSphere = (asset: Asset): boolean => asset.kind !== 'audio' && asset.projection !== 'flat';

/** The directions of a 360 sheet, in the order they are drawn: four per row, turning right 45° at a time. */
export const DIRECTIONS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const DIRECTION_STEP = 45;
export const SHEET_COLUMNS = 4;
/** Field of view of each picture of the sheet, which is square. */
export const SHEET_FOV = 90;

/** Splits `total` among things of the given sizes: at least one each while there is enough, the rest by size. */
export function shareOut(total: number, sizes: readonly number[]): number[] {
  const sum = sizes.reduce((a, b) => a + b, 0) || 1;
  const spare = Math.max(0, total - sizes.length);
  return sizes.map((size, index) => (index < total ? 1 + Math.floor((spare * size) / sum) : 0));
}

const LONGEST_LOOK = 4;
const SHORTEST_SHOT = 0.5;

/** Cuts a file into at most `count` moments of a few seconds, none of them across a camera cut. */
export function momentsOf(duration: number, cuts: readonly number[], count: number): { start: number; end: number }[] {
  if (duration <= 0) return [{ start: 0, end: 0 }];
  const edges = [0, ...cuts.filter((t) => t > 0 && t < duration), duration];
  const shots = edges.slice(1).map((end, i) => ({ start: edges[i], end })).filter((s) => s.end - s.start >= Math.min(SHORTEST_SHOT, duration));
  // With more shots than room, the longest ones are kept, in their order.
  const kept = shots.length <= count ? shots
    : [...shots].sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, count).sort((a, b) => a.start - b.start);
  const shares = shareOut(count, kept.map((s) => s.end - s.start));
  return kept.flatMap(({ start, end }, index) => {
    const pieces = Math.max(1, Math.min(shares[index], Math.ceil((end - start) / LONGEST_LOOK)));
    const length = (end - start) / pieces;
    return Array.from({ length: pieces }, (_, i) => ({ start: start + i * length, end: start + (i + 1) * length }));
  });
}
