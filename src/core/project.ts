import { DEFAULT_PROPS, DEFAULT_SUBTITLE_STYLE, DEFAULT_TITLE_STYLE } from './props';
import {
  addTrack, clipEnd, createClip, createTrack, findFreeStart, findTrack, insertClip, newId, placeTrack, sequenceDuration,
} from './timeline';
import type {
  Asset, CameraProfile, Clip, ClipSource, Lut, Mask, Project, Sequence, TextStyle, Track, TrackKind,
} from './types';

export interface SequenceFormat {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
}

export const SEQUENCE_PRESETS: readonly (SequenceFormat & { label: string })[] = [
  { label: 'Horizontal 1080p', width: 1920, height: 1080, fps: 30 },
  { label: 'Horizontal 4K', width: 3840, height: 2160, fps: 30 },
  { label: 'Vertical 1080 × 1920', width: 1080, height: 1920, fps: 30 },
  { label: 'Cuadrado 1080', width: 1080, height: 1080, fps: 30 },
];

const DEFAULT_FORMAT: SequenceFormat = { width: 1920, height: 1080, fps: 30 };
/** Seconds a clip without a length of its own gets when it lands on the timeline. */
const STILL_DURATION = 5;
const SUBTITLE_DURATION = 2;
/** How deep sequences may sit inside one another before the renderer gives up. */
export const MAX_NESTING = 6;

export class ProjectFormatError extends Error {}

export function createSequence(name: string, format: SequenceFormat = DEFAULT_FORMAT): Sequence {
  const lower = createTrack({ tracks: [] }, 'video');
  const upper = createTrack({ tracks: [lower] }, 'video');
  const tracks = [upper, lower, createTrack({ tracks: [] }, 'audio')];
  return { id: newId(), name, width: format.width, height: format.height, fps: format.fps, tracks, clips: [] };
}

export function createProject(): Project {
  return { version: 2, name: 'Sin título', assets: [], sequences: [createSequence('Secuencia 1')], cameras: [], luts: [] };
}

export const findAsset = (project: Project, id: string): Asset | undefined => project.assets.find((a) => a.id === id);
export const findSequence = (project: Project, id: string): Sequence | undefined => project.sequences.find((s) => s.id === id);
export const findCamera = (project: Project, id: string | null): CameraProfile | undefined => project.cameras.find((c) => c.id === id);

/** Applies a change to one sequence. The same project comes back when nothing changed. */
export function updateSequence(project: Project, id: string, change: (sequence: Sequence) => Sequence): Project {
  const current = findSequence(project, id);
  if (!current) return project;
  const next = change(current);
  return next === current ? project : { ...project, sequences: project.sequences.map((s) => (s.id === id ? next : s)) };
}

export function addSequence(project: Project, sequence: Sequence): Project {
  return { ...project, sequences: [...project.sequences, sequence] };
}

const showsSequence = (clip: Clip, id: string): boolean => clip.source.type === 'sequence' && clip.source.sequenceId === id;
const showsAsset = (clip: Clip, id: string): boolean => clip.source.type === 'asset' && clip.source.assetId === id;
const maskUsesAsset = (mask: Mask, id: string): boolean => mask.shape.type === 'image' && mask.shape.assetId === id;

function mapClips(project: Project, change: (clips: readonly Clip[]) => readonly Clip[]): Project {
  return { ...project, sequences: project.sequences.map((s) => ({ ...s, clips: change(s.clips) })) };
}

/** Removes a sequence and every clip that showed it. A project always keeps one sequence. */
export function removeSequence(project: Project, id: string): Project {
  if (project.sequences.length <= 1 || !findSequence(project, id)) return project;
  const without = { ...project, sequences: project.sequences.filter((s) => s.id !== id) };
  return mapClips(without, (clips) => clips.filter((c) => !showsSequence(c, id)));
}

export function addAsset(project: Project, asset: Asset): Project {
  return { ...project, assets: [...project.assets, asset] };
}

/** Adds a file that says which camera shot it: files of one camera share its colour profile, made the first time one shows up. */
export function addShot(project: Project, asset: Asset, cameraName: string | null): Project {
  if (!cameraName) return addAsset(project, asset);
  const known = project.cameras.find((c) => c.name === cameraName);
  const camera = known ?? createCamera(cameraName);
  return addAsset(known ? project : addCamera(project, camera), { ...asset, cameraId: camera.id });
}

export function updateAsset(project: Project, id: string, patch: Partial<Asset>): Project {
  return { ...project, assets: project.assets.map((a) => (a.id === id ? { ...a, ...patch } : a)) };
}

/** Removes an asset, the clips that showed it and the masks drawn from it, in every sequence. */
export function removeAsset(project: Project, id: string): Project {
  const without = { ...project, assets: project.assets.filter((a) => a.id !== id) };
  return mapClips(without, (clips) => clips
    .filter((c) => !showsAsset(c, id))
    .map((c) => (c.masks.some((m) => maskUsesAsset(m, id)) ? { ...c, masks: c.masks.filter((m) => !maskUsesAsset(m, id)) } : c)));
}

/** Whether `outerId` shows `innerId`, directly or through other sequences. */
export function sequenceUses(project: Project, outerId: string, innerId: string, depth = 0): boolean {
  if (depth > project.sequences.length) return true;
  const outer = findSequence(project, outerId);
  if (!outer) return false;
  return outer.clips.some((clip) => clip.source.type === 'sequence'
    && (clip.source.sequenceId === innerId || sequenceUses(project, clip.source.sequenceId, innerId, depth + 1)));
}

/** A sequence can go inside another unless that would make it contain itself. */
export function canNest(project: Project, hostId: string, guestId: string): boolean {
  return hostId !== guestId && !sequenceUses(project, guestId, hostId);
}

/** Seconds of source behind a clip. Infinity for what has no length of its own. */
export function sourceLength(project: Project, clip: Clip): number {
  const { source } = clip;
  if (source.type === 'asset') {
    const asset = findAsset(project, source.assetId);
    return asset && asset.kind !== 'image' ? asset.duration : Infinity;
  }
  if (source.type === 'sequence') {
    const nested = findSequence(project, source.sequenceId);
    return nested ? Math.max(sequenceDuration(nested), clip.in + clip.duration * clip.speed) : Infinity;
  }
  return Infinity;
}

/** Whether a clip can run faster or slower: only what has a time of its own (video, audio, a nested sequence). */
export function takesSpeed(project: Project, clip: Clip): boolean {
  return Number.isFinite(sourceLength(project, clip));
}

/** The kind of track a source belongs on. Null when what it points at is gone. */
export function trackKindFor(project: Project, source: ClipSource): TrackKind | null {
  if (source.type === 'asset') {
    const asset = findAsset(project, source.assetId);
    return asset ? (asset.kind === 'audio' ? 'audio' : 'video') : null;
  }
  if (source.type === 'text') return source.style === null ? 'subtitle' : 'video';
  return 'video';
}

export function defaultDuration(project: Project, source: ClipSource): number {
  if (source.type === 'asset') {
    const asset = findAsset(project, source.assetId);
    return asset && asset.kind !== 'image' ? asset.duration : STILL_DURATION;
  }
  if (source.type === 'sequence') {
    const nested = findSequence(project, source.sequenceId);
    return Math.max(nested ? sequenceDuration(nested) : 0, 1);
  }
  return source.type === 'text' && source.style === null ? SUBTITLE_DURATION : STILL_DURATION;
}

export type ClipKind = 'video' | 'sphere' | 'image' | 'audio' | 'title' | 'subtitle' | 'adjustment' | 'sequence' | 'missing';

export function clipKind(project: Project, clip: Clip): ClipKind {
  const { source } = clip;
  if (source.type === 'text') return source.style === null ? 'subtitle' : 'title';
  if (source.type === 'adjustment') return 'adjustment';
  if (source.type === 'sequence') return findSequence(project, source.sequenceId) ? 'sequence' : 'missing';
  const asset = findAsset(project, source.assetId);
  if (!asset) return 'missing';
  if (asset.kind === 'audio') return 'audio';
  return asset.projection === 'flat' ? asset.kind : 'sphere';
}

/** Where a flat picture sits in the frame: centre and size as fractions of the frame, turn in degrees clockwise. */
export interface ClipBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
}

/**
 * The box of a clip that has edges of its own (a flat video, a still, a nested sequence),
 * given its property values at some time. Null for everything else: a reframed sphere
 * fills the frame and text is sized by its content.
 */
export function clipBox(project: Project, sequence: Sequence, clip: Clip, params: Clip['props']): ClipBox | null {
  const kind = clipKind(project, clip);
  const source = kind === 'sequence' && clip.source.type === 'sequence' ? findSequence(project, clip.source.sequenceId)
    : (kind === 'video' || kind === 'image') && clip.source.type === 'asset' ? findAsset(project, clip.source.assetId)
    : undefined;
  if (!source || source.width <= 0 || source.height <= 0) return null;
  const fit = Math.min(sequence.width / source.width, sequence.height / source.height) * (params.scale / 100);
  return {
    x: 0.5 + params.x / 100,
    y: 0.5 + params.y / 100,
    width: (source.width * fit) / sequence.width,
    height: (source.height * fit) / sequence.height,
    rotation: params.rotation,
  };
}

/** Whether the masks of a clip move with it: it asks for it and it has a box to follow. */
export function masksFollowClip(project: Project, sequence: Sequence, clip: Clip): boolean {
  return clip.masksFollow && clipBox(project, sequence, clip, clip.props) !== null;
}

export function clipLabel(project: Project, clip: Clip): string {
  const { source } = clip;
  if (source.type === 'text') return source.content.split('\n')[0] || 'Texto vacío';
  if (source.type === 'adjustment') return 'Capa de ajuste';
  if (source.type === 'sequence') return findSequence(project, source.sequenceId)?.name ?? 'Secuencia eliminada';
  return findAsset(project, source.assetId)?.name ?? 'Medio eliminado';
}

/** Whether a clip can make sound: a file with audio, or a sequence (which may hold some). */
export function hasSound(project: Project, clip: Clip): boolean {
  if (clip.source.type === 'sequence') return true;
  return clip.source.type === 'asset' && (findAsset(project, clip.source.assetId)?.hasAudio ?? false);
}

export interface Placement {
  /** The track to use, when it is of the right kind. */
  readonly trackId?: string;
  /** Wanted start. Without it, media goes after the last clip of its track and everything else at the playhead. */
  readonly time?: number;
  readonly duration?: number;
  readonly playhead: number;
}

/**
 * Puts something on a sequence. Media goes to the end of the lowest track of its kind;
 * titles, subtitles and adjustment layers go at the playhead, on the lowest track that is
 * free there. A track of the right kind is added when there is none to use. Null when the
 * source points at something that is gone, or is a sequence that would end up inside itself.
 */
export function placeSource(
  project: Project, sequence: Sequence, source: ClipSource, placement: Placement,
): { sequence: Sequence; clip: Clip } | null {
  const kind = trackKindFor(project, source);
  if (!kind) return null;
  if (source.type === 'sequence' && !canNest(project, sequence.id, source.sequenceId)) return null;
  const duration = placement.duration ?? defaultDuration(project, source);
  const atPlayhead = source.type === 'text' || source.type === 'adjustment';
  let next = sequence;
  const ofKind = () => next.tracks.filter((t) => t.kind === kind);
  if (ofKind().length === 0) next = addTrack(next, kind);
  const asked = placement.trackId ? ofKind().find((t) => t.id === placement.trackId) : undefined;
  let track = asked ?? (kind === 'audio' ? ofKind()[0] : ofKind()[ofKind().length - 1]);
  const trackEnd = next.clips.filter((c) => c.trackId === track.id).reduce((end, c) => Math.max(end, clipEnd(c)), 0);
  const at = placement.time ?? (atPlayhead ? placement.playhead : trackEnd);
  if (!asked && atPlayhead) {
    const free = [...ofKind()].reverse().find((t) => findFreeStart(next, t.id, at, duration) === at);
    const known = next.tracks;
    if (!free) next = addTrack(next, kind);
    track = free ?? next.tracks.find((t) => !known.includes(t))!;
  }
  return insertClip(next, source, track.id, at, duration);
}

/**
 * Moves clips of a sequence into a new one and leaves a single clip in their place that
 * shows it. Null when none of the ids is a clip of that sequence.
 */
export function nestClips(
  project: Project, hostId: string, clipIds: readonly string[], name: string,
): { project: Project; sequence: Sequence; clip: Clip } | null {
  const host = findSequence(project, hostId);
  const picked = host?.clips.filter((c) => clipIds.includes(c.id)) ?? [];
  if (!host || picked.length === 0) return null;

  const start = Math.min(...picked.map((c) => c.start));
  const duration = Math.max(...picked.map(clipEnd)) - start;
  const usedTracks = host.tracks.filter((t) => picked.some((c) => c.trackId === t.id));
  const trackIds = new Map(usedTracks.map((t) => [t.id, newId()]));
  const inner: Sequence = {
    id: newId(),
    name,
    width: host.width,
    height: host.height,
    fps: host.fps,
    tracks: usedTracks.map((t) => ({ ...t, id: trackIds.get(t.id)! })),
    clips: picked.map((c) => ({ ...c, trackId: trackIds.get(c.trackId)!, start: c.start - start })),
  };

  const remaining: Sequence = { ...host, clips: host.clips.filter((c) => !clipIds.includes(c.id)) };
  const home = usedTracks.find((t) => t.kind === 'video');
  const fits = home && findFreeStart(remaining, home.id, start, duration) === start;
  const extra = fits ? null : createTrack(remaining, 'video');
  const tracks = extra ? placeTrack(remaining.tracks, extra) : remaining.tracks;
  const clip = createClip({ type: 'sequence', sequenceId: inner.id }, (extra ?? home!).id, start, duration);
  const nextHost: Sequence = { ...remaining, tracks, clips: [...remaining.clips, clip] };

  const sequences = [...project.sequences.map((s) => (s.id === hostId ? nextHost : s)), inner];
  return { project: { ...project, sequences }, sequence: inner, clip };
}

export function createCamera(name: string): CameraProfile {
  return { id: newId(), name, exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, lut: null };
}

export function addCamera(project: Project, camera: CameraProfile): Project {
  return { ...project, cameras: [...project.cameras, camera] };
}

export function updateCamera(project: Project, id: string, patch: Partial<CameraProfile>): Project {
  return { ...project, cameras: project.cameras.map((c) => (c.id === id ? { ...c, ...patch } : c)) };
}

/** Removes a camera. Its files stay, without a camera. */
export function removeCamera(project: Project, id: string): Project {
  return {
    ...project,
    cameras: project.cameras.filter((c) => c.id !== id),
    assets: project.assets.map((a) => (a.cameraId === id ? { ...a, cameraId: null } : a)),
  };
}

export function addLut(project: Project, lut: Lut): Project {
  return { ...project, luts: [...project.luts, lut] };
}

export function updateLut(project: Project, id: string, patch: Partial<Pick<Lut, 'name'>>): Project {
  return { ...project, luts: project.luts.map((l) => (l.id === id ? { ...l, ...patch } : l)) };
}

/** Removes a colour table from the project and from whatever used it. */
export function removeLut(project: Project, id: string): Project {
  const without = {
    ...project,
    luts: project.luts.filter((l) => l.id !== id),
    cameras: project.cameras.map((c) => (c.lut === id ? { ...c, lut: null } : c)),
  };
  return mapClips(without, (clips) => clips.map((c) => (c.filter === id ? { ...c, filter: null } : c)));
}

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);

function normalizeStyle(raw: unknown, fallback: TextStyle): TextStyle {
  return isRecord(raw) ? { ...fallback, ...(raw as Partial<TextStyle>) } : fallback;
}

function normalizeSource(raw: Raw): ClipSource {
  const source = raw.source;
  if (!isRecord(source)) return { type: 'asset', assetId: String(raw.assetId ?? '') };
  if (source.type === 'text') {
    return { type: 'text', content: String(source.content ?? ''), style: source.style === null ? null : normalizeStyle(source.style, DEFAULT_TITLE_STYLE) };
  }
  return source as ClipSource;
}

function normalizeClip(raw: unknown): Clip {
  if (!isRecord(raw)) throw new ProjectFormatError('El archivo tiene un clip que no puedo leer.');
  const { assetId: _legacy, ...rest } = raw;
  const base = createClip(normalizeSource(raw), String(raw.trackId), Number(raw.start), Number(raw.duration));
  return { ...base, ...(rest as Partial<Clip>), source: base.source, props: { ...DEFAULT_PROPS, ...(isRecord(raw.props) ? raw.props : {}) } };
}

function normalizeTrack(raw: unknown): Track {
  if (!isRecord(raw)) throw new ProjectFormatError('El archivo tiene una pista que no puedo leer.');
  const track = { textStyle: null, ...raw } as Track;
  return track.kind === 'subtitle' ? { ...track, textStyle: normalizeStyle(raw.textStyle, DEFAULT_SUBTITLE_STYLE) } : track;
}

function normalizeSequence(raw: unknown): Sequence {
  if (!isRecord(raw) || !Array.isArray(raw.tracks) || !Array.isArray(raw.clips)) {
    throw new ProjectFormatError('El archivo tiene una secuencia que no puedo leer.');
  }
  return {
    id: String(raw.id ?? newId()),
    name: String(raw.name ?? 'Secuencia'),
    width: Number(raw.width),
    height: Number(raw.height),
    fps: Number(raw.fps),
    tracks: raw.tracks.map(normalizeTrack),
    clips: raw.clips.map(normalizeClip),
  };
}

/**
 * Turns a parsed project file into a project of the current version. Files of the first
 * version (one sequence, clips that only showed media) are converted on the way in.
 */
export function normalizeProject(data: unknown): Project {
  const wrong = new ProjectFormatError('El archivo no es un proyecto de Second Shot o es de una versión que no conozco.');
  if (!isRecord(data) || !Array.isArray(data.assets)) throw wrong;
  const sequences = data.version === 1 && isRecord(data.sequence)
    ? [normalizeSequence({ ...data.sequence, name: 'Secuencia 1', tracks: data.tracks, clips: data.clips })]
    : data.version === 2 && Array.isArray(data.sequences) ? data.sequences.map(normalizeSequence) : null;
  if (!sequences || sequences.length === 0) throw wrong;
  return {
    version: 2,
    name: String(data.name ?? 'Sin título'),
    assets: data.assets.map((a) => ({ ...(a as Asset), cameraId: (a as Asset).cameraId ?? null })),
    sequences,
    cameras: Array.isArray(data.cameras) ? (data.cameras as CameraProfile[]) : [],
    luts: Array.isArray(data.luts) ? (data.luts as Lut[]) : [],
  };
}

/** Finds a track of a sequence across the project (clips only know their track id). */
export function trackOf(project: Project, clip: Clip): Track | undefined {
  for (const sequence of project.sequences) {
    const track = findTrack(sequence, clip.trackId);
    if (track) return track;
  }
  return undefined;
}
