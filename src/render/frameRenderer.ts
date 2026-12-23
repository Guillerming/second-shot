import { evaluateAll } from '../core/keyframes';
import { clipEnd, clipsAt, fadeFactor, findAsset, sourceTime } from '../core/project';
import type { Asset, Clip, Project } from '../core/types';
import { FrameCursor } from '../media/frameCursor';
import type { MediaLibrary } from '../media/library';
import { Compositor, type DrawLayer } from './compositor';

/** A clip this close to starting (seconds) gets its decoder warmed up. */
const PREROLL = 1.5;

interface Slot {
  readonly cursor: FrameCursor;
  readonly texture: WebGLTexture;
  uploaded: number;
}

/** Turns "the project at time t" into pixels: picks clips, feeds their decoders, draws. */
export class FrameRenderer {
  readonly compositor: Compositor;
  private slots = new Map<string, Slot>();

  constructor(
    canvas: HTMLCanvasElement | OffscreenCanvas,
    private readonly media: MediaLibrary,
    private readonly onFrameReady: () => void = () => {},
  ) {
    this.compositor = new Compositor(canvas);
  }

  /** Draws right away with whatever frames are decoded; missing ones trigger `onFrameReady`. */
  render(project: Project, time: number, preroll = false): void {
    const visible = this.visibleClips(project, time);
    for (const { clip, asset } of visible) {
      for (const slot of this.slotsFor(clip, asset)) slot.cursor.request(sourceTime(clip, time));
    }
    if (preroll) this.warmUp(project, time);
    this.prune(project, time);
    this.compositor.render(visible.map(({ clip, asset }) => this.layer(clip, asset, time)));
  }

  /** Waits for the exact frame of every visible clip, then draws (export path). */
  async renderExact(project: Project, time: number): Promise<void> {
    const visible = this.visibleClips(project, time);
    await Promise.all(visible.flatMap(({ clip, asset }) =>
      this.slotsFor(clip, asset).map((slot) => slot.cursor.frameAt(sourceTime(clip, time)))));
    this.prune(project, time);
    this.compositor.render(visible.map(({ clip, asset }) => this.layer(clip, asset, time)));
  }

  /** Frees every decoder and texture (the media files are about to be closed). */
  reset(): void {
    for (const key of [...this.slots.keys()]) this.drop(key);
  }

  /** Frees decoders, textures and the GL context. The renderer is unusable afterwards. */
  dispose(): void {
    this.reset();
    this.compositor.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  /** Visible video clips, bottom track first. */
  private visibleClips(project: Project, time: number): { clip: Clip; asset: Asset }[] {
    const under = clipsAt(project, time);
    return [...project.tracks].reverse()
      .filter((track) => track.kind === 'video' && !track.muted)
      .flatMap((track) => under.filter((c) => c.trackId === track.id))
      .flatMap((clip) => {
        const asset = findAsset(project, clip.assetId);
        return asset && this.media.isOnline(asset.id) ? [{ clip, asset }] : [];
      });
  }

  private slotsFor(clip: Clip, asset: Asset): Slot[] {
    const count = asset.projection === 'dualfisheye' ? asset.videoTracks : 1;
    const slots: Slot[] = [];
    for (let index = 0; index < count; index++) {
      const key = `${clip.id}:${index}`;
      let slot = this.slots.get(key);
      if (!slot) {
        const sink = this.media.videoSink(asset.id, index);
        if (!sink) continue;
        slot = { cursor: new FrameCursor(sink, this.onFrameReady), texture: this.compositor.createTexture(), uploaded: -1 };
        this.slots.set(key, slot);
      }
      slots.push(slot);
    }
    return slots;
  }

  private layer(clip: Clip, asset: Asset, time: number): DrawLayer {
    const textures = this.slotsFor(clip, asset).map((slot) => {
      const sample = slot.cursor.frame;
      if (!sample) return null;
      if (slot.uploaded !== slot.cursor.version) {
        const frame = sample.toVideoFrame();
        this.compositor.upload(slot.texture, frame);
        frame.close();
        slot.uploaded = slot.cursor.version;
      }
      return slot.texture;
    });
    const params = evaluateAll(clip, sourceTime(clip, time));
    return {
      projection: asset.projection,
      lens: clip.lens,
      params,
      opacity: (params.opacity / 100) * fadeFactor(clip, time),
      textures,
      srcWidth: asset.width,
      srcHeight: asset.height,
      rotation: asset.rotation,
      lensFov: asset.lensFov,
      lensSwap: asset.lensSwap,
    };
  }

  private warmUp(project: Project, time: number): void {
    for (const clip of project.clips) {
      if (clip.start <= time || clip.start > time + PREROLL) continue;
      const asset = findAsset(project, clip.assetId);
      if (!asset || asset.kind !== 'video' || !this.media.isOnline(asset.id)) continue;
      for (const slot of this.slotsFor(clip, asset)) if (!slot.cursor.frame) slot.cursor.request(clip.in);
    }
  }

  /** Frees decoders of clips that are neither on screen nor about to be. */
  private prune(project: Project, time: number): void {
    for (const key of [...this.slots.keys()]) {
      const clip = project.clips.find((c) => c.id === key.split(':')[0]);
      const near = clip && time >= clip.start - PREROLL && time < clipEnd(clip) + 0.05;
      if (!near) this.drop(key);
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
