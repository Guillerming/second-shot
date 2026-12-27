import {
  AudioBufferSource, CanvasSource, Mp4OutputFormat, Output, StreamTarget,
  canEncodeAudio, getFirstEncodableVideoCodec, type StreamTargetChunk,
} from 'mediabunny';
import { findSequence } from '../core/project';
import { sequenceDuration } from '../core/timeline';
import type { Project } from '../core/types';
import { hasSound, mixWindows } from '../media/audio';
import type { MediaLibrary } from '../media/library';
import type { LutLibrary } from '../media/luts';
import { native } from '../platform/native';
import { FrameRenderer } from '../render/frameRenderer';

const AUDIO_FORMAT = { channels: 2, sampleRate: 48000 } as const;

export interface ExportOptions {
  /** Video bitrate in bits per second. */
  readonly bitrate: number;
  /** Absolute path of the MP4 to write. */
  readonly path: string;
  /** Whether subtitles are drawn on the picture. */
  readonly subtitles: boolean;
  readonly onProgress: (fraction: number) => void;
  readonly signal: AbortSignal;
}

export class ExportError extends Error {}

/** Suggested bitrate for H.264 at a given frame size and rate. */
export function suggestedBitrate(width: number, height: number, fps: number): number {
  return Math.round((width * height * fps * 0.11) / 1e5) * 1e5;
}

/**
 * Renders a whole sequence to an MP4 (H.264 + AAC) on disk. The file only appears at
 * `options.path` once it is complete: a cancelled or failed export leaves nothing behind
 * and never touches a file that was already there.
 */
export async function exportSequence(
  project: Project, sequenceId: string, media: MediaLibrary, luts: LutLibrary, options: ExportOptions,
): Promise<void> {
  const sequence = findSequence(project, sequenceId);
  if (!sequence) throw new ExportError('La secuencia ya no existe.');
  const { width, height, fps } = sequence;
  const duration = sequenceDuration(sequence);
  if (duration <= 0) throw new ExportError('La secuencia está vacía.');
  await luts.ready(project);

  const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9'], { width, height });
  if (!codec) throw new ExportError(`Este equipo no puede codificar vídeo a ${width} × ${height}.`);

  const withAudio = hasSound(project, sequence, media)
    && (await canEncodeAudio('aac', { numberOfChannels: AUDIO_FORMAT.channels, sampleRate: AUDIO_FORMAT.sampleRate }));

  // Opened inside the guarded block below, so every way out of it closes the file.
  let writer = -1;
  let failed = false;
  const writable = new WritableStream<StreamTargetChunk>({
    write: (chunk) => native.write(writer, chunk.data, chunk.position),
    close: () => native.closeWriter(writer, !failed),
    abort: () => native.closeWriter(writer, false),
  });
  const output = new Output({ format: new Mp4OutputFormat(), target: new StreamTarget(writable, { chunked: true }) });

  const canvas = new OffscreenCanvas(width, height);
  const renderer = new FrameRenderer(canvas, media, luts);
  const videoSource = new CanvasSource(canvas, { codec, bitrate: options.bitrate, keyFrameInterval: 2 });
  output.addVideoTrack(videoSource, { frameRate: fps });
  const audioSource = withAudio ? new AudioBufferSource({ codec: 'aac', bitrate: 192_000 }) : null;
  if (audioSource) output.addAudioTrack(audioSource);

  native.blockSleep(true);
  try {
    writer = await native.openWriter(options.path);
    await output.start();
    const frames = Math.ceil(duration * fps - 1e-6);
    const writeVideo = async () => {
      for (let frame = 0; frame < frames; frame++) {
        if (options.signal.aborted) throw new DOMException('Exportación cancelada', 'AbortError');
        const time = frame / fps;
        await renderer.renderExact(project, sequenceId, time, { subtitles: options.subtitles });
        await videoSource.add(time, 1 / fps);
        options.onProgress((frame + 1) / frames);
      }
      videoSource.close();
    };
    const writeAudio = async () => {
      if (!audioSource) return;
      // Mixed a stretch at a time, as the file asks for it: the sound of a long sequence is never in memory whole.
      for await (const stretch of mixWindows(project, sequence, media, duration, options.signal, AUDIO_FORMAT)) {
        if (options.signal.aborted) return;
        await audioSource.add(stretch);
      }
      audioSource.close();
    };
    await Promise.all([writeVideo(), writeAudio()]);
    await output.finalize();
  } catch (error) {
    failed = true;
    await output.cancel().catch(() => {});
    throw error;
  } finally {
    native.blockSleep(false);
    renderer.dispose();
    // Covers a failure before the muxer ever opened its stream. A no-op otherwise.
    await native.closeWriter(writer, false);
  }
}
