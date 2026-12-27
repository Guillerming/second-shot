import { PROPS } from './props';
import type { PropValues } from './types';

export type Rgb = readonly [number, number, number];

/** A colour correction, in the same units as the clip properties of the same names. */
export interface Grade {
  readonly exposure: number;
  readonly brightness: number;
  readonly contrast: number;
  readonly blacks: number;
  readonly whites: number;
  readonly gamma: number;
  readonly saturation: number;
  readonly temperature: number;
  readonly tint: number;
  readonly hue: number;
  readonly colorize: number;
  readonly colorizeHue: number;
}

export const GRADE_NAMES = [
  'exposure', 'brightness', 'contrast', 'blacks', 'whites', 'gamma', 'saturation', 'temperature', 'tint', 'hue', 'colorize', 'colorizeHue',
] as const satisfies readonly (keyof Grade)[];

export const NEUTRAL_GRADE: Grade = Object.fromEntries(GRADE_NAMES.map((name) => [name, PROPS[name].def])) as unknown as Grade;

export const gradeOf = (props: PropValues): Grade => props;

export const isNeutral = (grade: Grade): boolean => GRADE_NAMES.every((name) => grade[name] === NEUTRAL_GRADE[name] || (name === 'colorizeHue' && grade.colorize === 0));

/** How much one step of temperature or tint moves a channel. */
const BALANCE_STRENGTH = 0.18;
/** Brightness of 100 adds half the range. */
const BRIGHTNESS_RANGE = 0.5;
const LUMA: Rgb = [0.2126, 0.7152, 0.0722];
const luma = (c: Rgb): number => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const fract = (value: number): number => value - Math.floor(value);

/** The numbers the shaders take for a grade: three groups of four. Keep in step with GRADE_GLSL. */
export function gradeUniforms(grade: Grade): [number[], number[], number[]] {
  return [
    [grade.exposure, (grade.brightness / 100) * BRIGHTNESS_RANGE, grade.contrast / 100, grade.saturation / 100],
    [grade.temperature / 100, grade.tint / 100, (grade.hue * Math.PI) / 180, grade.gamma],
    [grade.blacks / 100, grade.whites / 100, grade.colorize / 100, grade.colorizeHue / 360],
  ];
}

/** The pure colour of a hue (0..1), softened towards white. */
function toneOf(hue: number): Rgb {
  const channel = (offset: number) => mix(1, clamp01(Math.abs(fract(hue + offset) * 6 - 3) - 1), 0.65);
  return [channel(0), channel(2 / 3), channel(1 / 3)];
}

/** Applies a grade to one colour (channels 0..1). The same steps, in the same order, as the shader. */
export function gradeColor(color: Rgb, grade: Grade): Rgb {
  const [a, b, k] = gradeUniforms(grade);
  const gain = 2 ** a[0];
  let c: number[] = [
    color[0] * gain * (1 + BALANCE_STRENGTH * b[0]),
    color[1] * gain * (1 - BALANCE_STRENGTH * b[1]),
    color[2] * gain * (1 - BALANCE_STRENGTH * b[0]),
  ];
  const low = k[0];
  const high = 1 - k[1];
  c = c.map((v) => Math.max(0, (v - low) / Math.max(high - low, 1e-3)) ** (1 / b[3]));
  c = c.map((v) => (v + a[1] - 0.5) * (1 + a[2]) + 0.5);
  const grey = luma(c as unknown as Rgb);
  c = c.map((v) => mix(grey, v, 1 + a[3]));
  if (Math.abs(b[2]) > 1e-4) {
    // Turn the colour around the grey axis.
    const cos = Math.cos(b[2]);
    const sin = Math.sin(b[2]);
    const sum = (c[0] + c[1] + c[2]) / 3;
    const cross = [(c[2] - c[1]), (c[0] - c[2]), (c[1] - c[0])].map((v) => v / Math.sqrt(3));
    c = c.map((v, i) => v * cos + cross[i] * sin + sum * (1 - cos));
  }
  if (k[2] > 0) {
    const light = clamp01(luma(c as unknown as Rgb));
    const tone = toneOf(k[3]);
    c = c.map((v, i) => mix(v, light < 0.5 ? 2 * light * tone[i] : 1 - 2 * (1 - light) * (1 - tone[i]), k[2]));
  }
  return [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])];
}

export interface Filter {
  readonly id: string;
  readonly name: string;
  readonly apply: (color: Rgb) => Rgb;
}

const graded = (patch: Partial<Grade>) => (color: Rgb): Rgb => gradeColor(color, { ...NEUTRAL_GRADE, ...patch });
const lifted = (floor: number, ceiling: number, then: (color: Rgb) => Rgb) => (color: Rgb): Rgb => {
  const c = then(color);
  return [mix(floor, ceiling, c[0]), mix(floor, ceiling, c[1]), mix(floor, ceiling, c[2])];
};

/** Looks that ship with the app. Each is baked into a colour table the first time it is used. */
export const FILTERS: readonly Filter[] = [
  { id: 'flat', name: 'Plano (para etalonar después)', apply: lifted(0.07, 0.93, graded({ contrast: -42, saturation: -32 })) },
  { id: 'warm', name: 'Cálido', apply: graded({ temperature: 38, saturation: 8, contrast: 6 }) },
  { id: 'cool', name: 'Frío', apply: graded({ temperature: -38, saturation: -4, contrast: 6 }) },
  { id: 'vivid', name: 'Vívido', apply: graded({ saturation: 38, contrast: 16 }) },
  { id: 'faded', name: 'Desvaído', apply: lifted(0.09, 0.96, graded({ contrast: -14, saturation: -22 })) },
  {
    id: 'cinema',
    name: 'Cine (sombras frías, luces cálidas)',
    apply: (color) => {
      const c = gradeColor(color, { ...NEUTRAL_GRADE, contrast: 12, saturation: -6 });
      const lean = (luma(c) - 0.5) * 0.16;
      return [clamp01(c[0] + lean), c[1], clamp01(c[2] - lean)];
    },
  },
  { id: 'night', name: 'Noche', apply: graded({ exposure: -0.9, temperature: -48, saturation: -28, contrast: 10 }) },
  { id: 'sepia', name: 'Sepia', apply: graded({ colorize: 100, colorizeHue: 34, contrast: 4 }) },
  { id: 'mono', name: 'Blanco y negro', apply: graded({ saturation: -100, contrast: 8 }) },
  { id: 'mono-hard', name: 'Blanco y negro duro', apply: graded({ saturation: -100, contrast: 48 }) },
];

/** A colour table: `size` steps per channel, four floats per entry, red changing fastest. */
export interface LutData {
  readonly size: number;
  readonly data: Float32Array;
}

const BAKED_SIZE = 25;

export function bakeLut(apply: (color: Rgb) => Rgb, size = BAKED_SIZE): LutData {
  const data = new Float32Array(size ** 3 * 4);
  const last = size - 1;
  let offset = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const out = apply([r / last, g / last, b / last]);
        data[offset++] = out[0];
        data[offset++] = out[1];
        data[offset++] = out[2];
        data[offset++] = 1;
      }
    }
  }
  return { size, data };
}

export class LutError extends Error {}

const MAX_LUT_SIZE = 129;

/** Reads a .cube file (the 3D kind, with values from 0 to 1). */
export function parseCube(text: string): LutData {
  let size = 0;
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [word, ...rest] = line.split(/\s+/);
    if (word === 'LUT_3D_SIZE') size = Number(rest[0]);
    else if (word === 'LUT_1D_SIZE') throw new LutError('Es una tabla de una dimensión; hace falta una 3D.');
    else if (/^[-+.\d]/.test(word)) values.push(Number(word), Number(rest[0]), Number(rest[1]));
  }
  if (!Number.isInteger(size) || size < 2 || size > MAX_LUT_SIZE) throw new LutError('El archivo no dice un tamaño de tabla válido.');
  if (values.length !== size ** 3 * 3 || values.some((v) => !Number.isFinite(v))) throw new LutError('La tabla no tiene los valores que anuncia.');
  const data = new Float32Array(size ** 3 * 4);
  for (let i = 0; i < size ** 3; i++) {
    data.set([values[i * 3], values[i * 3 + 1], values[i * 3 + 2], 1], i * 4);
  }
  return { size, data };
}

/** What an image looks like on average: enough to bring another one close to it. */
export interface ColorStats {
  readonly mean: Rgb;
  /** Spread of brightness: how much contrast there is. */
  readonly spread: number;
  /** Average distance of each colour from its grey: how saturated it is. */
  readonly chroma: number;
}

/** The part of a camera profile that the matching works out. */
export type Correction = Pick<Grade, 'exposure' | 'contrast' | 'saturation' | 'temperature' | 'tint'>;

export const NO_CORRECTION: Correction = { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0 };

/** Measures pixels given as RGBA bytes, optionally after a correction. */
export function measure(pixels: Uint8ClampedArray | Uint8Array, correction: Correction = NO_CORRECTION): ColorStats {
  const grade = { ...NEUTRAL_GRADE, ...correction };
  const plain = isNeutral(grade);
  const count = pixels.length / 4;
  const sum = [0, 0, 0];
  let lightSum = 0;
  let lightSquares = 0;
  let chroma = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const source: Rgb = [pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255];
    const c = plain ? source : gradeColor(source, grade);
    const light = luma(c);
    sum[0] += c[0];
    sum[1] += c[1];
    sum[2] += c[2];
    lightSum += light;
    lightSquares += light * light;
    chroma += (Math.abs(c[0] - light) + Math.abs(c[1] - light) + Math.abs(c[2] - light)) / 3;
  }
  const meanLight = lightSum / count;
  return {
    mean: [sum[0] / count, sum[1] / count, sum[2] / count],
    spread: Math.sqrt(Math.max(0, lightSquares / count - meanLight * meanLight)),
    chroma: chroma / count,
  };
}

const MATCH_ROUNDS = 6;
const FLOOR = 1e-4;
const within = (name: keyof Correction, value: number): number => Math.min(PROPS[name].max, Math.max(PROPS[name].min, value));
const warmth = (stats: ColorStats): number => Math.max(stats.mean[0], FLOOR) / Math.max(stats.mean[2], FLOOR);
const greenness = (stats: ColorStats): number => Math.max(stats.mean[1], FLOOR) / Math.max((stats.mean[0] + stats.mean[2]) / 2, FLOOR);

/** One adjustment per control, each from a fresh measurement so they do not fight each other. */
const MATCH_STEPS: readonly ((now: ColorStats, reference: ColorStats, current: Correction) => Partial<Correction>)[] = [
  (now, reference, c) => ({ contrast: ((1 + c.contrast / 100) * (reference.spread / Math.max(now.spread, FLOOR)) - 1) * 100 }),
  (now, reference, c) => ({ saturation: ((1 + c.saturation / 100) * (reference.chroma / Math.max(now.chroma, FLOOR)) - 1) * 100 }),
  (now, reference, c) => {
    const ratio = warmth(reference) / warmth(now);
    return { temperature: c.temperature + ((ratio - 1) / (BALANCE_STRENGTH * (ratio + 1))) * 100 };
  },
  (now, reference, c) => ({ tint: c.tint + ((1 - greenness(reference) / greenness(now)) / BALANCE_STRENGTH) * 100 }),
  (now, reference, c) => ({ exposure: c.exposure + Math.log2(Math.max(luma(reference.mean), FLOOR) / Math.max(luma(now.mean), FLOOR)) }),
];

/**
 * Works out the correction that brings `pixels` close to the reference: same brightness,
 * same white balance, similar contrast and saturation. An approximation by design, found
 * by correcting, measuring again and adjusting a few times.
 */
export function matchCorrection(pixels: Uint8ClampedArray | Uint8Array, reference: ColorStats): Correction {
  let correction = NO_CORRECTION;
  for (let round = 0; round < MATCH_ROUNDS; round++) {
    for (const step of MATCH_STEPS) {
      const patch = step(measure(pixels, correction), reference, correction);
      const [name, value] = Object.entries(patch)[0] as [keyof Correction, number];
      correction = { ...correction, [name]: within(name, value) };
    }
  }
  const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;
  return {
    exposure: round(correction.exposure, 2),
    contrast: round(correction.contrast, 0),
    saturation: round(correction.saturation, 0),
    temperature: round(correction.temperature, 0),
    tint: round(correction.tint, 0),
  };
}

/** Average of several measurements, each counting the same. */
export function averageStats(list: readonly ColorStats[]): ColorStats {
  const mean = (pick: (stats: ColorStats) => number) => list.reduce((sum, stats) => sum + pick(stats), 0) / list.length;
  return { mean: [mean((s) => s.mean[0]), mean((s) => s.mean[1]), mean((s) => s.mean[2])], spread: mean((s) => s.spread), chroma: mean((s) => s.chroma) };
}
