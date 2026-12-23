import {
  AudioBufferSource, CanvasSource, Mp4OutputFormat, Output, StreamTarget,
  canEncodeAudio, getFirstEncodableVideoCodec, type StreamTargetChunk,
} from 'mediabunny';
import { sequenceDuration } from '../core/project';
import type { Project } from '../core/types';
import { scheduleClipAudio } from '../media/audio';
import type { MediaLibrary } from '../media/library';
import { native } from '../platform/native';
import { audibleClips } from '../playback/engine';
import { FrameRenderer } from '../render/frameRenderer';

const SAMPLE_RATE = 48000;
const AUDIO_CHUNK_SECONDS = 1;

export interface ExportOptions {
  /** Video bitrate in bits per second. */
  readonly bitrate: number;
  /** Absolute path of the MP4 to write. */
  readonly path: string;
  readonly onProgress: (fraction: number) => void;
  readonly signal: AbortSignal;
}

export class ExportError extends Error {}

/** Suggested bitrate for H.264 at a given frame size and rate. */
export function suggestedBitrate(width: number, height: number, fps: number): number {
  return Math.round((width * height * fps * 0.11) / 1e5) * 1e5;
}

/**
 * Renders the whole sequence to an MP4 (H.264 + AAC) on disk. The file only appears at
 * `options.path` once it is complete: a cancelled or failed export leaves nothing behind
 * and never touches a file that was already there.
 */
export async function exportSequence(project: Project, media: MediaLibrary, options: ExportOptions): Promise<void> {
  const { width, height, fps } = project.sequence;
  const duration = sequenceDuration(project);
  if (duration <= 0) throw new ExportError('La secuencia está vacía.');

  const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9'], { width, height });
  if (!codec) throw new ExportError(`Este equipo no puede codificar vídeo a ${width} × ${height}.`);

  const audio = await renderAudio(project, media, duration, options.signal);
  const withAudio = audio !== null && (await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: SAMPLE_RATE }));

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
  const renderer = new FrameRenderer(canvas, media);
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
        await renderer.renderExact(project, time);
        await videoSource.add(time, 1 / fps);
        options.onProgress((frame + 1) / frames);
      }
      videoSource.close();
    };
    const writeAudio = async () => {
      if (!audioSource || !audio) return;
      for (const chunk of sliceBuffer(audio, AUDIO_CHUNK_SECONDS)) {
        if (options.signal.aborted) return;
        await audioSource.add(chunk);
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

/** Mixes every audible clip offline. Returns null when the sequence has no sound. */
async function renderAudio(project: Project, media: MediaLibrary, duration: number, signal: AbortSignal): Promise<AudioBuffer | null> {
  const clips = audibleClips(project, media);
  if (clips.length === 0) return null;
  const context = new OfflineAudioContext(2, Math.ceil(duration * SAMPLE_RATE), SAMPLE_RATE);
  await Promise.all(clips.map((clip) => {
    const sink = media.audioSink(clip.assetId);
    return sink ? scheduleClipAudio(clip, sink, {
      context, destination: context.destination, timelineOrigin: 0, contextOrigin: 0, lookahead: Infinity, signal,
    }) : Promise.resolve();
  }));
  return context.startRendering();
}

function* sliceBuffer(buffer: AudioBuffer, seconds: number): Generator<AudioBuffer> {
  const size = Math.round(seconds * buffer.sampleRate);
  for (let offset = 0; offset < buffer.length; offset += size) {
    const length = Math.min(size, buffer.length - offset);
    const chunk = new AudioBuffer({ length, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      chunk.copyToChannel(buffer.getChannelData(channel).subarray(offset, offset + length), channel);
    }
    yield chunk;
  }
}
