import { FILTERS } from '../core/color';
import { SEQUENCE_PRESETS } from '../core/project';
import { DEFAULT_SUBTITLE_STYLE, DEFAULT_TITLE_STYLE, PROPS } from '../core/props';
import { showsSubtitles } from '../core/subtitles';
import { sequenceDuration } from '../core/timeline';
import { BLEND_MODES, PROP_NAMES } from '../core/types';
import { describeSequence, round, sequenceIn } from './describe';
import { CommandError, define, type Command, type CommandHost } from './registry';
import { bool, filePath, num, str } from './schema';

const PROJECT_EXTENSION = '.secondshot';

function describeProject(host: CommandHost): Record<string, unknown> {
  const { store } = host;
  const { project } = store;
  return {
    name: host.projectName(),
    path: host.projectPath(),
    playhead: round(host.time()),
    sequences: project.sequences.map((s) => describeSequence(host, s)),
    assets: project.assets.length,
    cameras: project.cameras,
    luts: project.luts,
    canUndo: store.canUndo,
    canRedo: store.canRedo,
  };
}

async function mustNotExist(host: CommandHost, path: string, overwrite: boolean | undefined): Promise<void> {
  if (!overwrite && (await host.fileSize(path)) !== null) throw new CommandError(`There is already a file at ${path}. Pass overwrite: true to replace it.`);
}

export const projectCommands: readonly Command[] = [
  define({
    entity: 'project',
    verb: 'get',
    description: 'Start here. The project open in Second Shot: its file, its sequences, its cameras and colour tables, how many files the library has and where the playhead is. '
      + 'Every change made through these commands shows in the app at once and is one step of its undo history.',
    run: describeProject,
  }),
  define({
    entity: 'reference',
    verb: 'get',
    description: 'What the editor understands: every clip property with its range and what it does, blend modes, built-in filters, sequence formats, default text styles and the units used. Read it once before editing.',
    run: () => ({
      units: {
        time: 'Seconds. Positions on the timeline count from the start of the sequence.',
        position: 'x and y of a clip are a percentage of the frame, 0 is centred. Masks use fractions of the frame, 0,0 is the top left corner.',
        view360: 'yaw, pitch, roll and fov point the virtual camera inside a 360 clip. Animating them with keyframes is how a 360 shot is reframed.',
      },
      props: PROP_NAMES.map((name) => ({ name, label: PROPS[name].label, group: PROPS[name].group, min: PROPS[name].min, max: PROPS[name].max, default: PROPS[name].def, unit: PROPS[name].unit })),
      blendModes: BLEND_MODES,
      lenses: ['rect', 'stereo'],
      projections: ['flat', 'equirect', 'dualfisheye'],
      filters: FILTERS.map((f) => ({ id: f.id, name: f.name })),
      sequenceFormats: SEQUENCE_PRESETS,
      titleStyle: DEFAULT_TITLE_STYLE,
      subtitleStyle: DEFAULT_SUBTITLE_STYLE,
    }),
  }),
  define<{ path?: string; overwrite?: boolean }>({
    entity: 'project',
    verb: 'action',
    name: 'project_save',
    description: 'Saves the project. A project that already has a file saves itself after every change, so this is for giving it a file (path) or a copy under another name.',
    input: { path: filePath(`Absolute path of the ${PROJECT_EXTENSION} file to write.`), overwrite: bool('Replace the file if there is one already. Default false.') },
    run: async (host, args) => {
      if (!args.path && !host.projectPath()) throw new CommandError(`This project has no file yet: pass the path of the ${PROJECT_EXTENSION} file to save it to.`);
      if (args.path && !args.path.endsWith(PROJECT_EXTENSION)) throw new CommandError(`The file name has to end in ${PROJECT_EXTENSION}.`);
      if (args.path && args.path !== host.projectPath()) await mustNotExist(host, args.path, args.overwrite);
      if (!(await host.saveProject(args.path))) throw new CommandError('The project could not be written there.');
      return { path: host.projectPath() };
    },
  }),
  define<{ path: string }>({
    entity: 'project',
    verb: 'action',
    name: 'project_open',
    description: 'Opens another project in place of the current one. If the current one has unsaved work with no file, the app asks the user what to do with it first.',
    input: { path: filePath(`Absolute path of a ${PROJECT_EXTENSION} file.`) },
    required: ['path'],
    run: async (host, args) => {
      if ((await host.fileSize(args.path)) === null) throw new CommandError(`There is no file at ${args.path}.`);
      if (!(await host.openProject(args.path))) throw new CommandError('That project was not opened: it could not be read, or the user chose to stay on the current one.');
      return describeProject(host);
    },
  }),
  define({
    entity: 'project',
    verb: 'action',
    name: 'project_undo',
    description: 'Undoes the last change to the project, whoever made it.',
    run: (host) => {
      if (!host.store.canUndo) throw new CommandError('There is nothing to undo.');
      host.store.undo();
      return describeProject(host);
    },
  }),
  define({
    entity: 'project',
    verb: 'action',
    name: 'project_redo',
    description: 'Redoes the change that was last undone.',
    run: (host) => {
      if (!host.store.canRedo) throw new CommandError('There is nothing to redo.');
      host.store.redo();
      return describeProject(host);
    },
  }),
  define<{ time: number }>({
    entity: 'playhead',
    verb: 'action',
    name: 'playhead_seek',
    description: 'Moves the playhead of the app, so the user sees that moment in the monitor.',
    input: { time: num('Seconds of the timeline.', { min: 0 }) },
    required: ['time'],
    run: (host, args) => {
      host.seek(args.time);
      return { playhead: round(host.time()) };
    },
  }),
  define<{ path: string; sequenceId?: string; megabits?: number; subtitles?: boolean; overwrite?: boolean }>({
    entity: 'video',
    verb: 'action',
    name: 'video_export',
    description: 'Renders a sequence to an MP4 file (H.264 + AAC). It takes a while: the answer comes when the file is complete.',
    input: {
      path: filePath('Absolute path of the .mp4 file to write.'),
      sequenceId: str('Id of the sequence. Leave it out for the one open on the timeline.'),
      megabits: num('Video bitrate in megabits per second. Leave it out for the one suggested for the frame size.', { min: 0.5, max: 200 }),
      subtitles: bool('Draw the subtitles on the picture. Default true when the sequence has any.'),
      overwrite: bool('Replace the file if there is one already. Default false.'),
    },
    required: ['path'],
    run: async (host, args) => {
      const sequence = sequenceIn(host, args.sequenceId);
      if (sequenceDuration(sequence) <= 0) throw new CommandError('That sequence is empty: there is nothing to export.');
      if (!args.path.toLowerCase().endsWith('.mp4')) throw new CommandError('The file name has to end in .mp4.');
      await mustNotExist(host, args.path, args.overwrite);
      const subtitles = (args.subtitles ?? true) && showsSubtitles(host.store.project, sequence);
      const done = await host.exportVideo({ sequenceId: sequence.id, path: args.path, megabits: args.megabits ?? null, subtitles });
      return { path: args.path, duration: round(sequenceDuration(sequence)), subtitles, bytes: done.bytes, tookSeconds: round(done.seconds) };
    },
  }),
];
