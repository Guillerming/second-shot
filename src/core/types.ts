/** How the pixels of a source are laid out. */
export type Projection = 'flat' | 'equirect' | 'dualfisheye';
/** Virtual lens used when reframing a 360 source. */
export type Lens = 'rect' | 'stereo';
export type TrackKind = 'video' | 'audio';

export const PROP_NAMES = [
  'yaw', 'pitch', 'roll', 'fov',
  'x', 'y', 'scale', 'rotation', 'opacity',
  'exposure', 'contrast', 'saturation', 'temperature',
] as const;
export type PropName = (typeof PROP_NAMES)[number];
export type PropValues = Readonly<Record<PropName, number>>;

/** A keyframe. `t` is in source seconds, so trimming a clip never shifts it. */
export interface Keyframe {
  readonly t: number;
  readonly v: number;
}

export interface Asset {
  readonly id: string;
  readonly name: string;
  /** Absolute path of the file on disk. */
  readonly path: string;
  readonly kind: 'video' | 'audio';
  readonly duration: number;
  /** Display size in pixels (after container rotation). 0 for audio. */
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly fps: number;
  readonly hasAudio: boolean;
  /** Number of decodable video tracks (2 for a raw dual-lens .insv). */
  readonly videoTracks: number;
  readonly codec: string;
  readonly projection: Projection;
  /** Field of view of each fisheye lens in degrees (dual fisheye only). */
  readonly lensFov: number;
  readonly lensSwap: boolean;
}

export interface Clip {
  readonly id: string;
  readonly assetId: string;
  readonly trackId: string;
  /** Position on the timeline, seconds. */
  readonly start: number;
  /** First source second used. */
  readonly in: number;
  readonly duration: number;
  readonly lens: Lens;
  readonly props: PropValues;
  readonly keyframes: Readonly<Partial<Record<PropName, readonly Keyframe[]>>>;
  /** Linear gain, 1 = unchanged. */
  readonly volume: number;
  readonly muted: boolean;
  readonly fadeIn: number;
  readonly fadeOut: number;
}

export interface Track {
  readonly id: string;
  readonly kind: TrackKind;
  readonly name: string;
  readonly muted: boolean;
}

export interface Sequence {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
}

export interface Project {
  readonly version: 1;
  readonly name: string;
  readonly sequence: Sequence;
  readonly assets: readonly Asset[];
  /** Top to bottom, as shown in the timeline. Upper video tracks cover lower ones. */
  readonly tracks: readonly Track[];
  readonly clips: readonly Clip[];
}
