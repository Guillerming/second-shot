import { SHAPES, type Shape } from '../core/magic/brief';
import { MAX_FILES } from '../core/magic/footage';
import { addSequence, createSequence, findSequence, nestClips, removeSequence, updateSequence } from '../core/project';
import { DEFAULT_SUBTITLE_STYLE } from '../core/props';
import { addTrack, removeTrack, updateTrack } from '../core/timeline';
import type { Sequence, TextStyle, Track, TrackKind } from '../core/types';
import { describeClip, describeSequence, describeTrack, locateTrack, sequenceIn } from './describe';
import { CommandError, define, type Command, type CommandHost } from './registry';
import { bool, filePath, int, list, num, oneOf, str, type Schema } from './schema';
import { STYLE_PATCH } from './shared';

const SEQUENCE_ID = str('Id of the sequence. Leave it out for the one open on the timeline.');
const FORMAT: Record<string, Schema> = {
  name: str('Name shown on its tab.', { minLength: 1 }),
  width: int('Frame width in pixels. Even.', { min: 16, max: 7680 }),
  height: int('Frame height in pixels. Even.', { min: 16, max: 7680 }),
  fps: num('Frames per second.', { min: 1, max: 120 }),
};

interface FormatArgs { name?: string; width?: number; height?: number; fps?: number }

function checkFormat({ width, height }: FormatArgs): void {
  if ((width ?? 0) % 2 !== 0 || (height ?? 0) % 2 !== 0) throw new CommandError('Width and height must be even numbers: the video format needs it.');
}

/** Applies a change to one sequence as a single undo step. */
export function changeSequence(host: CommandHost, sequenceId: string, change: (sequence: Sequence) => Sequence): void {
  host.store.commit((project) => updateSequence(project, sequenceId, change));
}

export const sequenceCommands: readonly Command[] = [
  define({
    entity: 'sequence',
    verb: 'list',
    description: 'Lists the sequences of the project (timelines; one of them is open in the app).',
    run: (host) => host.store.project.sequences.map((s) => describeSequence(host, s)),
  }),
  define<{ sequenceId?: string }>({
    entity: 'sequence',
    verb: 'get',
    description: 'A sequence with its tracks (top to bottom: upper video tracks cover lower ones) and its clips in time order. Times are seconds.',
    input: { sequenceId: SEQUENCE_ID },
    run: (host, args) => {
      const sequence = sequenceIn(host, args.sequenceId);
      const { project } = host.store;
      return {
        ...describeSequence(host, sequence),
        tracks: sequence.tracks.map((t) => describeTrack(sequence, t, true)),
        clips: [...sequence.clips].sort((a, b) => a.start - b.start).map((c) => describeClip(project, c)),
      };
    },
  }),
  define<FormatArgs & { open?: boolean }>({
    entity: 'sequence',
    verb: 'add',
    description: 'Creates an empty sequence. Without a format it takes the one of the open sequence. It can then be nested in another one with clip_add.',
    input: { ...FORMAT, open: bool('Show it on the timeline once created. Default true.') },
    run: (host, args) => {
      checkFormat(args);
      const { width, height, fps } = host.store.sequence;
      const name = args.name ?? `Secuencia ${host.store.project.sequences.length + 1}`;
      const sequence = createSequence(name, { width: args.width ?? width, height: args.height ?? height, fps: args.fps ?? fps });
      host.store.commit((p) => addSequence(p, sequence));
      if (args.open ?? true) host.store.openSequence(sequence.id);
      return describeSequence(host, sequence);
    },
  }),
  define<FormatArgs & { sequenceId?: string }>({
    entity: 'sequence',
    verb: 'edit',
    description: 'Renames a sequence or changes its frame size or frame rate.',
    input: { sequenceId: SEQUENCE_ID, ...FORMAT },
    run: (host, args) => {
      checkFormat(args);
      const { sequenceId, ...patch } = args;
      const { id } = sequenceIn(host, sequenceId);
      changeSequence(host, id, (s) => ({ ...s, ...patch }));
      return describeSequence(host, sequenceIn(host, id));
    },
  }),
  define<{ sequenceId: string }>({
    entity: 'sequence',
    verb: 'delete',
    description: 'Deletes a sequence and every clip that showed it inside other sequences. A project always keeps one sequence.',
    input: { sequenceId: str('Id of the sequence to delete.') },
    required: ['sequenceId'],
    run: (host, args) => {
      const { id } = sequenceIn(host, args.sequenceId);
      if (host.store.project.sequences.length <= 1) throw new CommandError('A project needs at least one sequence: this one cannot be deleted.');
      host.store.commit((p) => removeSequence(p, id));
      return { deleted: id };
    },
  }),
  define<{ sequenceId: string }>({
    entity: 'sequence',
    verb: 'action',
    name: 'sequence_open',
    description: 'Shows a sequence on the timeline and in the monitor of the app.',
    input: { sequenceId: str('Id of the sequence to open.') },
    required: ['sequenceId'],
    run: (host, args) => {
      const { id } = sequenceIn(host, args.sequenceId);
      host.store.openSequence(id);
      return describeSequence(host, sequenceIn(host, id));
    },
  }),
  define<{ clipIds: string[]; name?: string }>({
    entity: 'sequence',
    verb: 'action',
    name: 'sequence_nest',
    description: 'Precomposes: moves clips of one sequence into a new sequence of their own and leaves a single clip in their place that shows it.',
    input: {
      clipIds: list(str('Clip id.'), 'The clips to move. All from the same sequence.', 1),
      name: str('Name of the new sequence.', { minLength: 1 }),
    },
    required: ['clipIds'],
    run: (host, args) => {
      const { project } = host.store;
      const home = project.sequences.find((s) => s.clips.some((c) => c.id === args.clipIds[0]));
      if (!home) throw new CommandError(`There is no clip with id "${args.clipIds[0]}".`);
      const stray = args.clipIds.find((id) => !home.clips.some((c) => c.id === id));
      if (stray) throw new CommandError(`Clip "${stray}" is not in the same sequence as the others.`);
      const nested = nestClips(project, home.id, args.clipIds, args.name ?? `Anidada ${project.sequences.length}`);
      if (!nested) throw new CommandError('Those clips could not be nested.');
      host.store.commit(() => nested.project);
      return { sequence: describeSequence(host, nested.sequence), clip: describeClip(host.store.project, nested.clip) };
    },
  }),
  define<{ paths: string[]; idea: string; shapes?: Shape[]; maxSeconds?: number; subtitles?: boolean }>({
    entity: 'sequence',
    verb: 'action',
    name: 'sequence_magic_edit',
    description: 'Magic Edit: looks at files, transcribes what is said in them, and edits them into a new sequence for each frame shape: which sentences or shots go in, in what order, and where a 360 file looks. Adds the files to the project and opens the result, all in one undo step. Takes from seconds to minutes. Sends instructions, file names, metadata, transcripts and sampled frames to the selected provider (Claude or ChatGPT). Audio and video stay local. Check magic_settings_get first. For full control, edit with the other tools instead.',
    input: {
      paths: list(filePath('A video, audio or image file.'), 'The files to work with. At least one must be a video or an image; an audio file can be the music or a narration.', 1),
      idea: str('What the video should be, in plain words: what it is about, where it is going, its tone, how long.', { minLength: 1 }),
      shapes: list(oneOf([...SHAPES], 'A frame shape.'), 'One sequence is made for each. Left out, the idea decides.', 1),
      maxSeconds: num('Longest it may be, seconds.', { min: 1 }),
      subtitles: bool('Whether to add what is said as subtitles.'),
    },
    required: ['paths', 'idea'],
    run: async (host, args) => {
      if (args.paths.length > MAX_FILES) throw new CommandError(`At most ${MAX_FILES} files.`);
      const { sequenceIds, missing } = await host.magicEdit({
        paths: args.paths, idea: args.idea, shapes: args.shapes ? [...new Set(args.shapes)] : null, maxSeconds: args.maxSeconds ?? null, subtitles: args.subtitles ?? null,
      });
      return { sequences: sequenceIds.map((id) => describeSequence(host, findSequence(host.store.project, id)!)), notDone: missing || null };
    },
  }),
];

export const trackCommands: readonly Command[] = [
  define<{ kind: TrackKind; sequenceId?: string }>({
    entity: 'track',
    verb: 'add',
    description: 'Adds a track to a sequence. Subtitle tracks go to the top, video tracks above the other video tracks, audio tracks to the bottom.',
    input: { kind: oneOf(['video', 'audio', 'subtitle'], 'What the track holds.'), sequenceId: SEQUENCE_ID },
    required: ['kind'],
    run: (host, args) => {
      const before = sequenceIn(host, args.sequenceId);
      changeSequence(host, before.id, (s) => addTrack(s, args.kind));
      const after = sequenceIn(host, before.id);
      return describeTrack(after, after.tracks.find((t) => !before.tracks.includes(t))!, true);
    },
  }),
  define<{ trackId: string; name?: string; muted?: boolean; textStyle?: Partial<TextStyle> }>({
    entity: 'track',
    verb: 'edit',
    description: 'Renames a track, hides or silences it (muted), or changes how every subtitle on a subtitle track is drawn.',
    input: {
      trackId: str('Id of the track.'),
      name: str('Short name shown in the timeline.', { minLength: 1 }),
      muted: bool('A muted video or subtitle track is not drawn; a muted audio track is not heard.'),
      textStyle: STYLE_PATCH,
    },
    required: ['trackId'],
    run: (host, args) => {
      const { sequence, track } = locateTrack(host.store.project, args.trackId);
      if (args.textStyle && track.kind !== 'subtitle') throw new CommandError('Only subtitle tracks have a text style. For a title, edit the style of its clip.');
      const patch: Partial<Track> = {
        ...(args.name === undefined ? {} : { name: args.name }),
        ...(args.muted === undefined ? {} : { muted: args.muted }),
        ...(args.textStyle ? { textStyle: { ...(track.textStyle ?? DEFAULT_SUBTITLE_STYLE), ...args.textStyle } } : {}),
      };
      changeSequence(host, sequence.id, (s) => updateTrack(s, track.id, patch));
      const after = findSequence(host.store.project, sequence.id)!;
      return describeTrack(after, after.tracks.find((t) => t.id === track.id)!, true);
    },
  }),
  define<{ trackId: string }>({
    entity: 'track',
    verb: 'delete',
    description: 'Deletes a track and the clips on it.',
    input: { trackId: str('Id of the track.') },
    required: ['trackId'],
    run: (host, args) => {
      const { sequence, track } = locateTrack(host.store.project, args.trackId);
      changeSequence(host, sequence.id, (s) => removeTrack(s, track.id));
      return { deleted: track.id, clipsRemoved: sequence.clips.filter((c) => c.trackId === track.id).length };
    },
  }),
];
