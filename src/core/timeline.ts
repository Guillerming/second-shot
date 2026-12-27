import { DEFAULT_PROPS, DEFAULT_SUBTITLE_STYLE, SUBTITLE_Y } from './props';
import type { Clip, ClipSource, Sequence, Track, TrackKind } from './types';

export const MIN_CLIP_DURATION = 0.1;
const EPSILON = 1e-6;

export const newId = (): string => crypto.randomUUID().slice(0, 8);

export const MIN_SPEED = 0.1;
export const MAX_SPEED = 16;

export const clipEnd = (clip: Clip): number => clip.start + clip.duration;
/** Source time shown at a timeline time. */
export const sourceTime = (clip: Clip, time: number): number => clip.in + (time - clip.start) * clip.speed;
/** Timeline time at which a source time shows. */
export const timelineTime = (clip: Clip, source: number): number => clip.start + (source - clip.in) / clip.speed;
/** Seconds of source a clip runs through. */
export const sourceSpan = (clip: Clip): number => clip.duration * clip.speed;

export function sequenceDuration(sequence: Sequence): number {
  return sequence.clips.reduce((end, clip) => Math.max(end, clipEnd(clip)), 0);
}

export const findClip = (sequence: Sequence, id: string): Clip | undefined => sequence.clips.find((c) => c.id === id);
export const findTrack = (sequence: Sequence, id: string): Track | undefined => sequence.tracks.find((t) => t.id === id);

function trackClips(sequence: Sequence, trackId: string, ignoreId?: string): Clip[] {
  return sequence.clips.filter((c) => c.trackId === trackId && c.id !== ignoreId).sort((a, b) => a.start - b.start);
}

/** Closest start to `wanted` where a clip of `duration` fits on the track without overlapping. */
export function findFreeStart(sequence: Sequence, trackId: string, wanted: number, duration: number, ignoreId?: string): number {
  const others = trackClips(sequence, trackId, ignoreId);
  const fits = (start: number) =>
    start >= -EPSILON && others.every((c) => start + duration <= c.start + EPSILON || start >= clipEnd(c) - EPSILON);
  const start = Math.max(0, wanted);
  if (fits(start)) return start;
  const candidates = [0, ...others.map(clipEnd), ...others.map((c) => c.start - duration)].filter(fits);
  return candidates.reduce((best, c) => (Math.abs(c - start) < Math.abs(best - start) ? c : best), candidates[0]);
}

const TRACK_PREFIX: Record<TrackKind, string> = { video: 'V', audio: 'A', subtitle: 'S' };

export function createTrack(sequence: Pick<Sequence, 'tracks'>, kind: TrackKind): Track {
  // One more than the highest number in use, so a name is never repeated after a track is removed.
  const numbers = sequence.tracks.filter((t) => t.kind === kind).map((t) => Number(t.name.slice(1)) || 0);
  return {
    id: newId(),
    kind,
    name: `${TRACK_PREFIX[kind]}${Math.max(0, ...numbers) + 1}`,
    muted: false,
    textStyle: kind === 'subtitle' ? DEFAULT_SUBTITLE_STYLE : null,
  };
}

/**
 * Where a new track goes: subtitles at the very top, since they are drawn over everything;
 * video on top of the other video tracks, right under the subtitles; audio at the bottom.
 */
export function placeTrack(tracks: readonly Track[], track: Track): Track[] {
  if (track.kind === 'audio') return [...tracks, track];
  const at = track.kind === 'subtitle' ? 0 : tracks.findIndex((t) => t.kind !== 'subtitle');
  const index = at < 0 ? tracks.length : at;
  return [...tracks.slice(0, index), track, ...tracks.slice(index)];
}

export function addTrack(sequence: Sequence, kind: TrackKind): Sequence {
  return { ...sequence, tracks: placeTrack(sequence.tracks, createTrack(sequence, kind)) };
}

export function updateTrack(sequence: Sequence, id: string, patch: Partial<Track>): Sequence {
  return { ...sequence, tracks: sequence.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) };
}

/** Removes a track and the clips on it. */
export function removeTrack(sequence: Sequence, id: string): Sequence {
  return { ...sequence, tracks: sequence.tracks.filter((t) => t.id !== id), clips: sequence.clips.filter((c) => c.trackId !== id) };
}

export function createClip(source: ClipSource, trackId: string, start: number, duration: number): Clip {
  const subtitle = source.type === 'text' && source.style === null;
  return {
    id: newId(),
    trackId,
    source,
    start,
    in: 0,
    duration,
    speed: 1,
    lens: 'rect',
    props: subtitle ? { ...DEFAULT_PROPS, y: SUBTITLE_Y } : DEFAULT_PROPS,
    keyframes: {},
    blend: 'normal',
    masks: [],
    masksFollow: false,
    filter: null,
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
  };
}

/** Puts a new clip on a track, at the free spot closest to `wantedStart`. */
export function insertClip(
  sequence: Sequence, source: ClipSource, trackId: string, wantedStart: number, duration: number,
): { sequence: Sequence; clip: Clip } {
  const clip = createClip(source, trackId, findFreeStart(sequence, trackId, wantedStart, duration), duration);
  return { sequence: { ...sequence, clips: [...sequence.clips, clip] }, clip };
}

export function updateClip(sequence: Sequence, id: string, update: (clip: Clip) => Clip): Sequence {
  return { ...sequence, clips: sequence.clips.map((c) => (c.id === id ? update(c) : c)) };
}

export function moveClip(sequence: Sequence, id: string, trackId: string, wantedStart: number): Sequence {
  const clip = findClip(sequence, id);
  const track = findTrack(sequence, trackId);
  const current = clip && findTrack(sequence, clip.trackId);
  if (!clip || !track || !current || track.kind !== current.kind) return sequence;
  const start = findFreeStart(sequence, trackId, wantedStart, clip.duration, id);
  return updateClip(sequence, id, (c) => ({ ...c, trackId, start }));
}

/**
 * Moves the left or right edge of a clip to `time`, within its neighbours and its source.
 * `sourceLength` is how many seconds the source has; Infinity for what has no length of
 * its own (a still, a title, an adjustment layer).
 */
export function trimClip(sequence: Sequence, id: string, edge: 'start' | 'end', time: number, sourceLength = Infinity): Sequence {
  const clip = findClip(sequence, id);
  if (!clip) return sequence;
  const endless = !Number.isFinite(sourceLength);
  const others = trackClips(sequence, clip.trackId, id);
  if (edge === 'start') {
    const previousEnd = Math.max(0, ...others.filter((c) => c.start < clip.start).map(clipEnd));
    const earliest = endless ? previousEnd : Math.max(previousEnd, clip.start - clip.in / clip.speed);
    const start = Math.min(Math.max(time, earliest), clipEnd(clip) - MIN_CLIP_DURATION);
    const delta = start - clip.start;
    return updateClip(sequence, id, (c) => ({ ...c, start, in: endless ? c.in : c.in + delta * c.speed, duration: c.duration - delta }));
  }
  const nextStart = Math.min(Infinity, ...others.filter((c) => c.start >= clipEnd(clip) - EPSILON).map((c) => c.start));
  const latest = Math.min(nextStart, clip.start + (sourceLength - clip.in) / clip.speed);
  const end = Math.max(Math.min(time, latest), clip.start + MIN_CLIP_DURATION);
  return updateClip(sequence, id, (c) => ({ ...c, duration: end - c.start }));
}

/**
 * Runs the same stretch of source faster or slower, so the clip gets shorter or longer.
 * A clip that would grow into the next one on its track stops there, and plays less of
 * that stretch. The speed asked for is held within what leaves a clip long enough to handle.
 */
export function setClipSpeed(sequence: Sequence, id: string, speed: number): Sequence {
  const clip = findClip(sequence, id);
  if (!clip || !Number.isFinite(speed)) return sequence;
  const span = sourceSpan(clip);
  const next = Math.min(Math.max(speed, MIN_SPEED), MAX_SPEED, span / MIN_CLIP_DURATION);
  const nextStart = Math.min(Infinity, ...trackClips(sequence, clip.trackId, id).filter((c) => c.start >= clipEnd(clip) - EPSILON).map((c) => c.start));
  const duration = Math.min(span / next, nextStart - clip.start);
  return updateClip(sequence, id, (c) => ({
    ...c, speed: next, duration, fadeIn: Math.min(c.fadeIn, duration / 2), fadeOut: Math.min(c.fadeOut, duration / 2),
  }));
}

/** Cuts a clip in two at a timeline time. Unchanged if the cut falls outside or would leave a piece too short to handle. */
export function splitClip(sequence: Sequence, id: string, time: number): Sequence {
  const clip = findClip(sequence, id);
  if (!clip) return sequence;
  const leftDuration = time - clip.start;
  if (leftDuration < MIN_CLIP_DURATION - EPSILON || clip.duration - leftDuration < MIN_CLIP_DURATION - EPSILON) return sequence;
  const left: Clip = { ...clip, duration: leftDuration, fadeOut: 0 };
  const right: Clip = { ...clip, id: newId(), start: time, in: clip.in + leftDuration * clip.speed, duration: clip.duration - leftDuration, fadeIn: 0 };
  return { ...sequence, clips: sequence.clips.flatMap((c) => (c.id === id ? [left, right] : [c])) };
}

/** Cuts the given clips at `time`, or every clip under it when none are given. */
export function splitAt(sequence: Sequence, time: number, ids: readonly string[] = []): Sequence {
  const targets = ids.length > 0 ? ids : sequence.clips.map((c) => c.id);
  return targets.reduce((s, id) => splitClip(s, id, time), sequence);
}

/** Removes clips. With `ripple`, later clips on the same track slide left to close the gap. */
export function removeClips(sequence: Sequence, ids: readonly string[], ripple = false): Sequence {
  const removed = sequence.clips.filter((c) => ids.includes(c.id));
  const kept = sequence.clips.filter((c) => !ids.includes(c.id));
  if (!ripple) return { ...sequence, clips: kept };
  const clips = kept.map((clip) => {
    const shift = removed
      .filter((r) => r.trackId === clip.trackId && r.start < clip.start)
      .reduce((sum, r) => sum + r.duration, 0);
    return shift > 0 ? { ...clip, start: Math.max(0, clip.start - shift) } : clip;
  });
  return { ...sequence, clips };
}

/** Clips under a timeline time. */
export function clipsAt(sequence: Sequence, time: number): Clip[] {
  return sequence.clips.filter((c) => time >= c.start - EPSILON && time < clipEnd(c) - EPSILON);
}

/** Opacity multiplier (0..1) from a clip's fade in and fade out at a timeline time. */
export function fadeFactor(clip: Clip, time: number): number {
  const sinceStart = time - clip.start;
  const untilEnd = clipEnd(clip) - time;
  const fadeIn = clip.fadeIn > 0 ? Math.min(1, Math.max(0, sinceStart / clip.fadeIn)) : 1;
  const fadeOut = clip.fadeOut > 0 ? Math.min(1, Math.max(0, untilEnd / clip.fadeOut)) : 1;
  return Math.min(fadeIn, fadeOut);
}
