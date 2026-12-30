import { fitCues } from '../core/captions';
import type { Cue } from '../core/srt';
import { sequenceDuration } from '../core/timeline';
import type { Project, Sequence } from '../core/types';
import { native, type SpeechSegment, type WhisperModel, type WhisperOutcome } from '../platform/native';
import { mixdown } from './audio';
import type { MediaLibrary } from './library';

/** What Whisper expects: 16 kHz, one channel. */
export const SPEECH_RATE = 16_000;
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

/** The best model there is on this Mac, or null when none has been downloaded. */
export const bestInstalled = (models: readonly WhisperModel[]): WhisperModel | null => models.findLast((m) => m.installed) ?? null;

export interface HearOptions {
  readonly modelId: string;
  readonly language: string | null;
  readonly signal: AbortSignal;
  /** It is the user talking to the app: it does not wait for other transcriptions. */
  readonly answer?: boolean;
}

/** Hands sound (16 kHz, one channel) to the model and returns what it hears, with its times. */
export async function hearSamples(samples: Float32Array, { modelId, language, signal, answer }: HearOptions): Promise<WhisperOutcome<{ segments: SpeechSegment[]; language: string | null }>> {
  const pcmPath = await native.whisper.scratch();
  await writeSamples(pcmPath, samples);
  if (signal.aborted) {
    await native.whisper.discard(pcmPath);
    return { ok: false, cancelled: true };
  }
  const stop = () => void native.whisper.cancel(answer);
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await native.whisper.transcribe({ id: modelId, pcmPath, language, answer });
  } finally {
    signal.removeEventListener('abort', stop);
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
  const heard = await hearSamples(audio.getChannelData(0), options);
  return heard.ok ? { ok: true, value: { cues: fitCues(heard.value.segments), language: heard.value.language } } : heard;
}
