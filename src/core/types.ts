/** How the pixels of a source are laid out. */
export type Projection = 'flat' | 'equirect' | 'dualfisheye';
/** Virtual lens used when reframing a 360 source. */
export type Lens = 'rect' | 'stereo';
export type TrackKind = 'video' | 'audio' | 'subtitle';
export type AssetKind = 'video' | 'audio' | 'image';

export const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'softlight', 'add', 'darken', 'lighten', 'difference'] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

export const PROP_NAMES = [
  'yaw', 'pitch', 'roll', 'fov',
  'x', 'y', 'scale', 'rotation', 'opacity',
  'exposure', 'brightness', 'contrast',
  'blacks', 'whites', 'gamma',
  'saturation', 'temperature', 'tint', 'hue',
  'colorize', 'colorizeHue',
  'filterAmount',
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
  readonly kind: AssetKind;
  /** Seconds. 0 for a still image, which lasts as long as its clip. */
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
  /** The camera it was shot with, whose colour correction it shares. */
  readonly cameraId: string | null;
}

/** How a title or a subtitle is drawn. Sizes are in pixels of the sequence. */
export interface TextStyle {
  readonly font: string;
  readonly size: number;
  readonly weight: number;
  readonly italic: boolean;
  readonly color: string;
  readonly align: 'left' | 'center' | 'right';
  readonly lineHeight: number;
  readonly tracking: number;
  /** Widest a line gets, as a percentage of the frame width. 0 never wraps. */
  readonly wrap: number;
  readonly strokeColor: string;
  readonly strokeWidth: number;
  /** 0 to 100. */
  readonly shadow: number;
  readonly boxColor: string;
  /** 0 to 100. 0 draws no box behind the text. */
  readonly boxOpacity: number;
  readonly boxPadding: number;
  readonly boxRadius: number;
}

/** What a clip shows. */
export type ClipSource =
  | { readonly type: 'asset'; readonly assetId: string }
  /** `style` null: a subtitle, drawn with the style of its track. */
  | { readonly type: 'text'; readonly content: string; readonly style: TextStyle | null }
  /** Shows nothing of its own: regrades everything underneath it. */
  | { readonly type: 'adjustment' }
  | { readonly type: 'sequence'; readonly sequenceId: string };

export interface MaskPoint {
  readonly x: number;
  readonly y: number;
  /** The outline curves through the point instead of turning a corner on it. */
  readonly smooth: boolean;
}

/** Positions and sizes are fractions of the frame (or of the clip, when the masks follow it): 0,0 is the top left. */
export type MaskShape =
  | { readonly type: 'rect'; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly rotation: number; readonly radius: number }
  | { readonly type: 'ellipse'; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly rotation: number }
  | { readonly type: 'path'; readonly points: readonly MaskPoint[] }
  /** A greyscale picture: white shows, black hides. */
  | { readonly type: 'image'; readonly assetId: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly rotation: number };

export type MaskMode = 'add' | 'subtract' | 'intersect';

export interface Mask {
  readonly id: string;
  readonly name: string;
  readonly shape: MaskShape;
  readonly mode: MaskMode;
  readonly invert: boolean;
  /** Softness of the edge, as a percentage of the frame height. */
  readonly feather: number;
  /** 0 to 100. */
  readonly opacity: number;
}

export interface Clip {
  readonly id: string;
  readonly trackId: string;
  readonly source: ClipSource;
  /** Position on the timeline, seconds. */
  readonly start: number;
  /** First source second used. */
  readonly in: number;
  /** Seconds it takes on the timeline. */
  readonly duration: number;
  /** How fast the source runs: 1 as shot, 2 twice as fast, 0.5 at half speed. Picture and sound alike. */
  readonly speed: number;
  readonly lens: Lens;
  readonly props: PropValues;
  readonly keyframes: Readonly<Partial<Record<PropName, readonly Keyframe[]>>>;
  readonly blend: BlendMode;
  readonly masks: readonly Mask[];
  /** The masks move, scale and turn with the clip instead of staying put on the frame. */
  readonly masksFollow: boolean;
  /** Id of a built-in filter or of a LUT of the project. */
  readonly filter: string | null;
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
  /** Subtitle tracks only: how every subtitle on the track is drawn. */
  readonly textStyle: TextStyle | null;
}

export interface Sequence {
  readonly id: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  /** Top to bottom, as shown in the timeline. Upper video tracks cover lower ones. */
  readonly tracks: readonly Track[];
  readonly clips: readonly Clip[];
}

/** Colour correction shared by every file from one camera, applied before anything else. */
export interface CameraProfile {
  readonly id: string;
  readonly name: string;
  readonly exposure: number;
  readonly contrast: number;
  readonly saturation: number;
  readonly temperature: number;
  readonly tint: number;
  /** Conversion table applied first (a log to Rec. 709 LUT from the maker, for instance). */
  readonly lut: string | null;
}

/** A colour table loaded from a .cube file. */
export interface Lut {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

export interface Project {
  readonly version: 2;
  readonly name: string;
  readonly assets: readonly Asset[];
  /** At least one. The first is the one a project opens on. */
  readonly sequences: readonly Sequence[];
  readonly cameras: readonly CameraProfile[];
  readonly luts: readonly Lut[];
}
