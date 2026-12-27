import { NEUTRAL_GRADE, gradeOf } from '../core/color';
import { evaluateAll } from '../core/keyframes';
import { beforeLevels } from '../core/levels';
import { MAX_NESTING, findAsset, findCamera, findSequence, masksFollowClip } from '../core/project';
import { DEFAULT_SUBTITLE_STYLE } from '../core/props';
import { clipEnd, clipsAt, fadeFactor, findTrack, sourceTime } from '../core/timeline';
import type { Asset, Clip, Project, PropValues, Sequence, TextStyle } from '../core/types';
import { FrameCursor } from '../media/frameCursor';
import type { MediaLibrary } from '../media/library';
import type { LutLibrary } from '../media/luts';
import { Compositor, type DrawLayer, type PictureLayer, type Surface } from './compositor';
import { Resources } from './resources';

/** A clip this close to starting (seconds) gets its decoder warmed up. */
const PREROLL = 1.5;
/** Text is drawn sharper than the frame when it is scaled up, up to this many times. */
const MAX_TEXT_OVERSAMPLE = 4;
const MAX_SURFACE_SIDE = 4096;

export interface RenderOptions {
  /** Whether subtitle tracks are drawn on the picture. */
  readonly subtitles: boolean;
}

interface Slot {
  readonly cursor: FrameCursor;
  readonly texture: WebGLTexture;
  uploaded: number;
}

/** A clip that shows at the time being drawn, with what it needs to become a layer. */
type Shown = { readonly clip: Clip; readonly key: string; readonly time: number } & (
  | { readonly kind: 'video' | 'image'; readonly asset: Asset }
  | { readonly kind: 'text'; readonly content: string; readonly style: TextStyle }
  | { readonly kind: 'adjustment' }
  | { readonly kind: 'sequence'; readonly inner: Sequence; readonly shown: readonly Shown[] }
);

/** Longest side, in pixels, of the copy of the picture that is measured. */
const PROBE_SIDE = 256;

/** Turns "this sequence at time t" into pixels: picks clips, feeds their decoders, draws. */
export class FrameRenderer {
  readonly compositor: Compositor;
  private readonly resources: Resources;
  private slots = new Map<string, Slot>();
  private bare = new WeakMap<Clip, Clip>();

  constructor(
    canvas: HTMLCanvasElement | OffscreenCanvas,
    private readonly media: MediaLibrary,
    luts: LutLibrary,
    private readonly onFrameReady: () => void = () => {},
  ) {
    this.compositor = new Compositor(canvas);
    this.resources = new Resources(this.compositor, media, luts, onFrameReady);
  }

  /** Draws right away with whatever frames are decoded; missing ones trigger `onFrameReady`. */
  render(project: Project, sequenceId: string, time: number, options: RenderOptions, preroll = false): void {
    const sequence = findSequence(project, sequenceId);
    if (!sequence) return;
    const shown = this.shown(project, sequence, time, '', 0, options);
    this.eachVideo(shown, (item, slots) => slots.forEach((slot) => slot.cursor.request(sourceTime(item.clip, item.time))));
    this.tend(project, sequence, time, preroll);
    this.draw(project, sequence, shown);
  }

  /** Waits for the exact frame of every visible clip, then draws (export path). */
  async renderExact(project: Project, sequenceId: string, time: number, options: RenderOptions): Promise<void> {
    const sequence = findSequence(project, sequenceId);
    if (!sequence) return;
    const shown = this.shown(project, sequence, time, '', 0, options);
    const waits: Promise<unknown>[] = [this.resources.fontsReady(textStyles(shown))];
    this.eachVideo(shown, (item, slots) => slots.forEach((slot) => waits.push(slot.cursor.frameAt(sourceTime(item.clip, item.time)))));
    await Promise.all(waits);
    this.tend(project, sequence, time, false);
    this.draw(project, sequence, shown);
  }

  /**
   * A small copy of the picture at a time, as bytes, for measuring it (a histogram). With
   * `levelsOf`, what goes into the levels of that clip instead: the clip alone, or for an
   * adjustment layer everything under it, before its levels and what follows them. Null
   * when that clip does not show at that time. Uses the frames already decoded.
   */
  probe(project: Project, sequenceId: string, time: number, options: RenderOptions, levelsOf?: string): Uint8Array | null {
    const sequence = findSequence(project, sequenceId);
    if (!sequence) return null;
    const all = this.shown(project, sequence, time, '', 0, options);
    const shown = levelsOf === undefined ? all : this.intoLevels(all, levelsOf);
    if (!shown) return null;
    const [width, height] = fitWithin(sequence.width, sequence.height, PROBE_SIDE);
    // Not opaque when looking at one clip: what it leaves uncovered must not count as black.
    const surface = this.compose(project, sequence, shown, width, height, width / sequence.width, levelsOf === undefined);
    const pixels = this.compositor.read(surface);
    this.compositor.release(surface);
    return pixels;
  }

  private intoLevels(shown: readonly Shown[], clipId: string): Shown[] | null {
    const index = shown.findIndex((item) => item.clip.id === clipId);
    if (index < 0) return null;
    const item = shown[index];
    // The same stand-in for the same clip every time, so nothing downstream is built again per probe.
    const bare = this.bare.get(item.clip) ?? beforeLevels(item.clip);
    this.bare.set(item.clip, bare);
    const own = { ...item, clip: bare };
    return item.kind === 'adjustment' ? [...shown.slice(0, index), own] : [own];
  }

  /** Frees every decoder and its texture (the media files are about to be closed). */
  reset(): void {
    for (const key of [...this.slots.keys()]) this.drop(key);
  }

  /** Frees decoders, textures and the GL context. The renderer is unusable afterwards. */
  dispose(): void {
    this.reset();
    this.resources.dispose();
    this.compositor.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  /** What shows at a time, bottom first: video tracks from the lowest up, subtitles over everything. */
  private shown(project: Project, sequence: Sequence, time: number, path: string, depth: number, options: RenderOptions): Shown[] {
    const under = clipsAt(sequence, time);
    const tracks = [...sequence.tracks].reverse().filter((t) => !t.muted);
    const ordered = [
      ...tracks.filter((t) => t.kind === 'video'),
      ...(options.subtitles ? tracks.filter((t) => t.kind === 'subtitle') : []),
    ];
    return ordered.flatMap((track) => under
      .filter((clip) => clip.trackId === track.id)
      .flatMap((clip): Shown[] => {
        const base = { clip, key: `${path}/${clip.id}`, time };
        const { source } = clip;
        if (source.type === 'adjustment') return [{ ...base, kind: 'adjustment' }];
        if (source.type === 'text') {
          return [{ ...base, kind: 'text', content: source.content, style: source.style ?? track.textStyle ?? DEFAULT_SUBTITLE_STYLE }];
        }
        if (source.type === 'sequence') {
          const inner = findSequence(project, source.sequenceId);
          if (!inner || depth >= MAX_NESTING) return [];
          return [{ ...base, kind: 'sequence', inner, shown: this.shown(project, inner, sourceTime(clip, time), base.key, depth + 1, options) }];
        }
        const asset = findAsset(project, source.assetId);
        if (!asset || asset.kind === 'audio' || !this.media.isOnline(asset.id)) return [];
        return [{ ...base, kind: asset.kind, asset }];
      }));
  }

  private eachVideo(shown: readonly Shown[], visit: (item: Shown & { kind: 'video' | 'image' }, slots: Slot[]) => void): void {
    for (const item of shown) {
      if (item.kind === 'sequence') this.eachVideo(item.shown, visit);
      else if (item.kind === 'video') visit(item, this.slotsFor(item.key, item.asset));
    }
  }

  private draw(project: Project, sequence: Sequence, shown: readonly Shown[]): void {
    const { width, height } = this.compositor.canvas;
    this.resources.beginFrame();
    const surface = this.compose(project, sequence, shown, width, height, width / sequence.width, true);
    this.compositor.present(surface);
    this.compositor.release(surface);
  }

  /** `scale`: output pixels per pixel of the sequence. */
  private compose(
    project: Project, sequence: Sequence, shown: readonly Shown[], width: number, height: number, scale: number, opaque: boolean,
  ): Surface {
    const held: Surface[] = [];
    const layers = shown.flatMap((item) => this.layer(project, sequence, item, width, height, scale, held));
    const surface = this.compositor.compose(layers, width, height, opaque);
    held.forEach((inner) => this.compositor.release(inner));
    return surface;
  }

  private layer(
    project: Project, sequence: Sequence, item: Shown, width: number, height: number, scale: number, held: Surface[],
  ): DrawLayer[] {
    const { clip } = item;
    const params = evaluateAll(clip, sourceTime(clip, item.time));
    const opacity = (params.opacity / 100) * fadeFactor(clip, item.time);
    if (opacity <= 0) return [];
    const filter = this.resources.lut(project, clip.filter);
    const look = {
      grade: gradeOf(params),
      filter: filter && params.filterAmount > 0 ? { ...filter, amount: params.filterAmount / 100 } : null,
      opacity,
    };
    const frameMask = () => {
      const texture = this.resources.mask(clip, width, height);
      return texture ? { texture, follows: false } : null;
    };
    if (item.kind === 'adjustment') return [{ kind: 'adjustment', ...look, mask: frameMask() }];

    const picture = this.picture(project, sequence, item, params, scale, held);
    if (!picture) return [];
    const follows = masksFollowClip(project, sequence, clip);
    const sized = follows ? fitWithin(picture.srcWidth * picture.fit, picture.srcHeight * picture.fit, Math.max(width, height)) : null;
    const clipMask = sized ? this.resources.mask(clip, sized[0], sized[1]) : null;
    return [{
      ...picture,
      ...look,
      kind: 'picture',
      lens: clip.lens,
      params,
      blend: clip.blend,
      mask: sized ? (clipMask ? { texture: clipMask, follows: true } : null) : frameMask(),
    }];
  }

  /** Where the pixels of a clip come from and how they sit in the frame. */
  private picture(
    project: Project, sequence: Sequence, item: Shown, params: PropValues, scale: number, held: Surface[],
  ): Pick<PictureLayer, 'projection' | 'textures' | 'srcWidth' | 'srcHeight' | 'fit' | 'rotation' | 'lensFov' | 'lensSwap' | 'flipY' | 'camera'> | null {
    const flat = { projection: 'flat', rotation: 0, lensFov: 0, lensSwap: false, flipY: false, camera: null } as const;
    if (item.kind === 'text') {
      const sharper = Math.min(MAX_TEXT_OVERSAMPLE, Math.max(1, peakScale(item.clip, params) / 100));
      const text = this.resources.text(item.content, item.style, sequence.width, scale * sharper);
      if (!text) return null;
      return { ...flat, textures: [text.texture], srcWidth: text.width, srcHeight: text.height, fit: 1 / sharper };
    }
    if (item.kind === 'sequence') {
      const { inner } = item;
      const fit = Math.min(sequence.width / inner.width, sequence.height / inner.height) * scale;
      const [width, height] = fitWithin(inner.width * fit, inner.height * fit, MAX_SURFACE_SIDE);
      const surface = this.compose(project, inner, item.shown, width, height, width / inner.width, false);
      held.push(surface);
      return { ...flat, textures: [surface.texture], srcWidth: inner.width, srcHeight: inner.height, fit, flipY: true };
    }
    if (item.kind === 'adjustment') return null;

    const { asset } = item;
    const profile = findCamera(project, asset.cameraId);
    const camera = profile ? { grade: { ...NEUTRAL_GRADE, ...profile }, lut: this.resources.lut(project, profile.lut) } : null;
    const textures = item.kind === 'image'
      ? [this.resources.image(asset)?.texture ?? null]
      : this.slotsFor(item.key, asset).map((slot) => this.frameTexture(slot));
    return {
      projection: asset.projection,
      textures,
      srcWidth: asset.width,
      srcHeight: asset.height,
      fit: Math.min(sequence.width / asset.width, sequence.height / asset.height) * scale,
      rotation: asset.rotation,
      lensFov: asset.lensFov,
      lensSwap: asset.lensSwap,
      flipY: false,
      camera,
    };
  }

  private frameTexture(slot: Slot): WebGLTexture | null {
    const sample = slot.cursor.frame;
    if (!sample) return null;
    if (slot.uploaded !== slot.cursor.version) {
      const frame = sample.toVideoFrame();
      this.compositor.upload(slot.texture, frame);
      frame.close();
      slot.uploaded = slot.cursor.version;
    }
    return slot.texture;
  }

  private slotsFor(key: string, asset: Asset): Slot[] {
    const count = asset.projection === 'dualfisheye' ? asset.videoTracks : 1;
    const slots: Slot[] = [];
    for (let index = 0; index < count; index++) {
      const slotKey = `${key}:${index}`;
      let slot = this.slots.get(slotKey);
      if (!slot) {
        const sink = this.media.videoSink(asset.id, index);
        if (!sink) continue;
        slot = { cursor: new FrameCursor(sink, this.onFrameReady), texture: this.compositor.createTexture(), uploaded: -1 };
        this.slots.set(slotKey, slot);
      }
      slots.push(slot);
    }
    return slots;
  }

  /** Frees decoders of clips that are neither on screen nor about to be, and with `preroll` warms up the ones about to start. */
  private tend(project: Project, sequence: Sequence, time: number, preroll: boolean): void {
    const near = new Set<string>();
    this.walkNear(project, sequence, time, '', 0, (clip, key, upcoming) => {
      near.add(key);
      if (!preroll || !upcoming || clip.source.type !== 'asset') return;
      const asset = findAsset(project, clip.source.assetId);
      if (!asset || asset.kind !== 'video' || !this.media.isOnline(asset.id)) return;
      for (const slot of this.slotsFor(key, asset)) if (!slot.cursor.frame) slot.cursor.request(clip.in);
    });
    for (const slotKey of [...this.slots.keys()]) {
      if (!near.has(slotKey.slice(0, slotKey.lastIndexOf(':')))) this.drop(slotKey);
    }
  }

  /** Visits every clip on screen or within the preroll, in this sequence and the ones nested in it. */
  private walkNear(
    project: Project, sequence: Sequence, time: number, path: string, depth: number,
    visit: (clip: Clip, key: string, upcoming: boolean) => void, upcoming = false,
  ): void {
    for (const clip of sequence.clips) {
      if (time < clip.start - PREROLL || time >= clipEnd(clip) + 0.05) continue;
      const track = findTrack(sequence, clip.trackId);
      if (!track || track.kind === 'audio') continue;
      const key = `${path}/${clip.id}`;
      const notYet = upcoming || time < clip.start;
      visit(clip, key, notYet);
      if (clip.source.type !== 'sequence' || depth >= MAX_NESTING) continue;
      const inner = findSequence(project, clip.source.sequenceId);
      if (inner) this.walkNear(project, inner, sourceTime(clip, Math.max(time, clip.start)), key, depth + 1, visit, notYet);
    }
  }

  private drop(key: string): void {
    const slot = this.slots.get(key);
    if (!slot) return;
    slot.cursor.dispose();
    this.compositor.deleteTexture(slot.texture);
    this.slots.delete(key);
  }
}

/** The largest scale a clip reaches, so its text is drawn sharp enough for it. */
function peakScale(clip: Clip, params: PropValues): number {
  return Math.max(params.scale, clip.props.scale, ...(clip.keyframes.scale ?? []).map((k) => k.v));
}

/** Whole pixel size with the same shape, no side longer than `maxSide`. */
function fitWithin(width: number, height: number, maxSide: number): [number, number] {
  const shrink = Math.min(1, maxSide / Math.max(width, height));
  return [Math.max(1, Math.round(width * shrink)), Math.max(1, Math.round(height * shrink))];
}

function textStyles(shown: readonly Shown[]): TextStyle[] {
  return shown.flatMap((item) => (item.kind === 'text' ? [item.style] : item.kind === 'sequence' ? textStyles(item.shown) : []));
}
