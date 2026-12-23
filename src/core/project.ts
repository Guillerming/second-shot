import { DEFAULT_PROPS } from './props';
import type { Asset, Clip, Project, Sequence, Track, TrackKind } from './types';

export const MIN_CLIP_DURATION = 0.1;
const EPSILON = 1e-6;

export const newId = (): string => crypto.randomUUID().slice(0, 8);

export const SEQUENCE_PRESETS: readonly (Sequence & { label: string })[] = [
  { label: 'Horizontal 1080p', width: 1920, height: 1080, fps: 30 },
  { label: 'Horizontal 4K', width: 3840, height: 2160, fps: 30 },
  { label: 'Vertical 1080 × 1920', width: 1080, height: 1920, fps: 30 },
  { label: 'Cuadrado 1080', width: 1080, height: 1080, fps: 30 },
];

export function createProject(): Project {
  return {
    version: 1,
    name: 'Sin título',
    sequence: { width: 1920, height: 1080, fps: 30 },
    assets: [],
    tracks: [
      { id: newId(), kind: 'video', name: 'V2', muted: false },
      { id: newId(), kind: 'video', name: 'V1', muted: false },
      { id: newId(), kind: 'audio', name: 'A1', muted: false },
    ],
    clips: [],
  };
}

export const clipEnd = (clip: Clip): number => clip.start + clip.duration;
/** Source time shown at a timeline time. */
export const sourceTime = (clip: Clip, time: number): number => clip.in + (time - clip.start);

export function sequenceDuration(project: Project): number {
  return project.clips.reduce((end, clip) => Math.max(end, clipEnd(clip)), 0);
}

export const findClip = (project: Project, id: string): Clip | undefined => project.clips.find((c) => c.id === id);
export const findAsset = (project: Project, id: string): Asset | undefined => project.assets.find((a) => a.id === id);
export const findTrack = (project: Project, id: string): Track | undefined => project.tracks.find((t) => t.id === id);

function trackClips(project: Project, trackId: string, ignoreId?: string): Clip[] {
  return project.clips.filter((c) => c.trackId === trackId && c.id !== ignoreId).sort((a, b) => a.start - b.start);
}

/** Closest start to `wanted` where a clip of `duration` fits on the track without overlapping. */
export function findFreeStart(project: Project, trackId: string, wanted: number, duration: number, ignoreId?: string): number {
  const others = trackClips(project, trackId, ignoreId);
  const fits = (start: number) =>
    start >= -EPSILON && others.every((c) => start + duration <= c.start + EPSILON || start >= clipEnd(c) - EPSILON);
  const start = Math.max(0, wanted);
  if (fits(start)) return start;
  const candidates = [0, ...others.map(clipEnd), ...others.map((c) => c.start - duration)].filter(fits);
  return candidates.reduce((best, c) => (Math.abs(c - start) < Math.abs(best - start) ? c : best), candidates[0]);
}

export function addAsset(project: Project, asset: Asset): Project {
  return { ...project, assets: [...project.assets, asset] };
}

export function updateAsset(project: Project, id: string, patch: Partial<Asset>): Project {
  return { ...project, assets: project.assets.map((a) => (a.id === id ? { ...a, ...patch } : a)) };
}

export function addTrack(project: Project, kind: TrackKind): Project {
  const count = project.tracks.filter((t) => t.kind === kind).length;
  const track: Track = { id: newId(), kind, name: `${kind === 'video' ? 'V' : 'A'}${count + 1}`, muted: false };
  const tracks = kind === 'video' ? [track, ...project.tracks] : [...project.tracks, track];
  return { ...project, tracks };
}

export function updateTrack(project: Project, id: string, patch: Partial<Track>): Project {
  return { ...project, tracks: project.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) };
}

/** Tracks an asset can be placed on. */
export function compatibleTracks(project: Project, asset: Asset): readonly Track[] {
  return project.tracks.filter((t) => t.kind === asset.kind);
}

export function insertClip(project: Project, asset: Asset, trackId: string, wantedStart: number): { project: Project; clip: Clip } {
  const clip: Clip = {
    id: newId(),
    assetId: asset.id,
    trackId,
    start: findFreeStart(project, trackId, wantedStart, asset.duration),
    in: 0,
    duration: asset.duration,
    lens: 'rect',
    props: DEFAULT_PROPS,
    keyframes: {},
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
  };
  return { project: { ...project, clips: [...project.clips, clip] }, clip };
}

export function updateClip(project: Project, id: string, update: (clip: Clip) => Clip): Project {
  return { ...project, clips: project.clips.map((c) => (c.id === id ? update(c) : c)) };
}

export function moveClip(project: Project, id: string, trackId: string, wantedStart: number): Project {
  const clip = findClip(project, id);
  const track = findTrack(project, trackId);
  const current = clip && findTrack(project, clip.trackId);
  if (!clip || !track || !current || track.kind !== current.kind) return project;
  const start = findFreeStart(project, trackId, wantedStart, clip.duration, id);
  return updateClip(project, id, (c) => ({ ...c, trackId, start }));
}

/** Moves the left or right edge of a clip to `time`, within its source and its neighbours. */
export function trimClip(project: Project, id: string, edge: 'start' | 'end', time: number): Project {
  const clip = findClip(project, id);
  const asset = clip && findAsset(project, clip.assetId);
  if (!clip || !asset) return project;
  const others = trackClips(project, clip.trackId, id);
  if (edge === 'start') {
    const previousEnd = Math.max(0, ...others.filter((c) => c.start < clip.start).map(clipEnd));
    const earliest = Math.max(previousEnd, clip.start - clip.in);
    const start = Math.min(Math.max(time, earliest), clipEnd(clip) - MIN_CLIP_DURATION);
    const delta = start - clip.start;
    return updateClip(project, id, (c) => ({ ...c, start, in: c.in + delta, duration: c.duration - delta }));
  }
  const nextStart = Math.min(Infinity, ...others.filter((c) => c.start >= clipEnd(clip) - EPSILON).map((c) => c.start));
  const latest = Math.min(nextStart, clip.start + (asset.duration - clip.in));
  const end = Math.max(Math.min(time, latest), clip.start + MIN_CLIP_DURATION);
  return updateClip(project, id, (c) => ({ ...c, duration: end - c.start }));
}

/** Cuts a clip in two at a timeline time. Unchanged if the cut falls outside or would leave a piece too short to handle. */
export function splitClip(project: Project, id: string, time: number): Project {
  const clip = findClip(project, id);
  if (!clip) return project;
  const leftDuration = time - clip.start;
  if (leftDuration < MIN_CLIP_DURATION - EPSILON || clip.duration - leftDuration < MIN_CLIP_DURATION - EPSILON) return project;
  const left: Clip = { ...clip, duration: leftDuration, fadeOut: 0 };
  const right: Clip = { ...clip, id: newId(), start: time, in: clip.in + leftDuration, duration: clip.duration - leftDuration, fadeIn: 0 };
  return { ...project, clips: project.clips.flatMap((c) => (c.id === id ? [left, right] : [c])) };
}

/** Cuts the given clips at `time`, or every clip under it when none are given. */
export function splitAt(project: Project, time: number, ids: readonly string[] = []): Project {
  const targets = ids.length > 0 ? ids : project.clips.map((c) => c.id);
  return targets.reduce((p, id) => splitClip(p, id, time), project);
}

/** Removes clips. With `ripple`, later clips on the same track slide left to close the gap. */
export function removeClips(project: Project, ids: readonly string[], ripple = false): Project {
  const removed = project.clips.filter((c) => ids.includes(c.id));
  const kept = project.clips.filter((c) => !ids.includes(c.id));
  if (!ripple) return { ...project, clips: kept };
  const clips = kept.map((clip) => {
    const shift = removed
      .filter((r) => r.trackId === clip.trackId && r.start < clip.start)
      .reduce((sum, r) => sum + r.duration, 0);
    return shift > 0 ? { ...clip, start: Math.max(0, clip.start - shift) } : clip;
  });
  return { ...project, clips };
}

export function removeAsset(project: Project, id: string): Project {
  return { ...project, assets: project.assets.filter((a) => a.id !== id), clips: project.clips.filter((c) => c.assetId !== id) };
}

/** Clips under a timeline time. */
export function clipsAt(project: Project, time: number): Clip[] {
  return project.clips.filter((c) => time >= c.start - EPSILON && time < clipEnd(c) - EPSILON);
}

/** Opacity multiplier (0..1) from a clip's fade in and fade out at a timeline time. */
export function fadeFactor(clip: Clip, time: number): number {
  const sinceStart = time - clip.start;
  const untilEnd = clipEnd(clip) - time;
  const fadeIn = clip.fadeIn > 0 ? Math.min(1, Math.max(0, sinceStart / clip.fadeIn)) : 1;
  const fadeOut = clip.fadeOut > 0 ? Math.min(1, Math.max(0, untilEnd / clip.fadeOut)) : 1;
  return Math.min(fadeIn, fadeOut);
}
