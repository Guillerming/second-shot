import { describe, expect, test } from 'vitest';
import {
  FILTERS, NEUTRAL_GRADE, bakeLut, gradeColor, matchCorrection, measure, parseCube, type Rgb,
} from './color';
import { closestSide, createMask, pathCurves, rectShape } from './masks';
import {
  addAsset, canNest, clipKind, createProject, nestClips, normalizeProject, removeAsset, removeSequence, sourceLength,
  trackKindFor, updateSequence,
} from './project';
import { DEFAULT_PROPS, DEFAULT_TITLE_STYLE } from './props';
import { formatSrt, parseSrt } from './srt';
import { Store } from './store';
import { addCues, cuesOf, showsSubtitles } from './subtitles';
import { addTrack, insertClip, removeTrack } from './timeline';
import type { Asset, Project } from './types';

const asset = (id: string, kind: Asset['kind'] = 'video', duration = 10): Asset => ({
  id, name: `${id}.mp4`, path: `/media/${id}.mp4`, kind, duration, width: 1920, height: 1080, rotation: 0, fps: 30,
  hasAudio: kind !== 'image', videoTracks: kind === 'video' ? 1 : 0, codec: 'avc', projection: 'flat', lensFov: 200, lensSwap: false, cameraId: null,
});

/** A project whose first sequence has two clips of the same video, one on each video track. */
function sample(): { project: Project; clips: string[] } {
  let project = addAsset(createProject(), asset('a'));
  const main = project.sequences[0];
  const clips: string[] = [];
  for (const [index, start] of [2, 6].entries()) {
    project = updateSequence(project, main.id, (s) => {
      const result = insertClip(s, { type: 'asset', assetId: 'a' }, s.tracks[index].id, start, 10);
      clips.push(result.clip.id);
      return result.sequence;
    });
  }
  return { project, clips };
}

describe('project', () => {
  test('a project of the first version opens as one sequence with every clip showing its media', () => {
    const old = {
      version: 1, name: 'Viaje', sequence: { width: 1080, height: 1920, fps: 25 },
      assets: [{ ...asset('a'), cameraId: undefined }],
      tracks: [{ id: 't1', kind: 'video', name: 'V1', muted: false }],
      clips: [{ id: 'c1', assetId: 'a', trackId: 't1', start: 1, in: 2, duration: 3, lens: 'stereo', props: { yaw: 40 }, keyframes: {}, volume: 0.5, muted: false, fadeIn: 0, fadeOut: 0 }],
    };
    const project = normalizeProject(old);
    const [sequence] = project.sequences;
    expect(sequence).toMatchObject({ width: 1080, height: 1920, fps: 25 });
    expect(sequence.clips[0]).toMatchObject({ id: 'c1', source: { type: 'asset', assetId: 'a' }, in: 2, lens: 'stereo', volume: 0.5, blend: 'normal', masks: [] });
    expect(sequence.clips[0].props).toEqual({ ...DEFAULT_PROPS, yaw: 40 });
    expect(sequence.clips[0]).not.toHaveProperty('assetId');
    expect(project.assets[0].cameraId).toBeNull();
  });

  test('what is not a project is refused', () => {
    expect(() => normalizeProject({ version: 99 })).toThrow();
    expect(() => normalizeProject({ version: 2, assets: [], sequences: [] })).toThrow();
  });

  test('each source lands on its kind of track and knows how long it can be', () => {
    const { project } = sample();
    const image = addAsset(project, asset('i', 'image', 0));
    expect(trackKindFor(image, { type: 'asset', assetId: 'i' })).toBe('video');
    expect(trackKindFor(image, { type: 'text', content: 'Hola', style: null })).toBe('subtitle');
    expect(trackKindFor(image, { type: 'text', content: 'Hola', style: DEFAULT_TITLE_STYLE })).toBe('video');
    expect(trackKindFor(image, { type: 'asset', assetId: 'gone' })).toBeNull();
    const still = insertClip(image.sequences[0], { type: 'asset', assetId: 'i' }, image.sequences[0].tracks[0].id, 30, 5).clip;
    expect(sourceLength(image, still)).toBe(Infinity);
    expect(clipKind(image, still)).toBe('image');
    expect(sourceLength(image, image.sequences[0].clips[0])).toBe(10);
  });

  test('nesting moves the clips into a new sequence and leaves one clip in their place', () => {
    const { project, clips } = sample();
    const hostId = project.sequences[0].id;
    const nested = nestClips(project, hostId, clips, 'Entradilla')!;
    const host = nested.project.sequences[0];
    expect(host.clips).toHaveLength(1);
    expect(host.clips[0]).toMatchObject({ source: { type: 'sequence', sequenceId: nested.sequence.id }, start: 2, duration: 14 });
    expect(nested.sequence.clips.map((c) => c.start)).toEqual([0, 4]);
    expect(nested.sequence.tracks).toHaveLength(2);
    expect(new Set(nested.sequence.clips.map((c) => c.trackId))).toEqual(new Set(nested.sequence.tracks.map((t) => t.id)));
    expect(sourceLength(nested.project, host.clips[0])).toBe(14);
  });

  test('a sequence cannot end up inside itself', () => {
    const { project, clips } = sample();
    const hostId = project.sequences[0].id;
    const nested = nestClips(project, hostId, clips, 'Entradilla')!;
    expect(canNest(nested.project, nested.sequence.id, hostId)).toBe(false);
    expect(canNest(nested.project, hostId, hostId)).toBe(false);
    expect(canNest(nested.project, hostId, nested.sequence.id)).toBe(true);
  });

  test('removing a sequence or a file takes the clips that showed it, and the last sequence stays', () => {
    const { project, clips } = sample();
    const nested = nestClips(project, project.sequences[0].id, [clips[0]], 'Dentro')!;
    const without = removeSequence(nested.project, nested.sequence.id);
    expect(without.sequences).toHaveLength(1);
    expect(without.sequences[0].clips).toHaveLength(1);
    expect(removeSequence(without, without.sequences[0].id)).toBe(without);
    expect(removeAsset(nested.project, 'a').sequences.flatMap((s) => s.clips).map((c) => c.source.type)).toEqual(['sequence']);
  });

  test('the store follows the open sequence and forgets tabs of deleted ones', () => {
    const store = new Store();
    const first = store.sequence.id;
    store.commit(store.onSequence((s) => addTrack(s, 'subtitle')));
    expect(store.sequence.tracks[0].kind).toBe('subtitle');
    const { project, clips } = sample();
    store.load(project);
    expect(store.ui.sequenceId).not.toBe(first);
    const nested = nestClips(store.project, store.sequence.id, clips, 'Dentro')!;
    store.commit(() => nested.project);
    store.openSequence(nested.sequence.id);
    expect(store.sequence.name).toBe('Dentro');
    store.undo();
    expect(store.ui.tabs).toEqual([project.sequences[0].id]);
    expect(store.sequence.id).toBe(project.sequences[0].id);
  });
});

describe('masks', () => {
  test('a path of corner points is made of straight sides and closes on itself', () => {
    const points = [{ x: 0, y: 0, smooth: false }, { x: 1, y: 0, smooth: false }, { x: 1, y: 1, smooth: false }];
    const outline = pathCurves(points)!;
    expect(outline.start).toEqual([0, 0]);
    expect(outline.curves.map((c) => c.to)).toEqual([[1, 0], [1, 1], [0, 0]]);
    expect(outline.curves[0]).toMatchObject({ c1: [0, 0], c2: [1, 0] });
  });

  test('a smooth point bends the outline towards its neighbours', () => {
    const points = [{ x: 0, y: 0, smooth: false }, { x: 1, y: 0, smooth: true }, { x: 1, y: 1, smooth: false }];
    const [first] = pathCurves(points)!.curves;
    expect(first.c2[0]).toBeLessThan(1);
    expect(first.c2[1]).toBeLessThan(0);
    expect(pathCurves(points.slice(0, 1))).toBeNull();
  });

  test('a new point goes into the side closest to it', () => {
    const square = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => ({ x, y, smooth: false }));
    expect(closestSide(square, 0.5, -0.1)).toBe(0);
    expect(closestSide(square, 1.2, 0.5)).toBe(1);
    expect(closestSide(square, -0.2, 0.4)).toBe(3);
    expect(createMask(rectShape())).toMatchObject({ mode: 'add', invert: false, opacity: 100 });
  });
});

describe('subtitles', () => {
  const file = '\uFEFF1\r\n00:00:01,500 --> 00:00:03,000\r\n<i>Hola</i>\r\nmundo\r\n\r\n2\r\n00:01:00.250 --> 00:01:02.000\r\n{\\an8}Arriba\r\n\r\nbasura\r\n';

  test('reads timings, joins lines and drops markup', () => {
    expect(parseSrt(file)).toEqual([
      { start: 1.5, end: 3, text: 'Hola\nmundo' },
      { start: 60.25, end: 62, text: 'Arriba' },
    ]);
  });

  test('what it writes reads back the same', () => {
    const cues = [{ start: 3661.007, end: 3662.5, text: 'Dos\nlíneas' }, { start: 0, end: 1, text: 'Primero' }];
    const written = formatSrt(cues);
    expect(written.startsWith('1\n00:00:00,000 --> 00:00:01,000\nPrimero\n\n2\n01:01:01,007 --> 01:01:02,500\n')).toBe(true);
    expect(parseSrt(written)).toEqual([cues[1], cues[0]]);
  });
});

describe('colour', () => {
  const close = (a: Rgb, b: Rgb, digits = 5) => a.forEach((value, i) => expect(value).toBeCloseTo(b[i], digits));

  test('a neutral grade changes nothing', () => {
    close(gradeColor([0.2, 0.5, 0.8], NEUTRAL_GRADE), [0.2, 0.5, 0.8]);
  });

  test('each control does what its name says', () => {
    const grey: Rgb = [0.4, 0.4, 0.4];
    close(gradeColor(grey, { ...NEUTRAL_GRADE, exposure: 1 }), [0.8, 0.8, 0.8]);
    close(gradeColor(grey, { ...NEUTRAL_GRADE, brightness: 20 }), [0.5, 0.5, 0.5]);
    close(gradeColor(grey, { ...NEUTRAL_GRADE, blacks: 40 }), [0, 0, 0]);
    close(gradeColor(grey, { ...NEUTRAL_GRADE, whites: 60 }), [1, 1, 1]);
    expect(gradeColor(grey, { ...NEUTRAL_GRADE, gamma: 2 })[0]).toBeGreaterThan(0.6);
    const warm = gradeColor(grey, { ...NEUTRAL_GRADE, temperature: 50 });
    expect(warm[0]).toBeGreaterThan(warm[2]);
    const magenta = gradeColor(grey, { ...NEUTRAL_GRADE, tint: 50 });
    expect(magenta[1]).toBeLessThan(magenta[0]);
    close(gradeColor([0.9, 0.2, 0.1], { ...NEUTRAL_GRADE, saturation: -100 }), [0.3416, 0.3416, 0.3416]);
    const turned = gradeColor([1, 0, 0], { ...NEUTRAL_GRADE, hue: 120 });
    close(turned, [0, 1, 0], 3);
    const sepia = gradeColor([0.5, 0.5, 0.5], { ...NEUTRAL_GRADE, colorize: 100, colorizeHue: 30 });
    expect(sepia[0]).toBeGreaterThan(sepia[1]);
    expect(sepia[1]).toBeGreaterThan(sepia[2]);
  });

  test('filters bake into tables that keep black, white and their own look', () => {
    const mono = bakeLut(FILTERS.find((f) => f.id === 'mono')!.apply, 5);
    expect(mono.data).toHaveLength(5 ** 3 * 4);
    const last = (5 ** 3 - 1) * 4;
    expect([...mono.data.slice(0, 3)]).toEqual([0, 0, 0]);
    expect([...mono.data.slice(last, last + 3)]).toEqual([1, 1, 1]);
    // Pure red (index 4 on the red axis) comes out grey.
    expect(mono.data[4 * 4]).toBeCloseTo(mono.data[4 * 4 + 2], 5);
    const flat = FILTERS.find((f) => f.id === 'flat')!.apply;
    expect(flat([0, 0, 0])[0]).toBeGreaterThan(0.05);
    expect(flat([1, 1, 1])[0]).toBeLessThan(0.95);
    expect(new Set(FILTERS.map((f) => f.id)).size).toBe(FILTERS.length);
  });

  test('reads a .cube table and refuses a broken one', () => {
    const cube = '# demo\nTITLE "x"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';
    const lut = parseCube(cube);
    expect(lut.size).toBe(2);
    expect([...lut.data.slice(4, 8)]).toEqual([1, 0, 0, 1]);
    expect(() => parseCube('LUT_3D_SIZE 2\n0 0 0\n')).toThrow();
    expect(() => parseCube('LUT_1D_SIZE 16\n')).toThrow();
  });

  test('matching finds the correction that undoes a known difference between two cameras', () => {
    // The same scene shot twice: once as is, once darker, cooler and flatter.
    const scene = new Uint8ClampedArray(4 * 600);
    for (let i = 0; i < 600; i++) {
      scene.set([40 + ((i * 37) % 180), 30 + ((i * 59) % 190), 25 + ((i * 83) % 170), 255], i * 4);
    }
    const other = new Uint8ClampedArray(scene.length);
    const shift = { ...NEUTRAL_GRADE, exposure: -0.5, temperature: -30, contrast: -15, saturation: -20 };
    for (let i = 0; i < scene.length; i += 4) {
      const c = gradeColor([scene[i] / 255, scene[i + 1] / 255, scene[i + 2] / 255], shift);
      other.set([c[0] * 255, c[1] * 255, c[2] * 255, 255], i);
    }
    const reference = measure(scene);
    const before = measure(other);
    const correction = matchCorrection(other, reference);
    const after = measure(other, correction);
    const distance = (stats: typeof reference) => Math.hypot(...stats.mean.map((v, i) => v - reference.mean[i]));
    expect(distance(before)).toBeGreaterThan(0.08);
    expect(distance(after)).toBeLessThan(0.01);
    expect(Math.abs(after.spread - reference.spread)).toBeLessThan(0.01);
    expect(Math.abs(after.chroma - reference.chroma)).toBeLessThan(0.01);
    expect(correction.exposure).toBeGreaterThan(0.2);
    expect(correction.temperature).toBeGreaterThan(10);
  });
});

describe('subtitles', () => {
  const cues = [{ start: 0.5, end: 2, text: 'Hola' }, { start: 2.5, end: 4, text: 'Adiós' }];

  test('cues go to a subtitle track of their own and come back in time order', () => {
    const { project } = sample();
    const result = addCues(project.sequences[0], [cues[1], cues[0]]);

    expect(result.sequence.tracks[0].kind).toBe('subtitle');
    expect(result.clips.every((clip) => clip.trackId === result.trackId)).toBe(true);
    expect(cuesOf(result.sequence)).toEqual(cues);
  });

  test('a hidden subtitle track is left out, unless it is asked for by name', () => {
    const { project } = sample();
    const result = addCues(project.sequences[0], cues);
    const hidden = { ...result.sequence, tracks: result.sequence.tracks.map((t) => (t.id === result.trackId ? { ...t, muted: true } : t)) };

    expect(cuesOf(hidden)).toEqual([]);
    expect(cuesOf(hidden, result.trackId)).toEqual(cues);
  });

  test('a sequence shows the subtitles of the sequences nested in it', () => {
    const { project, clips } = sample();
    const main = project.sequences[0];
    const subtitled = updateSequence(project, main.id, (s) => addCues(s, cues).sequence);
    const everything = subtitled.sequences[0].clips.map((clip) => clip.id);
    const nested = nestClips(subtitled, main.id, everything, 'Dentro')!;

    expect(showsSubtitles(project, main)).toBe(false);
    expect(cuesOf(nested.project.sequences[0])).toEqual([]);
    expect(showsSubtitles(nested.project, nested.project.sequences[0])).toBe(true);
    expect(clips).toHaveLength(2);
  });
});

describe('tracks', () => {
  test('subtitle tracks stay on top, new video tracks go right under them and audio at the bottom', () => {
    const base = createProject().sequences[0];

    const grown = addTrack(addTrack(addTrack(base, 'subtitle'), 'video'), 'audio');

    expect(grown.tracks.map((t) => t.name)).toEqual(['S1', 'V3', 'V2', 'V1', 'A1', 'A2']);
  });

  test('a new track never takes the name of one that is still there', () => {
    const base = createProject().sequences[0];
    const withoutLowest = removeTrack(base, base.tracks.find((t) => t.name === 'V1')!.id);

    expect(addTrack(withoutLowest, 'video').tracks.map((t) => t.name)).toEqual(['V3', 'V2', 'A1']);
  });
});
