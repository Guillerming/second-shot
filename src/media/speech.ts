import { fitCues } from '../core/captions';
import type { Cue } from '../core/srt';
import { sequenceDuration } from '../core/timeline';
import type { Project, Sequence } from '../core/types';
import { native, type WhisperOutcome } from '../platform/native';
import { mixdown } from './audio';
import type { MediaLibrary } from './library';

/** What Whisper expects: 16 kHz, one channel. */
const SPEECH_RATE = 16_000;
const WRITE_CHUNK_BYTES = 4 * 1024 * 1024;

export interface TranscribeOptions {
  /** A model that is already installed. */
  readonly modelId: string;
  /** Two-letter code, or null to let the model detect it. */
  readonly language: string | null;
  readonly signal: AbortSignal;
  /** Called once the audio starts being mixed, before the model is involved. */
  readonly onMixing?: () => void;
}

/** What was heard in a sequence. */
export interface Transcript {
  readonly cues: Cue[];
  /** Two-letter code of the language it was written in: the one asked for or the one detected. */
  readonly language: string | null;
}

/** Writes samples to a file as raw 32-bit floats, a piece at a time. */
async function writeSamples(path: string, samples: Float32Array): Promise<void> {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  const writer = await native.openWriter(path);
  let complete = false;
  try {
    for (let at = 0; at < bytes.length; at += WRITE_CHUNK_BYTES) {
      await native.write(writer, bytes.subarray(at, at + WRITE_CHUNK_BYTES), at);
    }
    complete = true;
  } finally {
    await native.closeWriter(writer, complete);
  }
}

/**
 * Turns what is said in a sequence into subtitles, with the Whisper add-on: mixes its
 * sound, hands it to the model and fits the text it hears into subtitle-sized pieces.
 * Runs on this machine; nothing is sent anywhere.
 */
export async function transcribeSequence(
  project: Project, sequence: Sequence, media: MediaLibrary, options: TranscribeOptions,
): Promise<WhisperOutcome<Transcript>> {
  options.onMixing?.();
  const audio = await mixdown(project, sequence, media, sequenceDuration(sequence), options.signal, { channels: 1, sampleRate: SPEECH_RATE });
  if (options.signal.aborted) return { ok: false, cancelled: true };
  if (!audio) return { ok: false, message: 'Esta secuencia no tiene audio que transcribir.' };
  const pcmPath = await native.whisper.scratch();
  await writeSamples(pcmPath, audio.getChannelData(0));
  if (options.signal.aborted) return { ok: false, cancelled: true };
  const heard = await native.whisper.transcribe({ id: options.modelId, pcmPath, language: options.language });
  return heard.ok ? { ok: true, value: { cues: fitCues(heard.value.segments), language: heard.value.language } } : heard;
}
