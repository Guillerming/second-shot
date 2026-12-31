import { beforeEach, describe, expect, test } from 'vitest';
import { createMask, ellipseShape, imageShape, pathShape, rectShape } from '../core/masks';
import { addAsset, addLut, addSequence, createCamera, createSequence } from '../core/project';
import { DEFAULT_TITLE_STYLE } from '../core/props';
import { Store } from '../core/store';
import { createClip, createTrack } from '../core/timeline';
import { PROP_NAMES, type Asset } from '../core/types';
import { COMMANDS, ENTITIES } from './index';
import { describeCommands, runCommand, type CommandHost } from './registry';
import type { ObjectSchema, Schema } from './schema';

const VIDEO: Asset = {
  id: 'vid', name: 'toma.mp4', path: '/media/toma.mp4', kind: 'video', duration: 10, width: 1920, height: 1080, rotation: 0, fps: 30,
  hasAudio: true, videoTracks: 1, codec: 'avc1', projection: 'flat', lensFov: 190, lensSwap: false, cameraId: null,
};
const SPHERE: Asset = { ...VIDEO, id: 'sph', name: 'paseo.insv', path: '/media/paseo.insv', projection: 'dualfisheye', videoTracks: 2 };
const PICTURE: Asset = { ...VIDEO, id: 'pic', name: 'mate.png', path: '/media/mate.png', kind: 'image', duration: 0, hasAudio: false };

interface FakeHost extends CommandHost { readonly files: Map<string, string>; playhead: number; path: string | null }

function fakeHost(): FakeHost {
  const store = new Store();
  const files = new Map<string, string>();
  const host: FakeHost = {
    store,
    files,
    playhead: 0,
    path: null,
    projectPath: () => host.path,
    projectName: () => 'Prueba',
    time: () => host.playhead,
    seek: (time) => { host.playhead = time; },
    isOnline: () => true,
    fileSize: async (path) => (files.has(path) ? files.get(path)!.length : null),
    readText: async (path) => files.get(path)!,
    writeText: async (path, text) => { files.set(path, text); },
    importMedia: async (paths) => {
      const found = [VIDEO, SPHERE, PICTURE].filter((a) => paths.includes(a.path) && !store.project.assets.some((b) => b.path === a.path));
      found.forEach((asset) => store.commit((p) => addAsset(p, asset)));
      return found;
    },
    loadLut: async (path) => {
      if (!path.endsWith('.cube')) return null;
      store.commit((p) => addLut(p, { id: 'lut1', name: 'Rec709', path }));
      return 'lut1';
    },
    saveProject: async (path) => { host.path = path ?? host.path; return true; },
    openProject: async () => true,
    exportVideo: async (request) => { files.set(request.path, 'mp4'); return { bytes: 3, seconds: 1 }; },
    magicSettings: async () => ({ selected: null, connections: [] }),
    selectMagicConnection: async (id) => ({ selected: id, connections: [] }),
    openMagicSettings: () => {},
    magicEdit: async ({ paths, shapes }) => {
      await host.importMedia(paths);
      const made = (shapes ?? ['horizontal']).map((shape) => createSequence(shape));
      store.commit((p) => made.reduce(addSequence, p));
      return { sequenceIds: made.map((s) => s.id), missing: '' };
    },
    speechModels: async () => [],
    transcribe: async () => ({ cues: [], language: null }),
  };
  return host;
}

let host: FakeHost;
/** Runs a command and returns its result, failing the test if the command failed. */
async function call<T = Record<string, any>>(name: string, args: unknown = {}): Promise<T> {
  const outcome = await runCommand(COMMANDS, host, name, args);
  if (!outcome.ok) throw new Error(`${name}: ${outcome.error}`);
  return outcome.result as T;
}
/** Runs a command that is expected to fail and returns why. */
async function refusal(name: string, args: unknown = {}): Promise<string> {
  const outcome = await runCommand(COMMANDS, host, name, args);
  return outcome.ok ? '' : outcome.error;
}
const inputOf = (name: string): ObjectSchema => COMMANDS.find((c) => c.name === name)!.input;
const fieldsOf = (name: string): string[] => Object.keys(inputOf(name).properties);
const without = (value: object, ...keys: string[]): string[] => Object.keys(value).filter((key) => !keys.includes(key));

beforeEach(async () => {
  host = fakeHost();
  await call('asset_add', { paths: [VIDEO.path, SPHERE.path, PICTURE.path] });
});

describe('the development rule: everything the app can do, an agent can do', () => {
  test('every entity of a project can be added, edited and deleted', () => {
    const names = COMMANDS.map((c) => c.name);

    for (const entity of ENTITIES) expect(names).toEqual(expect.arrayContaining([`${entity}_add`, `${entity}_edit`, `${entity}_delete`]));
  });

  test('every field of a clip that a person can change is in clip_edit', () => {
    const clip = createClip({ type: 'adjustment' }, 't', 0, 1);

    // id never changes; source changes through text and style; keyframes and masks have commands of their own.
    expect(fieldsOf('clip_edit')).toEqual(expect.arrayContaining([...without(clip, 'id', 'source', 'keyframes', 'masks'), 'text', 'style']));
    expect(Object.keys((inputOf('clip_edit').properties.props as ObjectSchema).properties)).toEqual([...PROP_NAMES]);
  });

  test('every field of a track, a sequence, a camera and a colour table is in its edit command', () => {
    const sequence = createSequence('S');

    expect(fieldsOf('track_edit')).toEqual(expect.arrayContaining(without(createTrack(sequence, 'subtitle'), 'id', 'kind')));
    expect(fieldsOf('sequence_edit')).toEqual(expect.arrayContaining(without(sequence, 'id', 'tracks', 'clips')));
    expect(fieldsOf('camera_edit')).toEqual(expect.arrayContaining(without(createCamera('C'), 'id')));
    expect(fieldsOf('lut_edit')).toEqual(expect.arrayContaining(['name']));
  });

  test('every field of an asset that is not read from its file is in asset_edit', () => {
    const measured = ['id', 'path', 'kind', 'duration', 'width', 'height', 'rotation', 'fps', 'hasAudio', 'videoTracks', 'codec'];

    expect(fieldsOf('asset_edit')).toEqual(expect.arrayContaining(without(VIDEO, ...measured)));
  });

  test('every field of a mask, of each of its shapes and of a text style can be set', () => {
    const shapes = (inputOf('mask_edit').properties.shape as { anyOf: ObjectSchema[] }).anyOf;
    const styleFields = Object.keys((inputOf('clip_edit').properties.style as ObjectSchema).properties);

    expect(fieldsOf('mask_edit')).toEqual(expect.arrayContaining(without(createMask(rectShape()), 'id')));
    for (const shape of [rectShape(), ellipseShape(), pathShape([]), imageShape('a')]) {
      const option = shapes.find((s) => (s.properties.type as unknown as { enum: string[] }).enum.includes(shape.type))!;
      expect(Object.keys(option.properties)).toEqual(expect.arrayContaining(Object.keys(shape)));
    }
    expect(styleFields).toEqual(expect.arrayContaining(Object.keys(DEFAULT_TITLE_STYLE)));
  });

  test('every command and every argument explains itself', () => {
    const undescribed: string[] = [];
    const walk = (schema: Schema, path: string): void => {
      if ('anyOf' in schema) return schema.anyOf.forEach((option, i) => walk(option, `${path}|${i}`));
      if (schema.type === 'null') return;
      if (schema.type === 'object') return Object.entries(schema.properties).forEach(([key, value]) => walk(value, `${path}.${key}`));
      if (!schema.description) undescribed.push(path);
      if (schema.type === 'array') walk(schema.items, `${path}[]`);
    };
    COMMANDS.forEach((c) => walk(c.input, c.name));

    expect(undescribed).toEqual([]);
    expect(COMMANDS.filter((c) => c.description.length < 20).map((c) => c.name)).toEqual([]);
    expect(new Set(COMMANDS.map((c) => c.name)).size).toBe(COMMANDS.length);
    expect(COMMANDS.filter((c) => !/^[a-z]+(_[a-z]+)+$/.test(c.name))).toEqual([]);
  });

  test('the list agents read offline matches the commands (npm run mcp:tools rewrites it)', async () => {
    await expect(`${JSON.stringify(describeCommands(COMMANDS), null, 2)}\n`).toMatchFileSnapshot('../../electron/mcp/tools.json');
  });
});

describe('arguments', () => {
  test('what does not fit is refused with the reason, and nothing changes', async () => {
    const before = host.store.project;

    expect(await refusal('clip_fly')).toMatch(/no command called "clip_fly"/);
    expect(await refusal('clip_add', {})).toMatch(/"source" is required/);
    expect(await refusal('clip_add', { source: { type: 'asset', assetId: 'vid' }, colour: 'red' })).toMatch(/unknown field "colour"/);
    expect(await refusal('clip_add', { source: { type: 'title' } })).toMatch(/source: "text" is required/);
    expect(await refusal('clip_add', { source: { type: 'asset', assetId: 'nope' } })).toMatch(/not in the project/);
    expect(await refusal('track_add', { kind: 'smell' })).toMatch(/expected one of video, audio, subtitle/);
    expect(await refusal('sequence_add', { width: 1921 })).toMatch(/even/);
    expect(await refusal('asset_add', { paths: ['relative.mp4'] })).toMatch(/paths\[0\]/);
    expect(host.store.project).toBe(before);
  });
});

describe('editing through commands', () => {
  test('a clip is added, moved, trimmed and deleted, each as one undo step', async () => {
    const clip = await call('clip_add', { source: { type: 'asset', assetId: 'vid' } });
    expect(clip).toMatchObject({ kind: 'video', start: 0, end: 10, in: 0 });

    const edited = await call('clip_edit', { clipId: clip.id, start: 4, in: 2, duration: 3, props: { scale: 50 }, fadeIn: 0.5, blend: 'screen' });
    expect(edited).toMatchObject({ start: 4, end: 7, in: 2, blend: 'screen', fadeIn: 0.5 });
    expect(edited.props.scale).toBe(50);

    expect(await refusal('clip_edit', { clipId: clip.id, in: 8, duration: 5 })).toMatch(/source is 10 s long/);
    expect(await refusal('clip_edit', { clipId: clip.id, props: { opacity: 140 } })).toMatch(/above the maximum, 100/);

    host.store.undo();
    expect((await call('clip_get', { clipId: clip.id })).start).toBe(0);
    host.store.redo();

    await call('clip_delete', { clipIds: [clip.id] });
    expect((await call('sequence_get')).clips).toEqual([]);
  });

  test('a clip asked for where another one sits goes to the closest free spot, and says so', async () => {
    await call('clip_add', { source: { type: 'asset', assetId: 'vid' } });

    const second = await call('clip_add', { source: { type: 'asset', assetId: 'vid' }, start: 2 });

    expect(second.start).toBe(10);
    expect(second.note).toMatch(/Placed at 10 s/);
  });

  test('a clip is cut in two', async () => {
    const clip = await call('clip_add', { source: { type: 'asset', assetId: 'vid' } });

    const { created } = await call('clip_split', { time: 4 });

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ start: 4, end: 10, in: 4 });
    expect(await call('clip_get', { clipId: clip.id })).toMatchObject({ start: 0, end: 4 });
    expect(await refusal('clip_split', { time: 30 })).toMatch(/Nothing was cut/);
  });

  test('keyframes reframe a 360 clip: added, changed, moved and removed in timeline time', async () => {
    const clip = await call('clip_add', { source: { type: 'asset', assetId: 'sph' }, start: 5, in: 2, duration: 6 });

    await call('keyframe_add', { clipId: clip.id, prop: 'yaw', time: 5, value: 0 });
    const added = await call('keyframe_add', { clipId: clip.id, prop: 'yaw', time: 9, value: 90 });
    expect(added.keyframes).toEqual([{ time: 5, value: 0 }, { time: 9, value: 90 }]);
    expect(await refusal('clip_edit', { clipId: clip.id, props: { yaw: 10 } })).toMatch(/"yaw" is animated/);
    expect(await refusal('keyframe_add', { clipId: clip.id, prop: 'yaw', time: 20, value: 1 })).toMatch(/outside the clip/);

    const moved = await call('keyframe_edit', { clipId: clip.id, prop: 'yaw', time: 9, value: 180, newTime: 11 });
    expect(moved.keyframes).toEqual([{ time: 5, value: 0 }, { time: 11, value: 180 }]);
    expect(await refusal('keyframe_edit', { clipId: clip.id, prop: 'yaw', time: 9, value: 1 })).toMatch(/no keyframe at 9 s/);

    const one = await call('keyframe_delete', { clipId: clip.id, prop: 'yaw', time: 5 });
    expect(one.keyframes).toEqual([{ time: 11, value: 180 }]);
    const none = await call('keyframe_delete', { clipId: clip.id, prop: 'yaw' });
    expect(none).toMatchObject({ keyframes: [], value: 180 });
  });

  test('masks are added with defaults, reshaped and removed', async () => {
    const clip = await call('clip_add', { source: { type: 'asset', assetId: 'vid' } });

    const mask = await call('mask_add', { clipId: clip.id, shape: { type: 'ellipse', width: 0.3 }, feather: 4 });
    expect(mask).toMatchObject({ mode: 'add', feather: 4, shape: { type: 'ellipse', x: 0.5, y: 0.5, width: 0.3, height: 0.5 } });

    const nudged = await call('mask_edit', { clipId: clip.id, maskId: mask.id, invert: true, shape: { type: 'ellipse', x: 0.2 } });
    expect(nudged).toMatchObject({ invert: true, shape: { type: 'ellipse', x: 0.2, width: 0.3 } });

    const drawn = await call('mask_edit', { clipId: clip.id, maskId: mask.id, shape: { type: 'path', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0.5, y: 1, smooth: true }] } });
    expect(drawn.shape.points).toEqual([{ x: 0, y: 0, smooth: false }, { x: 1, y: 0, smooth: false }, { x: 0.5, y: 1, smooth: true }]);

    const luma = await call('mask_add', { clipId: clip.id, shape: { type: 'image', assetId: 'pic' }, mode: 'intersect' });
    expect(luma.shape).toMatchObject({ type: 'image', assetId: 'pic', width: 1 });
    expect(await refusal('mask_add', { clipId: clip.id, shape: { type: 'image', assetId: 'vid' } })).toMatch(/image of the library/);
    expect(await refusal('mask_add', { clipId: clip.id, shape: { type: 'path', points: [{ x: 0, y: 0 }] } })).toMatch(/at least 3/);

    await call('mask_delete', { clipId: clip.id, maskId: mask.id });
    expect((await call('clip_get', { clipId: clip.id })).masks.map((m: { id: string }) => m.id)).toEqual([luma.id]);
  });

  test('titles, adjustment layers and filters', async () => {
    host.playhead = 3;
    const title = await call('clip_add', { source: { type: 'title', text: 'Barroso', style: { size: 140, color: '#ffcc00' } }, duration: 4 });
    expect(title).toMatchObject({ kind: 'title', text: 'Barroso', start: 3, end: 7 });

    const restyled = await call('clip_edit', { clipId: title.id, text: 'Alto Barroso', style: { italic: true } });
    expect(restyled).toMatchObject({ text: 'Alto Barroso', style: { size: 140, color: '#ffcc00', italic: true } });
    expect(await refusal('clip_edit', { clipId: title.id, style: { color: 'yellow' } })).toMatch(/style\.color/);

    const layer = await call('clip_add', { source: { type: 'adjustment' }, start: 0, duration: 10 });
    const graded = await call('clip_edit', { clipId: layer.id, filter: 'flat', props: { filterAmount: 60, saturation: -20 } });
    expect(graded).toMatchObject({ kind: 'adjustment', filter: 'flat' });
    expect(graded.trackId).not.toBe(title.trackId);
    expect(await refusal('clip_edit', { clipId: layer.id, filter: 'nope' })).toMatch(/neither a built-in filter nor a LUT/);
    expect((await call('clip_edit', { clipId: layer.id, filter: null })).filter).toBeNull();
  });

  test('tracks are added where they belong, restyled and removed with their clips', async () => {
    const subtitles = await call('track_add', { kind: 'subtitle' });
    const video = await call('track_add', { kind: 'video' });
    const order = (await call('sequence_get')).tracks.map((t: { id: string }) => t.id);
    expect(order.slice(0, 2)).toEqual([subtitles.id, video.id]);

    const styled = await call('track_edit', { trackId: subtitles.id, name: 'ES', muted: true, textStyle: { size: 60 } });
    expect(styled).toMatchObject({ name: 'ES', muted: true, textStyle: { size: 60 } });
    expect(await refusal('track_edit', { trackId: video.id, textStyle: { size: 60 } })).toMatch(/Only subtitle tracks/);

    await call('clip_add', { source: { type: 'asset', assetId: 'vid' }, trackId: video.id });
    expect(await refusal('clip_add', { source: { type: 'asset', assetId: 'vid' }, trackId: subtitles.id })).toMatch(/goes on a video track/);
    expect(await call('track_delete', { trackId: video.id })).toEqual({ deleted: video.id, clipsRemoved: 1 });
  });

  test('subtitles are written, corrected, saved as .srt and read back', async () => {
    const { trackId, subtitles } = await call('subtitle_add', { cues: [{ start: 1, end: 3, text: 'Hola' }, { start: 4, end: 6, text: 'Adios' }] });
    expect(subtitles).toHaveLength(2);

    const fixed = await call('subtitle_edit', { clipId: subtitles[1].clipId, text: 'Adiós', end: 7 });
    expect(fixed).toMatchObject({ start: 4, end: 7, text: 'Adiós', trackId });
    const more = await call('subtitle_add', { cues: [{ start: 8, end: 9, text: 'Fin' }], trackId });
    expect(more.trackId).toBe(trackId);
    expect(await refusal('subtitle_add', { cues: [{ start: 5, end: 5, text: 'x' }] })).toMatch(/at least 0\.1 s/);
    host.files.set('/in/early.srt', '1\n00:00:01,000 --> 00:00:02,000\nPronto\n');
    expect(await refusal('subtitle_import_srt', { path: '/in/early.srt', offset: -60 })).toMatch(/59 s before the sequence does/);

    expect(await call('subtitle_export_srt', { path: '/out/es.srt' })).toEqual({ path: '/out/es.srt', subtitles: 3 });
    expect(host.files.get('/out/es.srt')).toContain('00:00:04,000 --> 00:00:07,000\nAdiós');
    expect(await refusal('subtitle_export_srt', { path: '/out/es.srt' })).toMatch(/already a file/);

    await call('subtitle_delete', { clipIds: subtitles.map((s: { clipId: string }) => s.clipId) });
    expect(await call('subtitle_list')).toHaveLength(1);
    const read = await call('subtitle_import_srt', { path: '/out/es.srt', offset: 10 });
    expect(read.subtitles[0]).toMatchObject({ start: 11, end: 13, text: 'Hola' });
    expect(read.trackId).not.toBe(trackId);
  });

  test('subtitles that overlap on a track, as some files bring them, can still be edited', async () => {
    const { subtitles } = await call('subtitle_add', { cues: [{ start: 1, end: 4, text: 'Uno' }, { start: 3, end: 6, text: 'Dos' }] });

    const moved = await call('clip_edit', { clipId: subtitles[0].clipId, props: { y: 20 } });

    expect(moved.props.y).toBe(20);
    expect(await refusal('clip_edit', { clipId: subtitles[0].clipId, duration: 5 })).toMatch(/run into the next one/);
  });

  test('a clip is sped up and slowed down, and its keyframes stay on the same moments of the source', async () => {
    const clip = await call('clip_add', { source: { type: 'asset', assetId: 'vid' } });
    await call('keyframe_add', { clipId: clip.id, prop: 'scale', time: 4, value: 150 });

    const fast = await call('clip_edit', { clipId: clip.id, speed: 4 });
    expect(fast).toMatchObject({ start: 0, end: 2.5, speed: 4 });
    expect(fast.keyframes.scale).toEqual([{ time: 1, value: 150 }]);

    const custom = await call('clip_edit', { clipId: clip.id, speed: 0.5, duration: 6 });
    expect(custom).toMatchObject({ end: 6, speed: 0.5 });
    expect(await refusal('clip_edit', { clipId: clip.id, speed: 2, duration: 6 })).toMatch(/at 2x speed \(12 s of source\)/);
    expect(await refusal('clip_edit', { clipId: clip.id, speed: 40 })).toMatch(/above the maximum, 16/);
  });

  test('a slowed clip stops at the next one, and the agent is told what it lost', async () => {
    const first = await call('clip_add', { source: { type: 'asset', assetId: 'vid' }, start: 0 });
    await call('clip_add', { source: { type: 'asset', assetId: 'vid' }, trackId: first.trackId, start: 12 });

    const slow = await call('clip_edit', { clipId: first.id, speed: 0.5 });

    expect(slow).toMatchObject({ end: 12, speed: 0.5 });
    expect(slow.note).toMatch(/plays 6 s of source instead of 10 s/);
  });

  test('a clip slowed and moved at once gets its room where it lands, not where it was', async () => {
    const first = await call('clip_add', { source: { type: 'asset', assetId: 'vid' }, start: 0 });
    await call('clip_add', { source: { type: 'asset', assetId: 'vid' }, trackId: first.trackId, start: 10 });

    const slow = await call('clip_edit', { clipId: first.id, speed: 0.5, start: 100 });

    expect(slow).toMatchObject({ start: 100, end: 120, speed: 0.5 });
    expect(slow.note).toBeUndefined();
  });

  test('a keyframe of a fast clip answers to the time it is listed at', async () => {
    const clip = await call('clip_add', { source: { type: 'asset', assetId: 'vid' } });
    // Source second 1.0075: at 16x it is listed to the millisecond as 0.063, which is 1.008 of source.
    await call('keyframe_add', { clipId: clip.id, prop: 'scale', time: 1.0075, value: 150 });
    await call('keyframe_add', { clipId: clip.id, prop: 'scale', time: 4, value: 120 });
    const fast = await call('clip_edit', { clipId: clip.id, speed: 16 });
    const listed = fast.keyframes.scale[0].time;

    const edited = await call('keyframe_edit', { clipId: clip.id, prop: 'scale', time: listed, value: 180 });
    expect(edited.keyframes).toEqual([{ time: listed, value: 180 }, { time: 0.25, value: 120 }]);
    const left = await call('keyframe_delete', { clipId: clip.id, prop: 'scale', time: listed });
    expect(left.keyframes).toEqual([{ time: 0.25, value: 120 }]);
    expect(await refusal('keyframe_edit', { clipId: clip.id, prop: 'scale', time: 0.1, value: 1 })).toMatch(/no keyframe at 0.1 s/);
  });

  test('what has no time of its own has no speed', async () => {
    const title = await call('clip_add', { source: { type: 'title', text: 'Hola' } });

    expect(await refusal('clip_edit', { clipId: title.id, speed: 2 })).toMatch(/Only video, audio and nested sequences/);
  });

  test('transcribing without a model installed sends the user to the app instead of downloading', async () => {
    await call('clip_add', { source: { type: 'asset', assetId: 'vid' } });

    expect(await refusal('subtitle_transcribe')).toMatch(/No speech model is installed.*download one/);
  });

  test('sequences are created, nested, opened and deleted along with the clips that showed them', async () => {
    const first = (await call('project_get')).sequences[0];
    const a = await call('clip_add', { source: { type: 'asset', assetId: 'vid' } });
    const b = await call('clip_add', { source: { type: 'title', text: 'Uno' }, start: 1 });

    const nested = await call('sequence_nest', { clipIds: [a.id, b.id], name: 'Intro' });
    expect(nested.sequence).toMatchObject({ name: 'Intro', clips: 2 });
    expect(nested.clip).toMatchObject({ kind: 'sequence', sequenceId: nested.sequence.id, start: 0, end: 10 });
    expect(await refusal('clip_add', { source: { type: 'sequence', sequenceId: first.id }, sequenceId: nested.sequence.id })).toMatch(/inside itself/);

    const vertical = await call('sequence_add', { name: 'Vertical', width: 1080, height: 1920 });
    expect(vertical).toMatchObject({ width: 1080, height: 1920, fps: first.fps, open: true });
    expect(await call('sequence_edit', { sequenceId: vertical.id, fps: 25, name: 'Reel' })).toMatchObject({ name: 'Reel', fps: 25 });
    await call('clip_add', { source: { type: 'sequence', sequenceId: nested.sequence.id } });
    expect((await call('sequence_open', { sequenceId: first.id })).open).toBe(true);

    await call('sequence_delete', { sequenceId: nested.sequence.id });
    expect((await call('sequence_get', { sequenceId: vertical.id })).clips).toEqual([]);
    expect((await call('sequence_get', { sequenceId: first.id })).clips).toEqual([]);
  });

  test('Magic Edit settings accept connection IDs and reject credentials', async () => {
    expect(await call('magic_settings_get')).toEqual({ selected: null, connections: [] });
    expect(await call('magic_settings_edit', { connection: 'openai' })).toMatchObject({ selected: 'openai' });
    expect(await refusal('magic_settings_edit', { connection: 'openai', key: 'secret' })).toMatch(/unknown field/);
    expect(await refusal('magic_settings_open', { key: 'secret' })).toMatch(/unknown field/);
  });

  test('Magic Edit answers with the sequences it made, one per shape however many times it is named', async () => {
    const made = await call('sequence_magic_edit', { paths: [VIDEO.path], idea: 'un resumen', shapes: ['vertical', 'vertical', 'square'] });

    expect(made.sequences.map((s: { name: string }) => s.name)).toEqual(['vertical', 'square']);
    expect(made.notDone).toBeNull();
    expect(await refusal('sequence_magic_edit', { paths: ['toma.mp4'], idea: 'x' })).toBeTruthy();
    expect(await refusal('sequence_magic_edit', { paths: Array.from({ length: 41 }, () => VIDEO.path), idea: 'x' })).toMatch(/40/);
  });

  test('cameras and colour tables: created, assigned, corrected and removed from whatever used them', async () => {
    const lut = await call('lut_add', { path: '/luts/slog3.cube' });
    expect(await refusal('lut_add', { path: '/luts/notes.txt' })).toMatch(/could not be used as a colour table/);
    expect((await call('lut_edit', { lutId: lut.id, name: 'S-Log3' })).name).toBe('S-Log3');

    const camera = await call('camera_add', { name: 'X4', exposure: 0.3, lut: lut.id });
    expect(camera).toMatchObject({ name: 'X4', exposure: 0.3, contrast: 0, lut: lut.id });
    expect(await refusal('camera_add', { name: 'Y', lut: 'nope' })).toMatch(/no LUT with id "nope"/);
    expect((await call('camera_edit', { cameraId: camera.id, temperature: -12 })).temperature).toBe(-12);

    const assigned = await call('asset_edit', { assetId: 'sph', cameraId: camera.id, lensFov: 200, lensSwap: true });
    expect(assigned).toMatchObject({ cameraId: camera.id, lensFov: 200, lensSwap: true });

    await call('lut_delete', { lutId: lut.id });
    expect((await call('project_get')).cameras[0].lut).toBeNull();
    await call('camera_delete', { cameraId: camera.id });
    expect((await call('asset_list')).find((a: { id: string }) => a.id === 'sph').cameraId).toBeNull();
  });

  test('removing a file from the library takes its clips with it and reports files it could not add', async () => {
    await call('clip_add', { source: { type: 'asset', assetId: 'vid' } });

    await call('asset_delete', { assetId: 'vid' });
    const again = await call('asset_add', { paths: [VIDEO.path, PICTURE.path, '/media/roto.mp4'] });

    expect((await call('sequence_get')).clips).toEqual([]);
    expect(again.added.map((a: { id: string }) => a.id)).toEqual(['vid']);
    expect(again).toMatchObject({ alreadyInLibrary: [PICTURE.path], couldNotOpen: ['/media/roto.mp4'] });
  });

  test('the project is described, saved, undone and exported without overwriting by accident', async () => {
    expect(await refusal('video_export', { path: '/out/final.mp4' })).toMatch(/empty/);
    await call('clip_add', { source: { type: 'asset', assetId: 'vid' } });
    await call('playhead_seek', { time: 2.5 });

    expect(await call('project_get')).toMatchObject({ name: 'Prueba', path: null, playhead: 2.5, assets: 3, canUndo: true });
    expect(await refusal('project_save')).toMatch(/no file yet/);
    expect(await call('project_save', { path: '/proyectos/viaje.secondshot' })).toEqual({ path: '/proyectos/viaje.secondshot' });

    expect(await call('video_export', { path: '/out/final.mp4' })).toMatchObject({ path: '/out/final.mp4', duration: 10, subtitles: false });
    expect(await refusal('video_export', { path: '/out/final.mp4' })).toMatch(/already a file/);
    expect(await refusal('video_export', { path: '/out/final.mov' })).toMatch(/\.mp4/);

    await call('project_undo');
    expect((await call('sequence_get')).clips).toEqual([]);
    expect((await call('project_redo')).canRedo).toBe(false);
    expect((await call('reference_get')).props).toHaveLength(PROP_NAMES.length);
  });
});
