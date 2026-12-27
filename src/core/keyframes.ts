import { clampProp } from './props';
import { PROP_NAMES, type Clip, type Keyframe, type PropName, type PropValues } from './types';

/** Two keyframes closer than this (seconds) are the same keyframe. */
export const KEYFRAME_EPSILON = 1 / 240;

const smooth = (x: number) => x * x * (3 - 2 * x);

export function interpolate(keyframes: readonly Keyframe[], t: number): number {
  const first = keyframes[0];
  const last = keyframes[keyframes.length - 1];
  if (t <= first.t) return first.v;
  if (t >= last.t) return last.v;
  const index = keyframes.findIndex((k) => k.t > t);
  const a = keyframes[index - 1];
  const b = keyframes[index];
  return a.v + (b.v - a.v) * smooth((t - a.t) / (b.t - a.t));
}

export function isAnimated(clip: Clip, prop: PropName): boolean {
  return (clip.keyframes[prop]?.length ?? 0) > 0;
}

/** Value of a property at a source time. */
export function evaluate(clip: Clip, prop: PropName, sourceTime: number): number {
  const keyframes = clip.keyframes[prop];
  return keyframes && keyframes.length > 0 ? interpolate(keyframes, sourceTime) : clip.props[prop];
}

export function evaluateAll(clip: Clip, sourceTime: number): PropValues {
  return Object.fromEntries(PROP_NAMES.map((p) => [p, evaluate(clip, p, sourceTime)])) as PropValues;
}

function upsert(keyframes: readonly Keyframe[], t: number, v: number): readonly Keyframe[] {
  const rest = keyframes.filter((k) => Math.abs(k.t - t) > KEYFRAME_EPSILON);
  return [...rest, { t, v }].sort((a, b) => a.t - b.t);
}

function withKeyframes(clip: Clip, prop: PropName, keyframes: readonly Keyframe[]): Clip {
  const { [prop]: _removed, ...others } = clip.keyframes;
  return { ...clip, keyframes: keyframes.length > 0 ? { ...others, [prop]: keyframes } : others };
}

/** Writes a keyframe at `sourceTime`, starting the animation if the property had none. */
export function putKeyframe(clip: Clip, prop: PropName, sourceTime: number, value: number): Clip {
  return withKeyframes(clip, prop, upsert(clip.keyframes[prop] ?? [], sourceTime, clampProp(prop, value)));
}

/** Sets a value: writes a keyframe if the property is animated, the base value otherwise. */
export function setValue(clip: Clip, prop: PropName, sourceTime: number, value: number): Clip {
  const v = clampProp(prop, value);
  const keyframes = clip.keyframes[prop];
  if (keyframes && keyframes.length > 0) return withKeyframes(clip, prop, upsert(keyframes, sourceTime, v));
  return { ...clip, props: { ...clip.props, [prop]: v } };
}

/** Turns animation on (first keyframe at `sourceTime`) or off (keeps the current value). */
export function toggleAnimation(clip: Clip, prop: PropName, sourceTime: number): Clip {
  const current = evaluate(clip, prop, sourceTime);
  if (isAnimated(clip, prop)) {
    return { ...withKeyframes(clip, prop, []), props: { ...clip.props, [prop]: current } };
  }
  return withKeyframes(clip, prop, [{ t: sourceTime, v: current }]);
}

export function keyframeAt(clip: Clip, prop: PropName, sourceTime: number): Keyframe | undefined {
  return clip.keyframes[prop]?.find((k) => Math.abs(k.t - sourceTime) <= KEYFRAME_EPSILON);
}

/** Adds a keyframe at `sourceTime`, or removes the one already there. */
export function toggleKeyframe(clip: Clip, prop: PropName, sourceTime: number): Clip {
  const keyframes = clip.keyframes[prop] ?? [];
  if (keyframeAt(clip, prop, sourceTime)) {
    const rest = keyframes.filter((k) => Math.abs(k.t - sourceTime) > KEYFRAME_EPSILON);
    if (rest.length > 0) return withKeyframes(clip, prop, rest);
    return { ...withKeyframes(clip, prop, []), props: { ...clip.props, [prop]: evaluate(clip, prop, sourceTime) } };
  }
  return withKeyframes(clip, prop, upsert(keyframes, sourceTime, evaluate(clip, prop, sourceTime)));
}

/** Nearest keyframe time strictly before (-1) or after (+1) `sourceTime`. */
export function neighborKeyframe(clip: Clip, prop: PropName, sourceTime: number, direction: -1 | 1): number | null {
  const times = (clip.keyframes[prop] ?? []).map((k) => k.t);
  const candidates = direction < 0
    ? times.filter((t) => t < sourceTime - KEYFRAME_EPSILON).reverse()
    : times.filter((t) => t > sourceTime + KEYFRAME_EPSILON);
  return candidates[0] ?? null;
}

/** Every distinct keyframe time of a clip, in source seconds. */
export function allKeyframeTimes(clip: Clip): readonly number[] {
  const times = Object.values(clip.keyframes).flatMap((list) => (list ?? []).map((k) => k.t));
  return [...new Set(times)].sort((a, b) => a - b);
}
