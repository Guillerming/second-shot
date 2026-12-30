import {
  ALL_FORMATS, AudioBufferSink, CanvasSink, Input, StreamSource, VideoSampleSink,
  type InputAudioTrack, type InputVideoTrack,
} from 'mediabunny';
import { newId } from '../core/timeline';
import type { Asset, Projection } from '../core/types';
import { baseName, native } from '../platform/native';

export const VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'insv'];
export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'];
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'bmp'];
/** Stills larger than this on their longest side are shrunk when opened: they would not fit on the graphics card. */
const IMAGE_MAX_SIDE = 4096;
const IMAGE_MAX_BYTES = 256 * 1024 * 1024;
/** Bytes of each file kept in memory by the reader. Generous: seeking a long clip jumps around its index. */
const READ_CACHE_BYTES = 64 * 1024 * 1024;
const THUMB_COUNT = 6;
const THUMB_HEIGHT = 72;
const DEFAULT_LENS_FOV = 200;

/** Everything about an asset that cannot be serialised: the open file and its decoders. */
export interface MediaRuntime {
  readonly path: string;
  /** The open container. Null for a still, which is read whole. */
  readonly input: Input | null;
  readonly image: ImageBitmap | null;
  /** Make and model of the camera, when the file says. */
  readonly camera: string | null;
  /** Set once the file is closed, so work still in flight for it stops quietly. */
  closed: boolean;
  readonly videoTracks: readonly InputVideoTrack[];
  readonly audioTrack: InputAudioTrack | null;
  thumbs: readonly { time: number; url: string }[];
}

export class MediaError extends Error {}

/** Open files by asset id. Assets of a reopened project stay offline until relinked. */
export class MediaLibrary {
  private runtimes = new Map<string, MediaRuntime>();
  /** Bumped every time all files are closed at once. Lets slow work notice the project it started on is gone. */
  generation = 0;
  private listeners = new Set<() => void>();

  get(assetId: string): MediaRuntime | undefined { return this.runtimes.get(assetId); }
  isOnline(assetId: string): boolean { return this.runtimes.has(assetId); }
  image(assetId: string): ImageBitmap | null { return this.runtimes.get(assetId)?.image ?? null; }
  /** Name of the camera a file says it was shot with, to group files by camera. */
  cameraOf(assetId: string): string | null { return this.runtimes.get(assetId)?.camera ?? null; }
  onChange(listener: () => void): void { this.listeners.add(listener); }

  /** Probes the file at `path` and registers it. With `existing`, reconnects that asset instead of creating one. */
  async open(path: string, existing?: Asset): Promise<Asset> {
    const name = baseName(path);
    const generation = this.generation;
    const size = await native.fileSize(path);
    if (size === null) throw new MediaError(`No encuentro «${name}» en el disco.`);
    if (IMAGE_EXTENSIONS.includes(extensionOf(name))) return this.openImage(path, name, size, generation, existing);
    const input = new Input({
      formats: ALL_FORMATS,
      source: new StreamSource({
        getSize: () => size,
        read: (start, end) => native.read(path, start, end),
        prefetchProfile: 'fileSystem',
        maxCacheSize: READ_CACHE_BYTES,
      }),
    });
    try {
      return await this.register(path, name, input, generation, existing);
    } catch (error) {
      input.dispose();
      throw error;
    }
  }

  private async openImage(path: string, name: string, size: number, generation: number, existing?: Asset): Promise<Asset> {
    if (existing && existing.kind !== 'image') throw new MediaError(`«${name}» es una imagen y no puede ocupar el lugar de «${existing.name}».`);
    if (size > IMAGE_MAX_BYTES) throw new MediaError(`«${name}» es demasiado grande para abrirla como imagen.`);
    const bytes = await native.read(path, 0, size);
    let full: ImageBitmap;
    try {
      full = await createImageBitmap(new Blob([bytes as BlobPart]), { premultiplyAlpha: 'premultiply' });
    } catch {
      throw new MediaError(`No puedo leer la imagen «${name}».`);
    }
    const { width, height } = full;
    const shrink = Math.min(1, IMAGE_MAX_SIDE / Math.max(width, height));
    const image = shrink < 1
      ? await createImageBitmap(full, { resizeWidth: Math.round(width * shrink), resizeHeight: Math.round(height * shrink), resizeQuality: 'high', premultiplyAlpha: 'premultiply' })
      : full;
    if (image !== full) full.close();
    if (generation !== this.generation) {
      image.close();
      throw new MediaError(`Se cerró el proyecto mientras se abría «${name}».`);
    }
    const asset: Asset = existing ?? {
      id: newId(), name, path, kind: 'image', duration: 0, width, height, rotation: 0, fps: 0, hasAudio: false, videoTracks: 0,
      codec: extensionOf(name), projection: guessProjection(name, width, height, 1), lensFov: DEFAULT_LENS_FOV, lensSwap: false, cameraId: null,
    };
    const runtime: MediaRuntime = { path, input: null, image, camera: null, closed: false, videoTracks: [], audioTrack: null, thumbs: [] };
    this.runtimes.set(asset.id, runtime);
    this.emit();
    void this.makeImageThumb(runtime, image);
    return asset;
  }

  private async register(path: string, name: string, input: Input, generation: number, existing?: Asset): Promise<Asset> {
    if (!(await input.canRead())) throw new MediaError(`No reconozco el formato de «${name}».`);

    const allVideo = await input.getVideoTracks();
    const decodable = await Promise.all(allVideo.map((t) => t.canDecode()));
    const videoTracks = allVideo.filter((_, i) => decodable[i]);
    const primaryAudio = await input.getPrimaryAudioTrack();
    const audioTrack = primaryAudio && (await primaryAudio.canDecode()) ? primaryAudio : null;

    if (allVideo.length > 0 && videoTracks.length === 0) {
      throw new MediaError(`Este equipo no puede descodificar el vídeo de «${name}» (${allVideo[0].codec ?? 'códec desconocido'}).`);
    }
    if (videoTracks.length === 0 && !audioTrack) throw new MediaError(`«${name}» no tiene vídeo ni audio que pueda leer.`);

    const video = videoTracks[0];
    if (existing && existing.kind !== (video ? 'video' : 'audio')) {
      throw new MediaError(`«${name}» no puede ocupar el lugar de «${existing.name}»: no son el mismo tipo de medio.`);
    }
    const asset = existing ?? await this.describe(path, name, input, videoTracks, audioTrack);
    // The project was swapped while this file was being read: it belongs to nobody now.
    if (generation !== this.generation) throw new MediaError(`Se cerró el proyecto mientras se abría «${name}».`);
    const camera = video ? await cameraName(input, name) : null;
    const runtime: MediaRuntime = { path, input, image: null, camera, closed: false, videoTracks, audioTrack, thumbs: [] };
    this.runtimes.set(asset.id, runtime);
    this.emit();
    if (video) void this.makeThumbs(runtime, video, asset.duration);
    return asset;
  }

  private async describe(
    path: string, name: string, input: Input, videoTracks: readonly InputVideoTrack[], audioTrack: InputAudioTrack | null,
  ): Promise<Asset> {
    const video = videoTracks[0];
    const duration = await input.computeDuration();
    const fps = video ? (await video.computePacketStats(60)).averagePacketRate : 0;
    return {
      id: newId(),
      name,
      path,
      kind: video ? 'video' : 'audio',
      duration,
      width: video?.displayWidth ?? 0,
      height: video?.displayHeight ?? 0,
      rotation: video?.rotation ?? 0,
      fps: Math.round(fps * 100) / 100,
      hasAudio: audioTrack !== null,
      videoTracks: Math.min(2, videoTracks.length),
      codec: video?.codec ?? audioTrack?.codec ?? '',
      projection: video ? guessProjection(name, video.displayWidth, video.displayHeight, videoTracks.length) : 'flat',
      lensFov: DEFAULT_LENS_FOV,
      lensSwap: false,
      cameraId: null,
    };
  }

  close(assetId: string): void {
    const runtime = this.runtimes.get(assetId);
    if (!runtime) return;
    runtime.closed = true;
    runtime.thumbs.forEach((t) => URL.revokeObjectURL(t.url));
    runtime.input?.dispose();
    runtime.image?.close();
    this.runtimes.delete(assetId);
    const stillUsed = [...this.runtimes.values()].some((r) => r.path === runtime.path);
    if (!stillUsed) void native.release(runtime.path);
    this.emit();
  }

  /** Closes every file (another project is about to load). */
  closeAll(): void {
    this.generation++;
    for (const assetId of [...this.runtimes.keys()]) this.close(assetId);
  }

  videoSink(assetId: string, trackIndex: number): VideoSampleSink | null {
    const track = this.runtimes.get(assetId)?.videoTracks[trackIndex];
    return track ? new VideoSampleSink(track) : null;
  }

  audioSink(assetId: string): AudioBufferSink | null {
    const track = this.runtimes.get(assetId)?.audioTrack;
    return track ? new AudioBufferSink(track) : null;
  }

  /** Thumbnail closest to a source time. */
  thumbAt(assetId: string, time: number): string | null {
    const thumbs = this.runtimes.get(assetId)?.thumbs ?? [];
    if (thumbs.length === 0) return null;
    return thumbs.reduce((best, t) => (Math.abs(t.time - time) < Math.abs(best.time - time) ? t : best)).url;
  }

  /**
   * Small copies of a few frames spread over a file, as raw pixels, to measure its colour.
   * Empty when the file is offline or has no picture.
   */
  async sampleFrames(asset: Asset, count: number, height: number): Promise<ImageData[]> {
    return this.framesAt(asset, Array.from({ length: count }, (_, i) => (asset.duration * (i + 0.5)) / count), height);
  }

  /** Small copies of the frames at some times, in time order. Fewer come back when some cannot be read. */
  async framesAt(asset: Asset, times: readonly number[], height: number, signal?: AbortSignal): Promise<ImageData[]> {
    const runtime = this.runtimes.get(asset.id);
    if (!runtime) return [];
    const width = Math.max(1, Math.round((height * asset.width) / Math.max(1, asset.height)));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const grab = (source: CanvasImageSource) => {
      ctx.drawImage(source, 0, 0, width, height);
      return ctx.getImageData(0, 0, width, height);
    };
    if (runtime.image) return [grab(runtime.image)];
    const track = runtime.videoTracks[0];
    if (!track) return [];
    const sink = new CanvasSink(track, { width, height, fit: 'fill', poolSize: 1 });
    const frames: ImageData[] = [];
    for await (const wrapped of sink.canvasesAtTimestamps(times)) {
      if (runtime.closed) return [];
      signal?.throwIfAborted();
      if (wrapped) frames.push(grab(wrapped.canvas));
    }
    return frames;
  }

  private async makeImageThumb(runtime: MediaRuntime, image: ImageBitmap): Promise<void> {
    try {
      const canvas = new OffscreenCanvas(Math.max(1, Math.round((THUMB_HEIGHT * image.width) / image.height)), THUMB_HEIGHT);
      canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      if (runtime.closed) return;
      runtime.thumbs = [{ time: 0, url: URL.createObjectURL(blob) }];
      this.emit();
    } catch (error) {
      if (!runtime.closed) console.error('No se pudo generar la miniatura', error);
    }
  }

  private async makeThumbs(runtime: MediaRuntime, track: InputVideoTrack, duration: number): Promise<void> {
    try {
      const width = Math.round((THUMB_HEIGHT * track.displayWidth) / track.displayHeight);
      const sink = new CanvasSink(track, { width, height: THUMB_HEIGHT, fit: 'fill', poolSize: 1 });
      const times = Array.from({ length: THUMB_COUNT }, (_, i) => (duration * (i + 0.1)) / THUMB_COUNT);
      let index = 0;
      for await (const wrapped of sink.canvasesAtTimestamps(times)) {
        const time = times[index++];
        if (!wrapped) continue;
        const blob = await toBlob(wrapped.canvas);
        if (runtime.closed) return;
        runtime.thumbs = [...runtime.thumbs, { time, url: URL.createObjectURL(blob) }];
        this.emit();
      }
    } catch (error) {
      if (runtime.closed) return;
      console.error('No se pudieron generar miniaturas', error);
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

function toBlob(canvas: HTMLCanvasElement | OffscreenCanvas): Promise<Blob> {
  if (canvas instanceof OffscreenCanvas) return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.7 });
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('toBlob failed'))), 'image/jpeg', 0.7));
}

export const extensionOf = (name: string): string => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

/** Make and model from the tags of a file, as one name. Null when it does not say. */
async function cameraName(input: Input, name: string): Promise<string | null> {
  const raw = (await input.getMetadataTags().catch(() => null))?.raw ?? {};
  const find = (...endings: string[]) => {
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'string' && value.trim() && endings.some((ending) => key.toLowerCase().endsWith(ending))) return value.trim();
    }
    return '';
  };
  const make = find('.make', '©mak');
  const model = find('.model', '©mod');
  const joined = model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`.trim();
  if (joined) return joined;
  return extensionOf(name) === 'insv' ? 'Insta360' : null;
}

/** Best guess from the shape of the file. The user can always correct it in the inspector. */
export function guessProjection(name: string, width: number, height: number, videoTracks: number): Projection {
  const isInsta = name.toLowerCase().endsWith('.insv');
  if (videoTracks >= 2 && isInsta) return 'dualfisheye';
  const twoToOne = Math.abs(width - 2 * height) <= 2;
  if (isInsta && twoToOne) return 'dualfisheye';
  if (twoToOne && width >= 1920) return 'equirect';
  return 'flat';
}
