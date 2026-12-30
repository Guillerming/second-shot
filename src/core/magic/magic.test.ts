import { describe, expect, test } from 'vitest';
import { momentsOf, shareOut } from './footage';
import { createListener } from './listening';
import { sentencesFrom } from './sentences';
import { beatsOf, loudnessOf, quietest, spanOf } from './sound';

const RATE = 16_000;
/** Sound that is loud except in the given stretches. */
const soundWith = (seconds: number, silences: readonly (readonly [number, number])[]) => loudnessOf(
  Float32Array.from({ length: seconds * RATE }, (_, i) => (silences.some(([a, b]) => i / RATE >= a && i / RATE < b) ? 0 : i % 2 ? 0.3 : -0.3)), RATE);

describe('sentences', () => {
  test('a segment with two sentences is split and one sentence over two segments is joined', () => {
    const result = sentencesFrom([{ start: 0, end: 4, text: 'Hola a todos. Hoy vamos' }, { start: 4, end: 6, text: 'a Boticas.' }]);

    expect(result.map((s) => s.text)).toEqual(['Hola a todos.', 'Hoy vamos a Boticas.']);
    expect(result[0].end).toBeCloseTo(result[1].start);
    expect(result[1].end).toBe(6);
  });

  test('a long pause ends a sentence without a full stop', () => {
    expect(sentencesFrom([{ start: 0, end: 1, text: 'vale' }, { start: 4, end: 5, text: 'otra cosa' }])).toHaveLength(2);
  });
});

describe('cuts', () => {
  const sentences = [{ start: 0.5, end: 2, text: 'a' }, { start: 2, end: 4, text: 'b' }, { start: 4.4, end: 6, text: 'c' }];

  test('go to the pause, even when the text only gives a rough idea of where it is', () => {
    const loudness = soundWith(7, [[2.3, 2.5], [4.05, 4.35]]);

    const span = spanOf({ sentences, cuts: [], loudness, duration: 7 }, 1, 1);

    expect(span.start).toBeGreaterThan(2.3);
    expect(span.start).toBeLessThan(2.5);
    expect(span.end).toBeGreaterThan(4.05);
    expect(span.end).toBeLessThan(4.35);
  });

  test('go to the change of shot when there is one in the pause', () => {
    expect(spanOf({ sentences, cuts: [4.21], loudness: soundWith(7, []), duration: 7 }, 1, 1).end).toBe(4.21);
  });

  test('ignore a change of shot in the middle of a sentence that stays', () => {
    const loudness = soundWith(7, [[4.05, 4.35]]);

    expect(spanOf({ sentences, cuts: [3.4, 5.2], loudness, duration: 7 }, 1, 1).end).toBeGreaterThan(4.05);
    expect(spanOf({ sentences, cuts: [5.2], loudness, duration: 7 }, 2, 2).start).toBeLessThan(4.45);
  });

  test('never leave the file', () => {
    expect(spanOf({ sentences: [{ start: 0.1, end: 1, text: 'a' }], cuts: [], loudness: null, duration: 1.1 }, 0, 0)).toEqual({ start: 0, end: 1.1 });
  });

  test('the quietest point of silence is inside it', () => {
    expect(quietest(soundWith(3, [[1, 1.4]]), 0, 3)).toBeCloseTo(1.06, 1);
  });
});

test('beats are found where the music hits', () => {
  const hits = [0.5, 1, 1.5, 2];
  const samples = Float32Array.from({ length: 3 * RATE }, (_, i) => {
    const since = Math.min(...hits.map((t) => i / RATE - t).filter((d) => d >= 0), 9);
    return (i % 2 ? 1 : -1) * Math.max(0.02, 0.8 * Math.exp(-since * 20));
  });

  const beats = beatsOf(loudnessOf(samples, RATE));

  expect(beats).toHaveLength(4);
  beats.forEach((beat, i) => expect(Math.abs(beat - hits[i])).toBeLessThan(0.05));
});

describe('moments', () => {
  test('never cross a change of shot and stay within what is asked for', () => {
    const moments = momentsOf(20, [5, 6], 6);

    expect(moments.length).toBeLessThanOrEqual(6);
    for (const { start, end } of moments) expect([5, 6].some((cut) => cut > start + 1e-9 && cut < end - 1e-9)).toBe(false);
  });

  test('the longest shots win when there are too many', () => {
    expect(momentsOf(10, [1, 8], 1)).toEqual([{ start: 1, end: 8 }]);
  });

  test('a still has a single one, without length', () => {
    expect(momentsOf(0, [], 5)).toEqual([{ start: 0, end: 0 }]);
  });

  test('every file gets a look before the long ones get more', () => {
    expect(shareOut(10, [1, 1, 98])).toEqual([1, 1, 7]);
    expect(shareOut(2, [5, 5, 5])).toEqual([1, 1, 0]);
  });
});

describe('listening', () => {
  const run = (levels: readonly number[], options = { silence: 1, longest: 60 }) => {
    const listener = createListener(options);
    return levels.map((level) => listener.hear(level, 0.1));
  };
  const times = (count: number, level: number) => Array.from({ length: count }, () => level);

  test('waits for a voice, lets it pause and ends after the silence', () => {
    const heard = run([...times(10, 0.002), ...times(8, 0.1), ...times(5, 0.002), ...times(8, 0.1), ...times(11, 0.002)]);

    expect(heard[9]).toBe('waiting');
    expect(heard[22]).toBe('talking');
    expect(heard.at(-1)).toBe('done');
    expect(heard.indexOf('done')).toBeGreaterThan(38);
  });

  test('the hum of a noisy room is not a voice', () => {
    expect(run(times(100, 0.03)).every((state) => state === 'waiting')).toBe(true);
  });

  test('a knock is not a voice', () => {
    expect(run([...times(5, 0.002), 0.4, ...times(20, 0.002)]).at(-1)).toBe('waiting');
  });

  test('somebody who never stops is stopped', () => {
    const levels = times(40, 0.002).flatMap((q, i) => (i < 2 ? [q] : [0.2, 0.2]));

    expect(run(levels, { silence: 1, longest: 3 })).toContain('done');
  });
});
