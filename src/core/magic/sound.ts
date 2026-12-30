import type { Loudness, Sentence } from './footage';

const STEP = 0.01;
const SMOOTH_STEPS = 5;
/** How far into a sentence that stays a cut may go. */
const REACH_IN = 0.12;
/** How far a cut may go into what is dropped. */
const REACH_OUT = 0.3;
/** Two sentences with no gap between them were told apart by the length of their text: the real pause is somewhere near. */
const REACH_BLIND = 0.6;
const TOUCHING = 0.05;

export function loudnessOf(samples: Float32Array, rate: number): Loudness {
  const size = Math.round(rate * STEP);
  const levels = new Float32Array(Math.ceil(samples.length / size));
  for (let i = 0; i < levels.length; i++) {
    const end = Math.min(samples.length, (i + 1) * size);
    let sum = 0;
    for (let at = i * size; at < end; at++) sum += samples[at] * samples[at];
    levels[i] = Math.sqrt(sum / (end - i * size));
  }
  return { step: STEP, levels };
}

/** The quietest moment between two times. */
export function quietest({ step, levels }: Loudness, from: number, to: number): number {
  const first = Math.max(0, Math.round(from / step));
  const last = Math.min(levels.length - 1, Math.round(to / step));
  let best = { level: Infinity, index: Math.round((first + last) / 2) };
  for (let index = first; index <= last; index++) {
    const near = levels.subarray(Math.max(0, index - SMOOTH_STEPS), index + SMOOTH_STEPS + 1);
    const level = near.reduce((sum, value) => sum + value, 0) / near.length;
    if (level < best.level) best = { level, index };
  }
  return best.index * step;
}

interface Pause {
  readonly before: number;
  readonly after: number;
  /** The side of the pause that stays in the video. */
  readonly keeps: 'before' | 'after';
}

/** Where to cut in the pause between two sentences: on the change of shot if there is one, else where it is quietest. */
function cutIn({ before, after, keeps }: Pause, cuts: readonly number[], loudness: Loudness | null): number {
  const blind = after - before < TOUCHING;
  const low = before - (blind ? REACH_BLIND : keeps === 'before' ? REACH_IN : REACH_OUT);
  const high = after + (blind ? REACH_BLIND : keeps === 'after' ? REACH_IN : REACH_OUT);
  // A change of shot further away than this is in the middle of what somebody says.
  const scene = cuts.find((time) => time >= low && time <= high);
  if (scene !== undefined) return scene;
  return loudness ? quietest(loudness, low, Math.max(low, high)) : (before + after) / 2;
}

/** The stretch of a file that holds sentences `from` to `to`, cut in the pauses around them. */
export function spanOf(
  { sentences, cuts, loudness, duration }: { sentences: readonly Sentence[]; cuts: readonly number[]; loudness: Loudness | null; duration: number },
  from: number, to: number,
): { start: number; end: number } {
  const previous = sentences[from - 1];
  const next = sentences[to + 1];
  const { start } = sentences[from];
  const { end } = sentences[to];
  return {
    start: Math.max(0, previous ? cutIn({ before: previous.end, after: start, keeps: 'after' }, cuts, loudness) : start - REACH_OUT),
    end: Math.min(duration, next ? cutIn({ before: end, after: next.start, keeps: 'before' }, cuts, loudness) : end + REACH_OUT),
  };
}

const BEAT_GAP = 0.25;
const BEAT_WINDOW = 4;

/** Times at which music hits: where it suddenly gets louder than it usually does. */
export function beatsOf({ step, levels }: Loudness): number[] {
  const mean = (from: number, to: number) => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += levels[i];
    return sum / (to - from);
  };
  const rises = new Float32Array(levels.length);
  for (let i = BEAT_WINDOW; i + BEAT_WINDOW <= levels.length; i++) rises[i] = Math.max(0, mean(i, i + BEAT_WINDOW) - mean(i - BEAT_WINDOW, i));
  const average = rises.reduce((a, b) => a + b, 0) / Math.max(1, rises.length);
  const spread = Math.sqrt(rises.reduce((sum, r) => sum + (r - average) ** 2, 0) / Math.max(1, rises.length));
  const beats: number[] = [];
  rises.forEach((rise, i) => {
    if (rise <= average + 1.5 * spread || rise < (rises[i - 1] ?? 0) || rise < (rises[i + 1] ?? 0)) return;
    if (beats.length === 0 || i * step - beats[beats.length - 1] >= BEAT_GAP) beats.push(i * step);
  });
  return beats;
}
