import { createListener, type ListenerOptions } from '../core/magic/listening';
import { SPEECH_RATE } from '../media/speech';
import { native } from './native';

/** Voices of macOS that sound like a person, the best first. The rest of the Spanish ones are novelties. */
const PREFERRED = ['Mónica', 'Marisol', 'Jorge', 'Paulina'];
const BETTER = /premium|enhanced|mejorad|alta calidad/i;
/** The system never says how long it will take: this long per character, and then it is given up as finished. */
const MAX_SECONDS_PER_CHARACTER = 0.2;

function pickVoice(voices: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const spanish = voices.filter((v) => v.localService && v.lang.replace('_', '-').startsWith('es'));
  const score = (voice: SpeechSynthesisVoice) => {
    const known = PREFERRED.findIndex((name) => voice.name.startsWith(name));
    return (known < 0 ? 0 : 20 - known) + (known >= 0 && BETTER.test(voice.name) ? 40 : 0) + (voice.lang.endsWith('ES') ? 1 : 0);
  };
  return [...spanish].sort((a, b) => score(b) - score(a))[0] ?? null;
}

/** The voices of the system arrive some time after they are first asked for. */
function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  const ready = speechSynthesis.getVoices();
  if (ready.length > 0) return Promise.resolve(ready);
  return new Promise((resolve) => {
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener('voiceschanged', done, { once: true });
    // The first time after the Mac starts it takes a few seconds.
    setTimeout(done, 5000);
  });
}

/** Says something out loud with a voice of the Mac, telling when each word starts. Resolves when it has finished, was stopped, or could not. */
export async function say(text: string, signal: AbortSignal, onWord: () => void = () => {}): Promise<void> {
  const voice = pickVoice(await loadVoices());
  if (!voice || signal.aborted) return;
  const speech = new SpeechSynthesisUtterance(text);
  speech.voice = voice;
  speech.lang = voice.lang;
  await new Promise<void>((resolve) => {
    const stop = () => {
      speechSynthesis.cancel();
      finish();
    };
    const timer = setTimeout(stop, 3000 + text.length * MAX_SECONDS_PER_CHARACTER * 1000);
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve();
    };
    speech.addEventListener('boundary', onWord);
    speech.addEventListener('end', finish);
    speech.addEventListener('error', finish);
    signal.addEventListener('abort', stop, { once: true });
    speechSynthesis.cancel();
    speechSynthesis.speak(speech);
  });
}

// Part of Chromium, and not yet of the types TypeScript ships.
declare class MediaStreamTrackProcessor {
  constructor(options: { track: MediaStreamTrack });
  readonly readable: ReadableStream<AudioData>;
}

export interface Hearing extends ListenerOptions {
  /** Seconds without a voice after which it gives up. Null never does. */
  readonly patience: number | null;
  /** Ends the turn at once, keeping what was heard. */
  readonly finish: AbortSignal;
  /** Drops the turn. */
  readonly signal: AbortSignal;
  /** How loud the microphone is right now, 0 to 1, and whether a voice has been heard yet. */
  readonly onLevel: (level: number, talking: boolean) => void;
}

export class MicrophoneError extends Error {}

/**
 * Listens to the microphone until whoever is talking stops. Resolves to the sound, as the
 * speech model wants it, or to null when nobody said anything. Nothing is written or sent.
 */
export async function listen({ patience, finish, signal, onLevel, ...options }: Hearing): Promise<Float32Array | null> {
  if (!(await native.allowMicrophone())) throw new MicrophoneError('Second Shot no tiene permiso para usar el micrófono. Se da en Ajustes del Sistema › Privacidad y seguridad › Micrófono.');
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (error) {
    console.error(error);
    throw new MicrophoneError('No encuentro ningún micrófono que funcione.');
  }
  const [track] = stream.getAudioTracks();
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  const leave = () => void reader.cancel();
  signal.addEventListener('abort', leave, { once: true });
  finish.addEventListener('abort', leave, { once: true });
  const pieces: Float32Array<ArrayBuffer>[] = [];
  const listener = createListener(options);
  let rate = SPEECH_RATE;
  let talked = false;
  let waited = 0;
  try {
    while (!signal.aborted && !finish.aborted) {
      const { value: data, done } = await reader.read();
      if (done) break;
      const piece = new Float32Array(data.numberOfFrames);
      data.copyTo(piece, { planeIndex: 0, format: 'f32-planar' });
      rate = data.sampleRate;
      data.close();
      pieces.push(piece);
      const level = Math.sqrt(piece.reduce((sum, v) => sum + v * v, 0) / Math.max(1, piece.length));
      const state = listener.hear(level, piece.length / rate);
      talked ||= state !== 'waiting';
      onLevel(Math.min(1, level * 6), talked);
      waited += piece.length / rate;
      if (state === 'done' || (!talked && patience !== null && waited > patience)) break;
    }
  } finally {
    signal.removeEventListener('abort', leave);
    finish.removeEventListener('abort', leave);
    await reader.cancel().catch(() => {});
    track.stop();
  }
  return talked && !signal.aborted ? resample(pieces, rate) : null;
}

async function resample(pieces: readonly Float32Array<ArrayBuffer>[], rate: number): Promise<Float32Array> {
  const length = pieces.reduce((sum, p) => sum + p.length, 0);
  const whole = new AudioBuffer({ length, numberOfChannels: 1, sampleRate: rate });
  let at = 0;
  for (const piece of pieces) {
    whole.copyToChannel(piece, 0, at);
    at += piece.length;
  }
  const context = new OfflineAudioContext(1, Math.ceil((length / rate) * SPEECH_RATE), SPEECH_RATE);
  const node = context.createBufferSource();
  node.buffer = whole;
  node.connect(context.destination);
  node.start();
  return (await context.startRendering()).getChannelData(0);
}
