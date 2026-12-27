import { FILTERS } from '../core/color';
import { isAnimated } from '../core/keyframes';
import { canNest, findAsset, findSequence, placeSource, takesSpeed, trackKindFor } from '../core/project';
import { DEFAULT_TITLE_STYLE, clampProp } from '../core/props';
import {
  MAX_SPEED, MIN_CLIP_DURATION, MIN_SPEED, findClip, findFreeStart, findTrack, moveClip, removeClips, setClipSpeed, sourceSpan, splitAt, updateClip,
} from '../core/timeline';
import type { BlendMode, Clip, ClipSource, Lens, Project, PropName, Sequence, TextStyle } from '../core/types';
import { describeClip, describeClipFully, locateClip, round, sequenceIn } from './describe';
import { CommandError, define, type Command, type CommandHost } from './registry';
import { anyOf, bool, list, num, obj, oneOf, orNull, str } from './schema';
import { changeSequence } from './sequences';
import { BLEND, PROPS_PATCH, STYLE_PATCH } from './shared';

const EPSILON = 1e-6;
const CLIP_ID = str('Id of the clip.');

type SourceArgs =
  | { type: 'asset'; assetId: string }
  | { type: 'title'; text: string; style?: Partial<TextStyle> }
  | { type: 'subtitle'; text: string }
  | { type: 'adjustment' }
  | { type: 'sequence'; sequenceId: string };

const SOURCE = anyOf([
  obj({ type: oneOf(['asset'], 'A file of the library: video, audio or image.'), assetId: str('Id of the asset.') }, ['type', 'assetId']),
  obj({ type: oneOf(['title'], 'Text drawn on the picture.'), text: str('What it says. Line breaks are kept.'), style: STYLE_PATCH }, ['type', 'text']),
  obj({ type: oneOf(['subtitle'], 'A subtitle, drawn with the style of its track.'), text: str('What it says.') }, ['type', 'text']),
  obj({ type: oneOf(['adjustment'], 'An adjustment layer: shows nothing of its own and regrades everything under it.') }, ['type']),
  obj({ type: oneOf(['sequence'], 'Another sequence, nested.'), sequenceId: str('Id of the sequence to nest.') }, ['type', 'sequenceId']),
], 'What the clip shows.');

function toSource(source: SourceArgs): ClipSource {
  if (source.type === 'title') return { type: 'text', content: source.text, style: { ...DEFAULT_TITLE_STYLE, ...source.style } };
  if (source.type === 'subtitle') return { type: 'text', content: source.text, style: null };
  return source;
}

/** Seconds of media behind a source. Infinity for what lasts as long as its clip. */
function mediaLength(project: Project, source: ClipSource): number {
  if (source.type !== 'asset') return Infinity;
  const asset = findAsset(project, source.assetId);
  return asset && asset.kind !== 'image' ? asset.duration : Infinity;
}

function checkSpan(project: Project, source: ClipSource, from: number, duration: number, speed = 1): void {
  if (duration < MIN_CLIP_DURATION - EPSILON) throw new CommandError(`A clip cannot be shorter than ${MIN_CLIP_DURATION} s.`);
  const length = mediaLength(project, source);
  if (from + duration * speed > length + EPSILON) {
    const atSpeed = speed === 1 ? '' : ` at ${speed}x speed (${round(duration * speed)} s of source)`;
    throw new CommandError(`The source is ${round(length)} s long: it cannot give ${round(duration)} s${atSpeed} starting at ${round(from)} s.`);
  }
}

function checkFilter(project: Project, filter: string | null): void {
  if (filter === null || FILTERS.some((f) => f.id === filter) || project.luts.some((l) => l.id === filter)) return;
  throw new CommandError(`"${filter}" is neither a built-in filter nor a LUT of the project. reference_get lists the filters; project_get the LUTs.`);
}

interface AddArgs { source: SourceArgs; sequenceId?: string; trackId?: string; start?: number; in?: number; duration?: number }

function addClip(host: CommandHost, args: AddArgs): unknown {
  const { project } = host.store;
  const sequence = sequenceIn(host, args.sequenceId);
  const source = toSource(args.source);
  const kind = trackKindFor(project, source);
  if (!kind) throw new CommandError('That asset is not in the project. Use asset_list to see the ones there are.');
  if (source.type === 'sequence') {
    if (!findSequence(project, source.sequenceId)) throw new CommandError(`There is no sequence with id "${source.sequenceId}".`);
    if (!canNest(project, sequence.id, source.sequenceId)) throw new CommandError('A sequence cannot be placed inside itself, directly or through another one.');
  }
  if (args.trackId) {
    const track = findTrack(sequence, args.trackId);
    if (!track) throw new CommandError(`Track "${args.trackId}" is not in that sequence.`);
    if (track.kind !== kind) throw new CommandError(`That goes on a ${kind} track, and "${track.name}" is a ${track.kind} track.`);
  }
  const from = args.in ?? 0;
  const length = mediaLength(project, source);
  const duration = args.duration ?? (Number.isFinite(length) ? length - from : undefined);
  if (duration !== undefined) checkSpan(project, source, from, duration);
  const placed = placeSource(project, sequence, source, { trackId: args.trackId, time: args.start, duration, playhead: host.time() });
  if (!placed) throw new CommandError('That could not be placed on the sequence.');
  const clip: Clip = { ...placed.clip, in: from };
  changeSequence(host, sequence.id, () => updateClip(placed.sequence, clip.id, () => clip));
  const moved = args.start !== undefined && Math.abs(clip.start - args.start) > EPSILON;
  return {
    ...describeClip(host.store.project, clip),
    ...(moved ? { note: `Placed at ${round(clip.start)} s: the spot asked for was taken on that track.` } : {}),
  };
}

interface EditArgs {
  clipId: string; trackId?: string; start?: number; in?: number; duration?: number; speed?: number; text?: string; style?: Partial<TextStyle>;
  props?: Partial<Record<PropName, number>>; lens?: Lens; blend?: BlendMode; filter?: string | null; masksFollow?: boolean;
  volume?: number; muted?: boolean; fadeIn?: number; fadeOut?: number;
}

/** The fields of a clip that are copied over as they come. */
const PLAIN_FIELDS = ['lens', 'blend', 'filter', 'masksFollow', 'volume', 'muted', 'fadeIn', 'fadeOut'] as const;

function editContent(project: Project, clip: Clip, args: EditArgs): Clip {
  let next: Clip = { ...clip, ...Object.fromEntries(PLAIN_FIELDS.filter((key) => args[key] !== undefined).map((key) => [key, args[key]])) };
  if (args.filter !== undefined) checkFilter(project, args.filter);
  if (args.text !== undefined || args.style) {
    if (next.source.type !== 'text') throw new CommandError('Only titles and subtitles have text.');
    if (args.style && next.source.style === null) throw new CommandError('A subtitle takes its style from its track: use track_edit with textStyle.');
    const style = next.source.style ? { ...next.source.style, ...args.style } : null;
    next = { ...next, source: { type: 'text', content: args.text ?? next.source.content, style } };
  }
  for (const [name, value] of Object.entries(args.props ?? {}) as [PropName, number][]) {
    if (isAnimated(next, name)) throw new CommandError(`"${name}" is animated on this clip: change it with keyframe_add or keyframe_edit, or stop the animation with keyframe_delete.`);
    next = { ...next, props: { ...next.props, [name]: clampProp(name, value) } };
  }
  if (args.speed !== undefined && args.speed !== next.speed && !takesSpeed(project, next)) {
    throw new CommandError('Only video, audio and nested sequences have a speed: a still, a title or an adjustment layer lasts as long as its clip.');
  }
  // With a length given too, the speed is taken as it comes; alone, it is set later, where the clip is resized to match.
  if (args.speed !== undefined && args.duration !== undefined) next = { ...next, speed: args.speed };
  if (args.in !== undefined || args.duration !== undefined) {
    next = { ...next, in: args.in ?? next.in, duration: args.duration ?? next.duration };
    checkSpan(project, next.source, next.in, next.duration, next.speed);
  }
  return next;
}

function editClip(host: CommandHost, args: EditArgs): unknown {
  const { project } = host.store;
  const { sequence, clip } = locateClip(project, args.clipId);
  const edited = editContent(project, clip, args);
  let next = updateClip(sequence, clip.id, () => edited);
  const respeeds = args.speed !== undefined && args.duration === undefined;
  const span = sourceSpan(edited);
  const trackId = args.trackId ?? clip.trackId;
  const start = args.start ?? clip.start;
  const target = findTrack(sequence, trackId);
  if (!target) throw new CommandError(`Track "${trackId}" is not in the sequence of that clip.`);
  if (target.kind !== findTrack(sequence, clip.trackId)?.kind) throw new CommandError(`A clip can only move to a track of its own kind, and "${target.name}" is a ${target.kind} track.`);
  const relocated = args.trackId !== undefined || args.start !== undefined;
  const respeed = (s: Sequence): Sequence => (respeeds ? setClipSpeed(s, clip.id, args.speed!) : s);
  const move = (s: Sequence): Sequence => (relocated ? moveClip(s, clip.id, trackId, start) : s);
  // A clip that gets shorter changes speed before it moves, and one that gets longer after:
  // either way its room is measured against the neighbours it ends up with.
  next = respeeds && args.speed! >= edited.speed ? move(respeed(next)) : respeed(move(next));
  if (relocated) {
    // Already placed.
  } else if (args.duration !== undefined && findFreeStart(next, trackId, start, edited.duration, clip.id) !== start) {
    throw new CommandError('With that length the clip would run into the next one on its track. Shorten it, or move one of the two.');
  }
  changeSequence(host, sequence.id, () => next);
  const result = findClip(next, clip.id)!;
  const moved = relocated && Math.abs(result.start - start) > EPSILON;
  const notes = [
    ...(moved ? [`Placed at ${round(result.start)} s: the spot asked for was taken on that track.`] : []),
    ...(respeeds && result.speed !== args.speed ? [`Speed set to ${round(result.speed)}x: the closest the clip can take.`] : []),
    ...(respeeds && sourceSpan(result) < span - EPSILON
      ? [`It stops at the next clip on its track, so it plays ${round(sourceSpan(result))} s of source instead of ${round(span)} s. Move that clip to make room and lengthen this one.`]
      : []),
  ];
  return { ...describeClipFully(host.store.project, next, result), ...(notes.length > 0 ? { note: notes.join(' ') } : {}) };
}

export const clipCommands: readonly Command[] = [
  define<{ clipId: string }>({
    entity: 'clip',
    verb: 'get',
    description: 'Everything about one clip: its properties, keyframes (in timeline seconds), masks, sound and text.',
    input: { clipId: CLIP_ID },
    required: ['clipId'],
    run: (host, args) => {
      const { sequence, clip } = locateClip(host.store.project, args.clipId);
      return describeClipFully(host.store.project, sequence, clip);
    },
  }),
  define<AddArgs>({
    entity: 'clip',
    verb: 'add',
    description: 'Puts a clip on a sequence: a file of the library, a title, a subtitle, an adjustment layer or another sequence. '
      + 'Without a start, media goes after the last clip of its track and the rest at the playhead. A track of the right kind is created when there is none.',
    input: {
      source: SOURCE,
      sequenceId: str('Id of the sequence. Leave it out for the one open on the timeline.'),
      trackId: str('Track to put it on. It must be of the right kind (audio files on audio tracks, subtitles on subtitle tracks, the rest on video tracks).'),
      start: num('Where it starts on the timeline, seconds. If that spot is taken it goes to the closest free one.', { min: 0 }),
      in: num('First second of the source to use. Default 0.', { min: 0 }),
      duration: num('How long it lasts, seconds. Default: the whole file, or a few seconds for what has no length of its own.', { min: MIN_CLIP_DURATION }),
    },
    required: ['source'],
    run: addClip,
  }),
  define<EditArgs>({
    entity: 'clip',
    verb: 'edit',
    description: 'Changes a clip: where it is (trackId, start), which part of its source it uses (in, duration), how fast it runs (speed), its text, its look (props, lens, blend, filter) or its sound. '
      + 'Only the fields given change. Animated properties are changed with the keyframe commands.',
    input: {
      clipId: CLIP_ID,
      trackId: str('Move it to this track, of the same kind as its own.'),
      start: num('Move it to this second of the timeline. If the spot is taken it goes to the closest free one.', { min: 0 }),
      in: num('First second of the source to use.', { min: 0 }),
      duration: num('How long it lasts on the timeline, seconds.', { min: MIN_CLIP_DURATION }),
      speed: num('How fast the source runs: 1 as shot, 2 twice as fast, 0.5 at half speed. Picture and sound alike; the sound gets higher or lower with it, as tape does. '
        + 'Given without duration, the clip keeps the stretch of source it shows and gets shorter or longer to fit it, stopping at the next clip on its track. '
        + 'Only for video, audio and nested sequences.', { min: MIN_SPEED, max: MAX_SPEED }),
      text: str('Titles and subtitles: what it says.'),
      style: STYLE_PATCH,
      props: PROPS_PATCH,
      lens: oneOf(['rect', 'stereo'], '360 clips: rect is a normal lens; stereo is the "little planet" lens, for very wide views.'),
      blend: BLEND,
      filter: orNull(str('Id of a built-in filter or of a LUT of the project. null removes it.')),
      masksFollow: bool('Whether its masks move, scale and turn with the clip instead of staying put on the frame.'),
      volume: num('Gain: 1 leaves the sound as it is, 0 silences it.', { min: 0, max: 2 }),
      muted: bool('Silences the clip.'),
      fadeIn: num('Seconds the picture and the sound take to come in.', { min: 0 }),
      fadeOut: num('Seconds they take to go out.', { min: 0 }),
    },
    required: ['clipId'],
    run: editClip,
  }),
  define<{ clipIds: string[]; ripple?: boolean }>({
    entity: 'clip',
    verb: 'delete',
    description: 'Deletes clips. With ripple, the later clips of each track slide left to close the gap.',
    input: { clipIds: list(CLIP_ID, 'The clips to delete.', 1), ripple: bool('Close the gaps they leave. Default false.') },
    required: ['clipIds'],
    run: (host, args) => {
      const located = args.clipIds.map((id) => locateClip(host.store.project, id));
      host.store.commit((project) => ({
        ...project,
        sequences: project.sequences.map((s) => (located.some((l) => l.sequence.id === s.id) ? removeClips(s, args.clipIds, args.ripple ?? false) : s)),
      }));
      return { deleted: args.clipIds };
    },
  }),
  define<{ time: number; clipIds?: string[]; sequenceId?: string }>({
    entity: 'clip',
    verb: 'action',
    name: 'clip_split',
    description: 'Cuts clips in two at a moment of the timeline: the ones given, or every clip under that moment.',
    input: {
      time: num('Where to cut, seconds of the timeline.', { min: 0 }),
      clipIds: list(CLIP_ID, 'The clips to cut. Leave it out to cut every clip under that moment.'),
      sequenceId: str('Id of the sequence. Leave it out for the one open on the timeline.'),
    },
    required: ['time'],
    run: (host, args) => {
      const before = sequenceIn(host, args.sequenceId);
      changeSequence(host, before.id, (s) => splitAt(s, args.time, args.clipIds ?? []));
      const after = sequenceIn(host, before.id);
      const created = after.clips.filter((c) => !before.clips.some((b) => b.id === c.id));
      if (created.length === 0) throw new CommandError('Nothing was cut: no clip is under that moment, or the cut would leave a piece too short.');
      return { created: created.map((c) => describeClip(host.store.project, c)) };
    },
  }),
];
