import { formatSrt, parseSrt, type Cue } from '../core/srt';
import { addCues, cuesOf, isSubtitle } from '../core/subtitles';
import { MIN_CLIP_DURATION, clipEnd, findTrack, removeClips, updateClip } from '../core/timeline';
import type { Clip, Sequence } from '../core/types';
import { locateClip, round, sequenceIn } from './describe';
import { CommandError, define, type Command, type CommandHost } from './registry';
import { bool, filePath, list, num, obj, str } from './schema';
import { changeSequence } from './sequences';

const SEQUENCE_ID = str('Id of the sequence. Leave it out for the one open on the timeline.');
const CUE = obj({
  start: num('When it appears, seconds of the timeline.', { min: 0 }),
  end: num('When it goes away, seconds of the timeline.', { min: 0 }),
  text: str('What it says. A line break splits it in two lines.', { minLength: 1 }),
}, ['start', 'end', 'text']);

const describeCue = (clip: Clip): Record<string, unknown> => ({
  clipId: clip.id,
  trackId: clip.trackId,
  start: round(clip.start),
  end: round(clipEnd(clip)),
  text: clip.source.type === 'text' ? clip.source.content : '',
});

const subtitlesOf = (sequence: Sequence): Clip[] => sequence.clips.filter(isSubtitle).sort((a, b) => a.start - b.start);

function checkCue(start: number, end: number): void {
  if (end - start < MIN_CLIP_DURATION - 1e-6) throw new CommandError(`A subtitle has to last at least ${MIN_CLIP_DURATION} s, and its end comes after its start.`);
}

function subtitleOf(host: CommandHost, clipId: string): { sequence: Sequence; clip: Clip } {
  const located = locateClip(host.store.project, clipId);
  if (!isSubtitle(located.clip)) throw new CommandError('That clip is not a subtitle. Titles and other clips are changed with clip_edit.');
  return located;
}

/** Puts subtitles on a sequence as one undo step. Returns the track they went to and the clips made. */
function putCues(host: CommandHost, sequenceId: string | undefined, cues: readonly Cue[], offset = 0, trackId?: string): unknown {
  const sequence = sequenceIn(host, sequenceId);
  if (trackId && findTrack(sequence, trackId)?.kind !== 'subtitle') throw new CommandError(`"${trackId}" is not a subtitle track of that sequence.`);
  cues.forEach((cue) => checkCue(cue.start, cue.end));
  const earliest = Math.min(...cues.map((cue) => cue.start + offset));
  if (earliest < 0) throw new CommandError(`With that offset the first subtitle would start ${round(-earliest)} s before the sequence does.`);
  const added = addCues(sequence, cues, offset, trackId);
  changeSequence(host, sequence.id, () => added.sequence);
  return { trackId: added.trackId, added: added.clips.length, subtitles: added.clips.map(describeCue) };
}

async function mustNotExist(host: CommandHost, path: string, overwrite: boolean | undefined): Promise<void> {
  if (!overwrite && (await host.fileSize(path)) !== null) throw new CommandError(`There is already a file at ${path}. Pass overwrite: true to replace it.`);
}

export const subtitleCommands: readonly Command[] = [
  define<{ sequenceId?: string }>({
    entity: 'subtitle',
    verb: 'list',
    description: 'The subtitles of a sequence in time order, with the clip and the track of each.',
    input: { sequenceId: SEQUENCE_ID },
    run: (host, args) => subtitlesOf(sequenceIn(host, args.sequenceId)).map(describeCue),
  }),
  define<{ cues: Cue[]; sequenceId?: string; trackId?: string }>({
    entity: 'subtitle',
    verb: 'add',
    description: 'Adds subtitles to a sequence. Without a track they go to a new subtitle track of their own.',
    input: { cues: list(CUE, 'The subtitles to add.', 1), sequenceId: SEQUENCE_ID, trackId: str('An existing subtitle track to put them on.') },
    required: ['cues'],
    run: (host, args) => putCues(host, args.sequenceId, args.cues, 0, args.trackId),
  }),
  define<{ clipId: string; text?: string; start?: number; end?: number }>({
    entity: 'subtitle',
    verb: 'edit',
    description: 'Changes what a subtitle says or when it is on screen. How subtitles look is set per track, with track_edit.',
    input: {
      clipId: str('Id of the subtitle (its clip).'),
      text: str('What it says.', { minLength: 1 }),
      start: num('When it appears, seconds of the timeline.', { min: 0 }),
      end: num('When it goes away, seconds of the timeline.', { min: 0 }),
    },
    required: ['clipId'],
    run: (host, args) => {
      const { sequence, clip } = subtitleOf(host, args.clipId);
      const start = args.start ?? clip.start;
      const end = args.end ?? clipEnd(clip);
      checkCue(start, end);
      const next: Clip = { ...clip, start, duration: end - start, source: { type: 'text', content: args.text ?? (clip.source.type === 'text' ? clip.source.content : ''), style: null } };
      changeSequence(host, sequence.id, (s) => updateClip(s, clip.id, () => next));
      return describeCue(next);
    },
  }),
  define<{ clipIds: string[] }>({
    entity: 'subtitle',
    verb: 'delete',
    description: 'Deletes subtitles from the sequence they are on.',
    input: { clipIds: list(str('Id of a subtitle (its clip).'), 'The subtitles to delete.', 1) },
    required: ['clipIds'],
    run: (host, args) => {
      const located = args.clipIds.map((id) => subtitleOf(host, id));
      host.store.commit((project) => ({
        ...project,
        sequences: project.sequences.map((s) => (located.some((l) => l.sequence.id === s.id) ? removeClips(s, args.clipIds) : s)),
      }));
      return { deleted: args.clipIds };
    },
  }),
  define<{ path: string; sequenceId?: string; offset?: number }>({
    entity: 'subtitle',
    verb: 'action',
    name: 'subtitle_import_srt',
    description: 'Reads a SubRip file (.srt) into a new subtitle track of a sequence.',
    input: { path: filePath('Absolute path of the .srt file.'), sequenceId: SEQUENCE_ID, offset: num('Seconds to shift every subtitle by. Default 0.') },
    required: ['path'],
    run: async (host, args) => {
      if ((await host.fileSize(args.path)) === null) throw new CommandError(`There is no file at ${args.path}.`);
      const cues = parseSrt(await host.readText(args.path));
      if (cues.length === 0) throw new CommandError('That file has no subtitles that can be read.');
      return putCues(host, args.sequenceId, cues, args.offset ?? 0);
    },
  }),
  define<{ path: string; sequenceId?: string; overwrite?: boolean }>({
    entity: 'subtitle',
    verb: 'action',
    name: 'subtitle_export_srt',
    description: 'Writes the subtitles of a sequence (those of its subtitle tracks that are not muted) to a SubRip file (.srt).',
    input: { path: filePath('Absolute path of the .srt file to write.'), sequenceId: SEQUENCE_ID, overwrite: bool('Replace the file if there is one already. Default false.') },
    required: ['path'],
    run: async (host, args) => {
      const cues = cuesOf(sequenceIn(host, args.sequenceId));
      if (cues.length === 0) throw new CommandError('That sequence has no subtitles to write.');
      if (!args.path.toLowerCase().endsWith('.srt')) throw new CommandError('The file name has to end in .srt.');
      await mustNotExist(host, args.path, args.overwrite);
      await host.writeText(args.path, formatSrt(cues));
      return { path: args.path, subtitles: cues.length };
    },
  }),
  define<{ sequenceId?: string; model?: string; language?: string }>({
    entity: 'subtitle',
    verb: 'action',
    name: 'subtitle_transcribe',
    description: 'Turns what is said in a sequence into subtitles on a new track, with the Whisper add-on. It runs on this machine and can take a while. '
      + 'It needs a speech model already installed: installing one is a download the user starts from the app (Subtítulos, Transcribir el audio).',
    input: {
      sequenceId: SEQUENCE_ID,
      model: str('Id of an installed model (tiny, base or small). Leave it out for the most accurate one installed.'),
      language: str('Two-letter code of the language spoken (es, en, pt…). Leave it out to let the model detect it from the first speech it hears; the answer says which one it used.', { pattern: '^[a-z]{2}$' }),
    },
    run: async (host, args) => {
      const sequence = sequenceIn(host, args.sequenceId);
      const installed = (await host.speechModels()).filter((m) => m.installed);
      const model = args.model ? installed.find((m) => m.id === args.model) : installed[installed.length - 1];
      if (!model) {
        throw new CommandError(`${args.model ? `The model "${args.model}" is not installed` : 'No speech model is installed'}. `
          + 'Ask the user to open Subtítulos, Transcribir el audio in the app and download one (66 to 512 MB, free, it runs on their Mac).');
      }
      const { cues, language } = await host.transcribe(sequence.id, model.id, args.language ?? null);
      if (cues.length === 0) throw new CommandError('Nothing that could be transcribed was heard in that sequence.');
      return { model: model.id, ...(language ? { language } : {}), ...(putCues(host, sequence.id, cues) as object) };
    },
  }),
];
