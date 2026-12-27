export const BINS = 256;

/** How many pixels of a picture have each level, per channel and for their brightness. */
export interface Histogram {
  readonly red: Uint32Array;
  readonly green: Uint32Array;
  readonly blue: Uint32Array;
  readonly luma: Uint32Array;
  /** Pixels counted. Those that show nothing (transparent) are left out. */
  readonly count: number;
}

/** A pixel less covered than this shows too little of the picture to count. */
const MIN_ALPHA = 128;

/**
 * Counts the levels of a picture given as RGBA bytes with the colour already multiplied
 * by the alpha, which is how the compositor keeps its surfaces.
 */
export function histogramOf(pixels: Uint8Array | Uint8ClampedArray): Histogram {
  const red = new Uint32Array(BINS);
  const green = new Uint32Array(BINS);
  const blue = new Uint32Array(BINS);
  const luma = new Uint32Array(BINS);
  let count = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    if (alpha < MIN_ALPHA) continue;
    const scale = 255 / alpha;
    const r = Math.min(255, Math.round(pixels[i] * scale));
    const g = Math.min(255, Math.round(pixels[i + 1] * scale));
    const b = Math.min(255, Math.round(pixels[i + 2] * scale));
    red[r]++;
    green[g]++;
    blue[b]++;
    luma[Math.min(255, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b))]++;
    count++;
  }
  return { red, green, blue, luma, count };
}

/**
 * The height to draw the tallest bar at. A picture with a lot of pure black or pure white
 * has one bar far taller than the rest: scaling to it would flatten everything else, so
 * the two ends are left out and allowed to run off the top.
 */
export function histogramPeak(histogram: Histogram): number {
  let peak = 1;
  for (const channel of [histogram.red, histogram.green, histogram.blue, histogram.luma]) {
    for (let level = 1; level < BINS - 1; level++) peak = Math.max(peak, channel[level]);
  }
  return peak;
}
