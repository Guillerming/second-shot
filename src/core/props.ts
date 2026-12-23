import type { PropName, PropValues } from './types';

export type PropGroup = 'view' | 'transform' | 'color';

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
  exposure: { label: 'Exposición', group: 'color', min: -4, max: 4, step: 0.02, unit: 'EV', def: 0 },
  contrast: { label: 'Contraste', group: 'color', min: -100, max: 100, step: 1, unit: '', def: 0 },
  saturation: { label: 'Saturación', group: 'color', min: -100, max: 100, step: 1, unit: '', def: 0 },
  temperature: { label: 'Temperatura', group: 'color', min: -100, max: 100, step: 1, unit: '', def: 0 },
};

/** The widest rectilinear view that still looks like a lens and not a smear. */
export const MAX_RECT_FOV = 150;

export const DEFAULT_PROPS: PropValues = Object.fromEntries(
  Object.entries(PROPS).map(([name, meta]) => [name, meta.def]),
) as PropValues;

export function clampProp(name: PropName, value: number): number {
  const { min, max } = PROPS[name];
  return Math.min(max, Math.max(min, value));
}
