import {
  ALL_FORMATS, AudioBufferSink, BlobSource, CanvasSink, Input, VideoSampleSink,
  type InputAudioTrack, type InputVideoTrack,
} from 'mediabunny';
import { newId } from '../core/project';
import type { Asset, Projection } from '../core/types';

export const MEDIA_EXTENSIONS = ['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.insv', '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac'];
const THUMB_COUNT = 6;
const THUMB_HEIGHT = 72;
const DEFAULT_LENS_FOV = 200;

/** Everything about an asset that cannot be serialised: the open file and its decoders. */
export interface MediaRuntime {
  readonly file: File;
  readonly input: Input;
  readonly videoTracks: readonly InputVideoTrack[];
  readonly audioTrack: InputAudioTrack | null;
  thumbs: readonly { time: number; url: string }[];
}

export class MediaError extends Error {}

/** Open files by asset id. Assets of a reopened project stay offline until relinked. */
export class MediaLibrary {
  private runtimes = new Map<string, MediaRuntime>();
  private listeners = new Set<() => void>();

  get(assetId: string): MediaRuntime | undefined { return this.runtimes.get(assetId); }
  isOnline(assetId: string): boolean { return this.runtimes.has(assetId); }
  onChange(listener: () => void): void { this.listeners.add(listener); }

  /** Probes a file and registers it. With `existing`, relinks that asset instead of creating one. */
  async open(file: File, existing?: Asset): Promise<Asset> {
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    if (!(await input.canRead())) throw new MediaError(`No reconozco el formato de «${file.name}».`);

    const allVideo = await input.getVideoTracks();
    const decodable = await Promise.all(allVideo.map((t) => t.canDecode()));
    const videoTracks = allVideo.filter((_, i) => decodable[i]);
    const primaryAudio = await input.getPrimaryAudioTrack();
    const audioTrack = primaryAudio && (await primaryAudio.canDecode()) ? primaryAudio : null;

    if (allVideo.length > 0 && videoTracks.length === 0) {
      throw new MediaError(`Este navegador no puede descodificar el vídeo de «${file.name}» (${allVideo[0].codec ?? 'códec desconocido'}).`);
    }
    if (videoTracks.length === 0 && !audioTrack) throw new MediaError(`«${file.name}» no tiene vídeo ni audio que pueda leer.`);

    const video = videoTracks[0];
    const duration = await input.computeDuration();
    const fps = video ? (await video.computePacketStats(60)).averagePacketRate : 0;
    const asset: Asset = existing ?? {
      id: newId(),
      name: file.name,
      kind: video ? 'video' : 'audio',
      duration,
      width: video?.displayWidth ?? 0,
      height: video?.displayHeight ?? 0,
      rotation: video?.rotation ?? 0,
      fps: Math.round(fps * 100) / 100,
      hasAudio: audioTrack !== null,
      videoTracks: Math.min(2, videoTracks.length),
      codec: video?.codec ?? audioTrack?.codec ?? '',
      projection: video ? guessProjection(file.name, video.displayWidth, video.displayHeight, videoTracks.length) : 'flat',
      lensFov: DEFAULT_LENS_FOV,
      lensSwap: false,
    };

    const runtime: MediaRuntime = { file, input, videoTracks, audioTrack, thumbs: [] };
    this.runtimes.set(asset.id, runtime);
    this.emit();
    if (video) void this.makeThumbs(runtime, video, duration);
    return asset;
  }

  close(assetId: string): void {
    const runtime = this.runtimes.get(assetId);
    if (!runtime) return;
    runtime.thumbs.forEach((t) => URL.revokeObjectURL(t.url));
    runtime.input.dispose();
    this.runtimes.delete(assetId);
    this.emit();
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
        runtime.thumbs = [...runtime.thumbs, { time, url: URL.createObjectURL(blob) }];
        this.emit();
      }
    } catch (error) {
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

/** Best guess from the shape of the file. The user can always correct it in the inspector. */
export function guessProjection(name: string, width: number, height: number, videoTracks: number): Projection {
  const isInsta = name.toLowerCase().endsWith('.insv');
  if (videoTracks >= 2 && isInsta) return 'dualfisheye';
  const twoToOne = Math.abs(width - 2 * height) <= 2;
  if (isInsta && twoToOne) return 'dualfisheye';
  if (twoToOne && width >= 1920) return 'equirect';
  return 'flat';
}
