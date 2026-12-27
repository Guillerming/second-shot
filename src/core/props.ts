import type { PropName, PropValues, TextStyle } from './types';

export type PropGroup = 'view' | 'transform' | 'light' | 'levels' | 'color' | 'tone';

export interface PropMeta {
  readonly label: string;
  readonly group: PropGroup;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit: string;
  readonly def: number;
}

export const PROPS: Readonly<Record<PropName, PropMeta>> = {
  yaw: { label: 'Giro', group: 'view', min: -3600, max: 3600, step: 0.5, unit: '°', def: 0 },
  pitch: { label: 'Inclinación', group: 'view', min: -90, max: 90, step: 0.5, unit: '°', def: 0 },
  roll: { label: 'Alabeo', group: 'view', min: -180, max: 180, step: 0.5, unit: '°', def: 0 },
  fov: { label: 'Campo de visión', group: 'view', min: 20, max: 320, step: 0.5, unit: '°', def: 100 },
  x: { label: 'Posición X', group: 'transform', min: -200, max: 200, step: 0.1, unit: '%', def: 0 },
  y: { label: 'Posición Y', group: 'transform', min: -200, max: 200, step: 0.1, unit: '%', def: 0 },
  scale: { label: 'Escala', group: 'transform', min: 1, max: 1000, step: 0.5, unit: '%', def: 100 },
  rotation: { label: 'Rotación', group: 'transform', min: -3600, max: 3600, step: 0.5, unit: '°', def: 0 },
  opacity: { label: 'Opacidad', group: 'transform', min: 0, max: 100, step: 1, unit: '%', def: 100 },
  exposure: { label: 'Exposición', group: 'light', min: -4, max: 4, step: 0.02, unit: 'EV', def: 0 },
  brightness: { label: 'Brillo', group: 'light', min: -100, max: 100, step: 1, unit: '', def: 0 },
  contrast: { label: 'Contraste', group: 'light', min: -100, max: 100, step: 1, unit: '', def: 0 },
  blacks: { label: 'Negros', group: 'levels', min: 0, max: 95, step: 0.5, unit: '%', def: 0 },
  whites: { label: 'Blancos', group: 'levels', min: 0, max: 95, step: 0.5, unit: '%', def: 0 },
  gamma: { label: 'Medios tonos', group: 'levels', min: 0.2, max: 5, step: 0.01, unit: '', def: 1 },
  saturation: { label: 'Saturación', group: 'color', min: -100, max: 100, step: 1, unit: '', def: 0 },
  temperature: { label: 'Temperatura', group: 'color', min: -100, max: 100, step: 1, unit: '', def: 0 },
  tint: { label: 'Matiz verde-magenta', group: 'color', min: -100, max: 100, step: 1, unit: '', def: 0 },
  hue: { label: 'Tono', group: 'color', min: -180, max: 180, step: 1, unit: '°', def: 0 },
  colorize: { label: 'Coloración', group: 'tone', min: 0, max: 100, step: 1, unit: '%', def: 0 },
  colorizeHue: { label: 'Color del tinte', group: 'tone', min: 0, max: 360, step: 1, unit: '°', def: 30 },
  filterAmount: { label: 'Intensidad del filtro', group: 'tone', min: 0, max: 100, step: 1, unit: '%', def: 100 },
};

/** Properties that change the colour of the picture. */
export const COLOR_GROUPS: readonly PropGroup[] = ['light', 'levels', 'color', 'tone'];

/** The widest rectilinear view that still looks like a lens and not a smear. */
export const MAX_RECT_FOV = 150;

export const DEFAULT_PROPS: PropValues = Object.fromEntries(
  Object.entries(PROPS).map(([name, meta]) => [name, meta.def]),
) as PropValues;

export function clampProp(name: PropName, value: number): number {
  const { min, max } = PROPS[name];
  return Math.min(max, Math.max(min, value));
}

export const DEFAULT_TITLE_STYLE: TextStyle = {
  font: 'IBM Plex Sans Variable',
  size: 96,
  weight: 600,
  italic: false,
  color: '#ffffff',
  align: 'center',
  lineHeight: 1.15,
  tracking: 0,
  wrap: 86,
  strokeColor: '#000000',
  strokeWidth: 0,
  shadow: 35,
  boxColor: '#000000',
  boxOpacity: 0,
  boxPadding: 24,
  boxRadius: 8,
};

export const DEFAULT_SUBTITLE_STYLE: TextStyle = {
  ...DEFAULT_TITLE_STYLE,
  size: 52,
  weight: 500,
  wrap: 80,
  shadow: 0,
  boxOpacity: 70,
  boxPadding: 14,
  boxRadius: 6,
};

/** Where subtitles sit by default: the Y position of a clip, as a percentage of the frame height. */
export const SUBTITLE_Y = 38;
