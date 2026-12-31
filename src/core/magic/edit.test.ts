import { describe, expect, test } from 'vitest';
import { addAsset, createProject } from '../project';
import { clipEnd, sequenceDuration } from '../timeline';
import type { Asset } from '../types';
import { assemble, cropFor, lengthOf } from './assemble';
import { readBrief, shotShape } from './brief';
import type { Footage, Sentence } from './footage';
import { PlanError, planQuestion, readPlan, type Plan } from './plan';
import { NO_ANSWERS, EMPTY_BRIEF } from './brief';

const asset = (id: string, patch: Partial<Asset> = {}): Asset => ({
  id, name: `${id}.mp4`, path: `/v/${id}.mp4`, kind: 'video', duration: 20, width: 1920, height: 1080, rotation: 0, fps: 30, hasAudio: true,
  videoTracks: 1, codec: 'h264', projection: 'flat', lensFov: 200, lensSwap: false, cameraId: null, ...patch,
});
const JPEG = new Uint8Array([1]);
const SAID: Sentence[] = [{ start: 1, end: 3, text: 'Uno.' }, { start: 3.5, end: 6, text: 'Dos.' }, { start: 6.5, end: 9, text: 'Tres.' }];
const footage = (file: Asset, patch: Partial<Footage> = {}): Footage => ({
  asset: file, sentences: [], loudness: null, listened: true, cuts: [], moments: [{ start: 0, end: 4, jpeg: JPEG }, { start: 4, end: 8, jpeg: JPEG }], ...patch,
});
const TALK = footage(asset('talk'), { sentences: SAID });
const RIDE = footage(asset('ride', { width: 3840, height: 1920, projection: 'equirect' }));
const SONG = footage(asset('song', { kind: 'audio', width: 0, height: 0, duration: 60 }), { moments: [] });
const FILES = [TALK, RIDE, SONG];

const speech = (from: number, to: number) => ({ clip: 0, type: 'speech', from, to, seconds: 0, subjectX: 50, subjectY: 50, look: 'none', lookEnd: 'none', framing: 'normal' });
const shot = (clip: number, moment: number, patch = {}) => ({ clip, type: 'shot', from: moment, to: moment, seconds: 2, subjectX: 50, subjectY: 50, look: 'none', lookEnd: 'none', framing: 'normal', ...patch });
const answer = (pieces: unknown[], patch = {}) => ({ name: 'Prueba', pieces, soundtrackClip: -1, soundtrackRole: 'none', missing: '', ...patch });
const plan = (pieces: unknown[], patch = {}): Plan => readPlan(answer(pieces, patch), FILES);
const project = FILES.reduce((p, f) => addAsset(p, f.asset), createProject());
const build = (value: Plan, subtitles = false) => assemble(project, FILES, value, ['horizontal'], { subtitles }).sequences[0];

describe('the answer of the provider', () => {
  test.each([
    ['a file that is not there', [shot(9, 0)]],
    ['a sentence that is not there', [speech(1, 7)]],
    ['sentences the wrong way round', [speech(2, 1)]],
    ['a moment that is not there', [shot(1, 5)]],
    ['speech from an audio file', [{ ...speech(0, 0), clip: 2 }]],
    ['nothing at all', []],
  ])('is refused when it points at %s', (_what, pieces) => {
    expect(() => plan(pieces)).toThrow(PlanError);
  });

  test('odd numbers are brought back into range and only an audio file can be the soundtrack', () => {
    const { pieces, soundtrack } = plan([shot(1, 0, { subjectX: 400, look: 'Z' })], { soundtrackClip: 0, soundtrackRole: 'music' });

    expect(pieces[0]).toMatchObject({ subjectX: 100, look: 'A', lookEnd: 'A' });
    expect(soundtrack).toBeNull();
  });
});

describe('the sequence', () => {
  test('follows the order of the plan without gaps, and consecutive sentences play uncut', () => {
    const { clips } = build(plan([shot(1, 0), speech(0, 0), speech(1, 1), speech(0, 0)]));

    expect(clips).toHaveLength(3);
    clips.slice(1).forEach((clip, i) => expect(clip.start).toBeCloseTo(clipEnd(clips[i])));
    expect(clips[1].in).toBeCloseTo(0.7);
    expect(clips[1].in + clips[1].duration).toBeCloseTo(6.25, 1);
  });

  test('music mutes the shots, not the voices, and ends with the picture', () => {
    const sequence = build(plan([shot(1, 0), speech(0, 0)], { soundtrackClip: 2, soundtrackRole: 'music' }));
    const [ride, talk, song] = sequence.clips;

    expect([ride.muted, talk.muted]).toEqual([true, false]);
    expect(song.volume).toBeLessThan(0.5);
    expect(clipEnd(song)).toBeCloseTo(clipEnd(talk));
    expect(sequenceDuration(sequence)).toBeCloseTo(clipEnd(talk));
  });

  test('a 360 shot looks where it was told and pans the short way round', () => {
    const [still, pan] = build(plan([shot(1, 0, { look: 'C', lookEnd: 'C', framing: 'wide' }), shot(1, 1, { look: 'H', lookEnd: 'A' })])).clips;

    expect(still.props).toMatchObject({ yaw: 90, fov: 110 });
    expect(still.keyframes.yaw).toBeUndefined();
    expect(pan.keyframes.yaw?.map((k) => k.v)).toEqual([315, 360]);
  });

  test('a subject to the right and below the middle of a view turns the camera right and down', () => {
    const [clip] = build(plan([shot(1, 0, { look: 'A', lookEnd: 'A', subjectX: 100, subjectY: 75 })])).clips;

    expect(clip.props.yaw).toBeCloseTo(45);
    expect(clip.props.pitch).toBeLessThan(-20);
  });

  test('subtitles follow the sentences to their new place', () => {
    const sequence = build(plan([speech(2, 2), speech(0, 0)]), true);
    const said = sequence.clips.filter((c) => c.source.type === 'text');

    expect(said.map((c) => (c.source.type === 'text' ? c.source.content : ''))).toEqual(['Tres.', 'Uno.']);
    expect(said[1].start).toBeGreaterThan(clipEnd(said[0]) - 1e-6);
  });

  test('one per shape, all in the project, with the shape in the name', () => {
    const result = assemble(project, FILES, plan([speech(0, 0)]), ['vertical', 'square'], { subtitles: false });

    expect(result.sequences.map((s) => [s.name, s.width, s.height])).toEqual([['Prueba · vertical', 1080, 1920], ['Prueba · cuadrado', 1080, 1080]]);
    expect(result.project.sequences).toHaveLength(3);
  });

  test('no clip reaches past the end of its file', () => {
    const short = footage(asset('short', { duration: 1.01 }), { moments: [{ start: 0, end: 1.01, jpeg: JPEG }] });
    const value = readPlan(answer([shot(0, 0, { seconds: 9 })]), [short]);
    const [clip] = assemble(addAsset(createProject(), short.asset), [short], value, ['horizontal'], { subtitles: false }).sequences[0].clips;

    expect(clip.in + clip.duration).toBeLessThanOrEqual(1.01);
  });

  test('its length is known before building it', () => {
    const value = plan([shot(1, 0), speech(0, 1)]);

    expect(lengthOf(value, FILES)).toBeCloseTo(sequenceDuration(build(value)), 1);
  });
});

describe('cropping', () => {
  const vertical = { width: 1080, height: 1920 };

  test('fills the frame and centres the subject', () => {
    const { scale, x, y } = cropFor(asset('a'), vertical, 60, 50);

    expect(scale).toBeCloseTo(316, 0);
    expect(x).toBeCloseTo(-31.6, 1);
    expect(y).toBe(0);
  });

  test('stops at the edge of the picture', () => {
    expect(cropFor(asset('a'), vertical, 0, 50).x).toBeCloseTo(108, 0);
  });

  test('an upright video in a wide frame is shown whole', () => {
    expect(cropFor(asset('a', vertical), { width: 1920, height: 1080 }, 50, 20)).toEqual({ scale: 100, x: 0, y: 0 });
  });
});

describe('the brief', () => {
  test('an answer that makes no sense leaves everything open', () => {
    expect(readBrief('what')).toEqual(EMPTY_BRIEF);
    expect(readBrief({ kind: 'opera', shapes: ['round', 'square'], maxSeconds: 0, question: ' ' })).toMatchObject({ kind: 'unknown', shapes: ['square'], maxSeconds: null, question: null, knowsPurpose: true });
  });

  test('without a destination the video keeps the shape most of it was shot in', () => {
    expect(shotShape([asset('a', { width: 1080, height: 1920 }), RIDE.asset, SONG.asset])).toBe('vertical');
    expect(shotShape([RIDE.asset])).toBe('horizontal');
  });
});

test('the provider gets the words, the sentences and one picture per moment', () => {
  const parts = planQuestion({ ...NO_ANSWERS, idea: 'un resumen' }, { ...EMPTY_BRIEF, maxSeconds: 30 }, FILES);
  const words = parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n');

  expect(parts.filter((p) => p.type === 'image')).toHaveLength(4);
  expect(words).toContain('un resumen');
  expect(words).toContain('30 seconds at most');
  expect(words).toContain('S1 [3.5-6.0] Dos.');
  expect(words).toContain('C1 "ride.mp4": 360 video');
});
