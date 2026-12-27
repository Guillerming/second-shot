import { clipKind, clipLabel, findSequence } from '../core/project';
import { DEFAULT_PROPS } from '../core/props';
import { clipEnd, findClip, findTrack, sequenceDuration, timelineTime } from '../core/timeline';
import { PROP_NAMES, type Asset, type Clip, type Project, type PropName, type Sequence, type Track } from '../core/types';
import { CommandError, type CommandHost } from './registry';

/** Times and sizes go out rounded to the millisecond: enough to edit with, and easier to read. */
export const round = (value: number): number => Math.round(value * 1000) / 1000;

/** Timeline time of a moment of a clip's source. */
const shownAt = (clip: Clip, sourceTime: number): number => round(timelineTime(clip, sourceTime));

export function sequenceIn(host: CommandHost, id?: string): Sequence {
  if (!id) return host.store.sequence;
  const found = findSequence(host.store.project, id);
  if (!found) throw new CommandError(`There is no sequence with id "${id}". Use sequence_list to see the ones there are.`);
  return found;
}

export function locateClip(project: Project, clipId: string): { sequence: Sequence; clip: Clip } {
  for (const sequence of project.sequences) {
    const clip = findClip(sequence, clipId);
    if (clip) return { sequence, clip };
  }
  throw new CommandError(`There is no clip with id "${clipId}". Use sequence_get to see the clips of a sequence.`);
}

export function locateTrack(project: Project, trackId: string): { sequence: Sequence; track: Track } {
  for (const sequence of project.sequences) {
    const track = findTrack(sequence, trackId);
    if (track) return { sequence, track };
  }
  throw new CommandError(`There is no track with id "${trackId}". Use sequence_get to see the tracks of a sequence.`);
}

export function describeSequence(host: CommandHost, sequence: Sequence): Record<string, unknown> {
  return {
    id: sequence.id,
    name: sequence.name,
    width: sequence.width,
    height: sequence.height,
    fps: sequence.fps,
    duration: round(sequenceDuration(sequence)),
    tracks: sequence.tracks.length,
    clips: sequence.clips.length,
    open: host.store.sequence.id === sequence.id,
  };
}

export function describeTrack(sequence: Sequence, track: Track, full = false): Record<string, unknown> {
  return {
    id: track.id,
    kind: track.kind,
    name: track.name,
    muted: track.muted,
    clips: sequence.clips.filter((c) => c.trackId === track.id).length,
    ...(full && track.textStyle ? { textStyle: track.textStyle } : {}),
  };
}

function sourceOf(clip: Clip): Record<string, unknown> {
  const { source } = clip;
  if (source.type === 'asset') return { assetId: source.assetId };
  if (source.type === 'sequence') return { sequenceId: source.sequenceId };
  if (source.type === 'text') return { text: source.content };
  return {};
}

const changedProps = (clip: Clip): Partial<Record<PropName, number>> =>
  Object.fromEntries(PROP_NAMES.filter((p) => clip.props[p] !== DEFAULT_PROPS[p]).map((p) => [p, clip.props[p]]));

/** A clip in a few fields: what it is, where it sits and what has been changed on it. */
export function describeClip(project: Project, clip: Clip): Record<string, unknown> {
  const animated = Object.keys(clip.keyframes);
  return {
    id: clip.id,
    trackId: clip.trackId,
    kind: clipKind(project, clip),
    label: clipLabel(project, clip),
    ...sourceOf(clip),
    start: round(clip.start),
    end: round(clipEnd(clip)),
    in: round(clip.in),
    ...(clip.speed !== 1 ? { speed: clip.speed } : {}),
    ...(Object.keys(changedProps(clip)).length > 0 ? { props: changedProps(clip) } : {}),
    ...(animated.length > 0 ? { animated } : {}),
    ...(clip.masks.length > 0 ? { masks: clip.masks.length } : {}),
    ...(clip.filter ? { filter: clip.filter } : {}),
    ...(clip.blend !== 'normal' ? { blend: clip.blend } : {}),
    ...(clip.muted ? { muted: true } : {}),
  };
}

/** A clip with everything it holds. Keyframe times are timeline seconds. */
export function describeClipFully(project: Project, sequence: Sequence, clip: Clip): Record<string, unknown> {
  const { source } = clip;
  return {
    id: clip.id,
    sequenceId: sequence.id,
    trackId: clip.trackId,
    kind: clipKind(project, clip),
    label: clipLabel(project, clip),
    ...sourceOf(clip),
    ...(source.type === 'text' && source.style ? { style: source.style } : {}),
    start: round(clip.start),
    end: round(clipEnd(clip)),
    duration: round(clip.duration),
    in: round(clip.in),
    speed: clip.speed,
    lens: clip.lens,
    blend: clip.blend,
    filter: clip.filter,
    props: clip.props,
    keyframes: Object.fromEntries(Object.entries(clip.keyframes).map(([prop, frames]) =>
      [prop, (frames ?? []).map((k) => ({ time: shownAt(clip, k.t), value: k.v }))])),
    masks: clip.masks,
    masksFollow: clip.masksFollow,
    volume: clip.volume,
    muted: clip.muted,
    fadeIn: clip.fadeIn,
    fadeOut: clip.fadeOut,
  };
}

export function describeAsset(host: CommandHost, asset: Asset): Record<string, unknown> {
  const picture = asset.kind !== 'audio';
  return {
    id: asset.id,
    name: asset.name,
    path: asset.path,
    kind: asset.kind,
    online: host.isOnline(asset.id),
    ...(asset.kind !== 'image' ? { duration: round(asset.duration), hasAudio: asset.hasAudio } : {}),
    ...(picture ? { width: asset.width, height: asset.height, projection: asset.projection } : {}),
    ...(asset.kind === 'video' ? { fps: round(asset.fps), codec: asset.codec } : {}),
    ...(asset.projection === 'dualfisheye' ? { lensFov: asset.lensFov, lensSwap: asset.lensSwap } : {}),
    cameraId: asset.cameraId,
  };
}
