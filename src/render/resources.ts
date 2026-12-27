import type { LutData } from '../core/color';
import type { Asset, Clip, Project, TextStyle } from '../core/types';
import type { MediaLibrary } from '../media/library';
import type { LutLibrary } from '../media/luts';
import type { Compositor, LutTexture } from './compositor';
import { lumaToAlpha, rasterMasks } from './maskRaster';
import { fontSpec, rasterText } from './textRaster';

/** Frames a texture can go unused before it is freed. */
const KEEP_FRAMES = 120;
const MASK_MAX_SIDE = 2048;

export interface Picture {
  readonly texture: WebGLTexture;
  /** Size in pixels of what was uploaded. */
  readonly width: number;
  readonly height: number;
}

interface Entry extends Picture {
  used: number;
}

/** Textures made from things other than video frames: stills, text, masks and colour tables. */
export class Resources {
  private frame = 0;
  private entries = new Map<string, Entry | null>();
  private lutTextures = new Map<LutData, WebGLTexture>();
  private maskSources = new Map<ImageBitmap, OffscreenCanvas>();
  /** Bumps when a font finishes loading, so text drawn with a stand-in font is drawn again. */
  private fontEpoch = 0;
  private fontsAsked = new Set<string>();

  constructor(
    private readonly compositor: Compositor,
    private readonly media: MediaLibrary,
    private readonly luts: LutLibrary,
    private readonly onReady: () => void,
  ) {}

  /** Call once per drawn frame: frees what has not been used for a while. */
  beginFrame(): void {
    this.frame++;
    for (const [key, entry] of this.entries) {
      if (entry && this.frame - entry.used <= KEEP_FRAMES) continue;
      if (entry) this.compositor.deleteTexture(entry.texture);
      this.entries.delete(key);
    }
  }

  image(asset: Asset): Picture | null {
    const bitmap = this.media.image(asset.id);
    if (!bitmap) return null;
    return this.cached(`image:${asset.id}:${asset.projection}`, () => bitmap, asset.projection === 'flat');
  }

  /** `scale`: canvas pixels per sequence pixel. */
  text(content: string, style: TextStyle, frameWidth: number, scale: number): Picture | null {
    this.askFont(style);
    const key = `text:${this.fontEpoch}:${frameWidth}:${scale.toFixed(3)}:${JSON.stringify(style)}:${content}`;
    return this.cached(key, () => rasterText(content, style, frameWidth, scale), true);
  }

  /** The masks of a clip as one picture of the given shape. */
  mask(clip: Clip, width: number, height: number): WebGLTexture | null {
    // A path still being drawn (fewer than three points) encloses nothing yet: it does not count.
    const masks = clip.masks.filter((m) => m.shape.type !== 'path' || m.shape.points.length >= 3);
    if (masks.length === 0) return null;
    const shrink = Math.min(1, MASK_MAX_SIDE / Math.max(width, height));
    const w = Math.max(1, Math.round(width * shrink));
    const h = Math.max(1, Math.round(height * shrink));
    const online = masks.map((m) => (m.shape.type === 'image' && this.media.image(m.shape.assetId) ? 1 : 0)).join('');
    const key = `mask:${w}x${h}:${online}:${JSON.stringify(masks)}`;
    return this.cached(key, () => rasterMasks(masks, w, h, (assetId) => this.maskSource(assetId)), true)?.texture ?? null;
  }

  lut(project: Project, id: string | null): LutTexture | null {
    const data = this.luts.get(project, id);
    if (!data) return null;
    let texture = this.lutTextures.get(data);
    if (!texture) {
      texture = this.compositor.createLut(data);
      this.lutTextures.set(data, texture);
    }
    return { texture, size: data.size };
  }

  /** Resolves when the fonts of these styles are ready to draw with (the export waits for this). */
  async fontsReady(styles: readonly TextStyle[]): Promise<void> {
    await Promise.all(styles.map((style) => document.fonts.load(fontSpec(style)).catch(() => [])));
  }

  dispose(): void {
    for (const entry of this.entries.values()) if (entry) this.compositor.deleteTexture(entry.texture);
    for (const texture of this.lutTextures.values()) this.compositor.deleteTexture(texture);
    this.entries.clear();
    this.lutTextures.clear();
    this.maskSources.clear();
  }

  private maskSource(assetId: string): CanvasImageSource | null {
    const bitmap = this.media.image(assetId);
    if (!bitmap) return null;
    let source = this.maskSources.get(bitmap);
    if (!source) {
      source = lumaToAlpha(bitmap, MASK_MAX_SIDE);
      this.maskSources.set(bitmap, source);
    }
    return source;
  }

  private cached(key: string, make: () => ImageBitmap | OffscreenCanvas | null, still: boolean): Picture | null {
    const known = this.entries.get(key);
    if (known !== undefined) {
      if (known) known.used = this.frame;
      return known;
    }
    const source = make();
    if (!source) {
      this.entries.set(key, null);
      return null;
    }
    const texture = this.compositor.createTexture();
    this.compositor.upload(texture, source, still);
    const entry: Entry = { texture, width: source.width, height: source.height, used: this.frame };
    this.entries.set(key, entry);
    return entry;
  }

  private askFont(style: TextStyle): void {
    const spec = fontSpec(style);
    if (this.fontsAsked.has(spec)) return;
    this.fontsAsked.add(spec);
    if (document.fonts.check(spec)) return;
    document.fonts.load(spec).then(() => {
      this.fontEpoch++;
      this.onReady();
    }, () => {});
  }
}
