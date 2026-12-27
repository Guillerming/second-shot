import type { Histogram } from './histogram';
import { DEFAULT_PROPS } from './props';
import type { Clip, PropName } from './types';

/**
 * Levels, as the picture goes through them: everything below `blacks` becomes black,
 * everything above `1 - whites` becomes white, and `gamma` bends what is in between
 * (above 1 lifts the mid tones, below 1 sinks them). All positions here are fractions
 * of the range, 0 for black and 1 for white.
 */
export interface Levels {
  /** 0 to 95, percent of the range cut from the dark end. */
  readonly blacks: number;
  /** 0 to 95, percent cut from the bright end. */
  readonly whites: number;
  readonly gamma: number;
}

/** The narrowest stretch, in percent, that may be left between the black and the white point. */
export const MIN_LEVELS_GAP = 2;

export const blackPoint = (levels: Levels): number => levels.blacks / 100;
export const whitePoint = (levels: Levels): number => 1 - levels.whites / 100;

/** Where the tone that comes out as middle grey goes in. */
export function midPoint(levels: Levels): number {
  const low = blackPoint(levels);
  return low + (whitePoint(levels) - low) * 0.5 ** levels.gamma;
}

/** The gamma that makes the tone at `position` come out as middle grey. */
export function gammaAt(levels: Pick<Levels, 'blacks' | 'whites'>, position: number): number {
  const low = levels.blacks / 100;
  const high = 1 - levels.whites / 100;
  const within = Math.min(0.999, Math.max(0.001, (position - low) / Math.max(high - low, 1e-3)));
  return Math.log(within) / Math.log(0.5);
}

/** What comes after the levels in the colour chain of a clip, and the levels themselves. */
const FROM_LEVELS_ON: readonly PropName[] = ['blacks', 'whites', 'gamma', 'brightness', 'contrast', 'saturation', 'hue', 'colorize', 'opacity'];

/**
 * A clip as its picture goes into its levels: with exposure and white balance, which come
 * before them, and without anything that comes after or that hides part of it.
 */
export function beforeLevels(clip: Clip): Clip {
  return {
    ...clip,
    props: { ...clip.props, ...Object.fromEntries(FROM_LEVELS_ON.map((name) => [name, DEFAULT_PROPS[name]])) },
    keyframes: Object.fromEntries(Object.entries(clip.keyframes).filter(([name]) => !FROM_LEVELS_ON.includes(name as PropName))),
    filter: null,
    blend: 'normal',
    fadeIn: 0,
    fadeOut: 0,
  };
}

/** Share of the pixels left outside each end by the automatic levels: specks and noise, not picture. */
const AUTO_CLIP = 0.005;
const MAX_CUT = 95;

/**
 * The black and white points that make a picture use the whole range: where its darkest
 * and brightest pixels are, leaving a few stray ones out at each end.
 */
export function autoLevels(histogram: Histogram): Pick<Levels, 'blacks' | 'whites'> {
  const { luma, count } = histogram;
  if (count === 0) return { blacks: 0, whites: 0 };
  const allowed = count * AUTO_CLIP;
  let low = 0;
  for (let seen = luma[0]; seen <= allowed && low < luma.length - 1; seen += luma[++low]);
  let high = luma.length - 1;
  for (let seen = luma[high]; seen <= allowed && high > 0; seen += luma[--high]);
  const blacks = Math.min(MAX_CUT, (low / (luma.length - 1)) * 100);
  const whites = Math.min(MAX_CUT, 100 - MIN_LEVELS_GAP - blacks, (1 - high / (luma.length - 1)) * 100);
  return { blacks: Math.round(blacks * 2) / 2, whites: Math.max(0, Math.round(whites * 2) / 2) };
}
