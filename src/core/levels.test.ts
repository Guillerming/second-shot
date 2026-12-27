import { describe, expect, test } from 'vitest';
import { BINS, histogramOf, histogramPeak } from './histogram';
import { autoLevels, beforeLevels, blackPoint, gammaAt, midPoint, whitePoint } from './levels';
import { DEFAULT_PROPS } from './props';
import { createClip } from './timeline';

describe('levels', () => {
  test('untouched levels span the whole range, with middle grey in the middle', () => {
    const levels = { blacks: 0, whites: 0, gamma: 1 };
    expect([blackPoint(levels), midPoint(levels), whitePoint(levels)]).toEqual([0, 0.5, 1]);
  });

  test('lifting the mid tones moves the middle point towards the blacks', () => {
    expect(midPoint({ blacks: 0, whites: 0, gamma: 2 })).toBe(0.25);
    expect(midPoint({ blacks: 20, whites: 20, gamma: 1 })).toBeCloseTo(0.5);
    expect(midPoint({ blacks: 20, whites: 0, gamma: 2 })).toBeCloseTo(0.4);
  });

  test('the gamma for a middle point is the one that puts the middle point back there', () => {
    for (const levels of [{ blacks: 0, whites: 0, gamma: 2 }, { blacks: 10, whites: 30, gamma: 0.6 }, { blacks: 40, whites: 5, gamma: 3.2 }]) {
      expect(gammaAt(levels, midPoint(levels))).toBeCloseTo(levels.gamma);
    }
  });

  test('a clip before its levels keeps exposure and balance and drops what comes after', () => {
    const base = createClip({ type: 'asset', assetId: 'a' }, 't', 0, 5);
    const graded = {
      ...base, filter: 'flat', blend: 'multiply' as const, fadeIn: 1,
      props: { ...DEFAULT_PROPS, exposure: 1, temperature: 20, blacks: 10, gamma: 2, contrast: 40, opacity: 30 },
      keyframes: { exposure: [{ t: 0, v: 1 }], gamma: [{ t: 0, v: 2 }] },
    };

    const before = beforeLevels(graded);

    expect(before.props).toEqual({ ...DEFAULT_PROPS, exposure: 1, temperature: 20 });
    expect(Object.keys(before.keyframes)).toEqual(['exposure']);
    expect(before).toMatchObject({ filter: null, blend: 'normal', fadeIn: 0 });
  });
});

describe('automatic levels', () => {
  const picture = (levels: number[]) => histogramOf(new Uint8Array(levels.flatMap((v) => [v, v, v, 255])));

  test('puts the black and the white point where the picture starts and ends', () => {
    const flat = picture(Array.from({ length: 400 }, (_, i) => 51 + Math.round((i / 399) * 153)));

    expect(autoLevels(flat)).toEqual({ blacks: 20.5, whites: 20.5 });
  });

  test('a few stray pixels do not count as the darkest or the brightest', () => {
    const withSpecks = picture([0, 255, ...Array.from({ length: 1000 }, () => 128)]);

    const { blacks, whites } = autoLevels(withSpecks);

    expect(blacks).toBe(50);
    expect(whites).toBeLessThanOrEqual(48);
    expect(blacks + whites).toBeLessThanOrEqual(98);
  });

  test('a picture that already fills the range, or no picture at all, is left alone', () => {
    expect(autoLevels(picture(Array.from({ length: 300 }, (_, i) => [0, 128, 255][i % 3])))).toEqual({ blacks: 0, whites: 0 });
    expect(autoLevels(picture([]))).toEqual({ blacks: 0, whites: 0 });
  });
});

describe('histogram', () => {
  test('counts each channel and the brightness of every pixel', () => {
    const histogram = histogramOf(new Uint8Array([255, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255]));

    expect(histogram.count).toBe(3);
    expect([histogram.red[255], histogram.red[0], histogram.green[0], histogram.blue[255]]).toEqual([2, 1, 2, 1]);
    expect([histogram.luma[0], histogram.luma[54], histogram.luma[255]]).toEqual([1, 1, 1]);
  });

  test('leaves out what shows nothing and reads half covered pixels at their true colour', () => {
    const histogram = histogramOf(new Uint8Array([0, 0, 0, 0, 100, 60, 0, 204]));

    expect(histogram.count).toBe(1);
    expect([histogram.red[125], histogram.green[75], histogram.blue[0]]).toEqual([1, 1, 1]);
  });

  test('a wall of pure black does not flatten the rest of the drawing', () => {
    const pixels = new Uint8Array(4 * 1000).fill(0).map((_, i) => (i % 4 === 3 ? 255 : 0));
    pixels.set([90, 90, 90, 255, 90, 90, 90, 255], 0);

    const histogram = histogramOf(pixels);

    expect(histogram.luma[0]).toBe(998);
    expect(histogramPeak(histogram)).toBe(2);
    expect(histogram.luma.length).toBe(BINS);
  });
});
