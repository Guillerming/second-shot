import type { AudioBufferSink } from 'mediabunny';
import { MAX_NESTING, findAsset, findSequence } from '../core/project';
import { clipEnd, findTrack, sourceTime } from '../core/timeline';
import type { Project, Sequence } from '../core/types';
import type { MediaLibrary } from './library';

/** The volume of one clip over time. A sound inside nested sequences carries one per level. */
export interface Envelope {
  /** Where the clip starts and ends, in seconds of the sequence being played. */
  readonly start: number;
  readonly end: number;
  readonly volume: number;
  readonly fadeIn: number;
  readonly fadeOut: number;
}

/** A stretch of one file's audio and when it sounds in the sequence being played. */
export interface Voice {
  /** Unique per clip, including the nested sequences it sits in. */
  readonly key: string;
  readonly assetId: string;
  readonly start: number;
  /** First source second that sounds. */
  readonly in: number;
  /** Seconds it sounds for, in the sequence being played. */
  readonly duration: number;
  /** Source seconds that go by in one second of the sequence: the speed of the clip times that of every nest around it. */
  readonly rate: number;
  readonly envelopes: readonly Envelope[];
}

export interface AudioSchedule {
  readonly context: BaseAudioContext;
  readonly destination: AudioNode;
  /** Timeline second that plays at `contextOrigin` on the context clock. */
  readonly timelineOrigin: number;
  readonly contextOrigin: number;
  /** Seconds of audio to keep queued ahead of the clock. Infinity never waits for it (offline mixing). */
  readonly lookahead: number;
  /** Timeline second where this stretch ends. Infinity when playing live. */
  readonly until: number;
  readonly signal: AbortSignal;
}

interface Scope {
  /** A time of this sequence, times `scale` plus `offset`, is the time in the sequence being played. */
  readonly offset: number;
  /** Below 1 inside a nest that runs fast: its seconds go by quicker than those of the sequence being played. */
  readonly scale: number;
  /** The part of this sequence that is heard, in its own seconds. */
  readonly from: number;
  readonly to: number;
  readonly envelopes: readonly Envelope[];
  readonly path: string;
  readonly depth: number;
}

/**
 * Everything that sounds in a sequence, flattened: clips on unmuted tracks, and the clips
 * inside nested sequences cut to the part of them each nest shows.
 */
export function collectVoices(project: Project, sequence: Sequence, isOnline: (assetId: string) => boolean): Voice[] {
  return gather(project, sequence, isOnline, { offset: 0, scale: 1, from: -Infinity, to: Infinity, envelopes: [], path: '', depth: 0 });
}

function gather(project: Project, sequence: Sequence, isOnline: (assetId: string) => boolean, scope: Scope): Voice[] {
  return sequence.clips.flatMap((clip): Voice[] => {
    const track = findTrack(sequence, clip.trackId);
    if (!track || track.muted || clip.muted || clip.volume <= 0) return [];
    const from = Math.max(clip.start, scope.from);
    const to = Math.min(clipEnd(clip), scope.to);
    if (to <= from) return [];
    const key = `${scope.path}/${clip.id}`;
    const outer = (time: number) => scope.offset + time * scope.scale;
    const envelopes = [...scope.envelopes, {
      start: outer(clip.start), end: outer(clipEnd(clip)), volume: clip.volume,
      fadeIn: clip.fadeIn * scope.scale, fadeOut: clip.fadeOut * scope.scale,
    }];
    const { source } = clip;
    if (source.type === 'sequence') {
      const inner = findSequence(project, source.sequenceId);
      if (!inner || scope.depth >= MAX_NESTING) return [];
      return gather(project, inner, isOnline, {
        offset: outer(clip.start - clip.in / clip.speed),
        scale: scope.scale / clip.speed,
        from: sourceTime(clip, from),
        to: sourceTime(clip, to),
        envelopes,
        path: key,
        depth: scope.depth + 1,
      });
    }
    if (source.type !== 'asset') return [];
    const asset = findAsset(project, source.assetId);
    if (!asset?.hasAudio || !isOnline(asset.id)) return [];
    return [{ key, assetId: asset.id, start: outer(from), in: sourceTime(clip, from), duration: (to - from) * scope.scale, rate: clip.speed / scope.scale, envelopes }];
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Seconds of sound put together into one piece before it is queued. */
const JOINED_SECONDS = 0.5;

interface Piece {
  readonly buffer: AudioBuffer;
  readonly timestamp: number;
}

/**
 * Glues the short pieces a decoder gives (a fiftieth of a second each) into longer ones.
 * Each piece is played by its own node, and at a speed other than 1 every join between
 * two nodes is a tiny step in the sound: fewer joins, and far fewer nodes to keep track of.
 */
export async function* joined(pieces: AsyncIterable<Piece>, seconds = JOINED_SECONDS): AsyncGenerator<Piece> {
  let held: Piece[] = [];
  const length = () => held.reduce((sum, piece) => sum + piece.buffer.length, 0);
  const flush = (): Piece => {
    const [first] = held;
    const whole = new AudioBuffer({ length: length(), numberOfChannels: first.buffer.numberOfChannels, sampleRate: first.buffer.sampleRate });
    let offset = 0;
    for (const { buffer } of held) {
      for (let channel = 0; channel < buffer.numberOfChannels; channel++) whole.copyToChannel(buffer.getChannelData(channel), channel, offset);
      offset += buffer.length;
    }
    held = [];
    return { buffer: whole, timestamp: first.timestamp };
  };
  for await (const piece of pieces) {
    const last = held[held.length - 1];
    const follows = last
      && last.buffer.sampleRate === piece.buffer.sampleRate
      && last.buffer.numberOfChannels === piece.buffer.numberOfChannels
      && Math.abs(last.timestamp + last.buffer.duration - piece.timestamp) < 1 / piece.buffer.sampleRate;
    if (last && !follows) yield flush();
    held.push(piece);
    if (length() >= seconds * piece.buffer.sampleRate) yield flush();
  }
  if (held.length > 0) yield flush();
}

/** Decodes a voice and queues it on an audio context, with the volume and fades of every clip it sits in. */
export async function scheduleVoice(voice: Voice, sink: AudioBufferSink, schedule: AudioSchedule): Promise<void> {
  const { context, timelineOrigin, contextOrigin, signal } = schedule;
  const toContext = (timeline: number) => contextOrigin + (timeline - timelineOrigin);
  const from = Math.max(voice.start, timelineOrigin);
  const end = Math.min(voice.start + voice.duration, schedule.until);
  if (from >= end) return;

  // One volume stage per clip, chained: the innermost clip first.
  const gains = voice.envelopes.map((envelope) => {
    const gain = context.createGain();
    applyEnvelope(gain.gain, envelope, from, toContext);
    return gain;
  });
  gains.forEach((gain, index) => gain.connect(gains[index - 1] ?? schedule.destination));
  const input = gains[gains.length - 1];

  const nodes: AudioBufferSourceNode[] = [];
  signal.addEventListener('abort', () => {
    nodes.forEach((n) => n.stop());
    gains.forEach((gain) => gain.disconnect());
  }, { once: true });

  const { rate } = voice;
  const sourceFrom = voice.in + (from - voice.start) * rate;
  const sourceEnd = voice.in + (end - voice.start) * rate;
  for await (const { buffer, timestamp } of joined(sink.buffers(sourceFrom, sourceEnd))) {
    if (signal.aborted) return;
    const timeline = voice.start + (timestamp - voice.in) / rate;
    // Skip what falls before the start point, and whatever the clock has already passed
    // while this buffer was being decoded, so late audio never plays out of step.
    const late = Math.max(0, context.currentTime - toContext(timeline));
    const skip = Math.max(0, from - timeline, late);
    if (skip >= buffer.duration / rate) continue;
    const node = context.createBufferSource();
    node.buffer = buffer;
    // A fast or slow clip sounds as tape does: quicker and higher, or slower and lower.
    node.playbackRate.value = rate;
    node.connect(input);
    // The offset and the length are seconds of the buffer, whatever the speed it plays at.
    node.start(toContext(timeline + skip), skip * rate, Math.min(buffer.duration - skip * rate, (end - timeline - skip) * rate));
    nodes.push(node);
    while (!signal.aborted && toContext(timeline) - context.currentTime > schedule.lookahead) await sleep(100);
  }
}

function applyEnvelope(param: AudioParam, envelope: Envelope, from: number, toContext: (t: number) => number): void {
  const { start, end, fadeIn, fadeOut, volume } = envelope;
  const level = (timeline: number) => {
    const rise = fadeIn > 0 ? Math.min(1, (timeline - start) / fadeIn) : 1;
    const fall = fadeOut > 0 ? Math.min(1, (end - timeline) / fadeOut) : 1;
    return volume * Math.max(0, Math.min(rise, fall));
  };
  param.setValueAtTime(level(from), toContext(from));
  const points = [start + fadeIn, end - fadeOut, end].filter((t) => t > from).sort((a, b) => a - b);
  for (const point of points) param.linearRampToValueAtTime(level(point), toContext(point));
}

export interface MixFormat {
  readonly channels: number;
  readonly sampleRate: number;
}

/**
 * Seconds mixed at a time. An offline context visits every queued piece of sound on every
 * step it renders, so queueing a whole long sequence at once never finishes: a stretch
 * this short holds a few hundred pieces, and only one of them is in memory at a time.
 */
const MIX_WINDOW_SECONDS = 10;

/** Whether anything in a sequence makes a sound. */
export function hasSound(project: Project, sequence: Sequence, media: MediaLibrary): boolean {
  return collectVoices(project, sequence, (id) => media.isOnline(id)).length > 0;
}

/** Mixes everything that sounds in a sequence, offline, and hands it over one stretch after another, in order. */
export async function* mixWindows(
  project: Project, sequence: Sequence, media: MediaLibrary, duration: number, signal: AbortSignal, format: MixFormat,
): AsyncGenerator<AudioBuffer> {
  const voices = collectVoices(project, sequence, (id) => media.isOnline(id));
  const frames = Math.ceil(duration * format.sampleRate);
  const windowFrames = MIX_WINDOW_SECONDS * format.sampleRate;
  for (let offset = 0; offset < frames && !signal.aborted; offset += windowFrames) {
    const length = Math.min(windowFrames, frames - offset);
    const from = offset / format.sampleRate;
    const until = (offset + length) / format.sampleRate;
    const context = new OfflineAudioContext(format.channels, length, format.sampleRate);
    // Each window listens for the cancel through a relay of its own, dropped when the window is done:
    // listeners left on the outer signal would keep the decoded sound of every window alive to the end.
    const local = new AbortController();
    const relay = () => local.abort();
    signal.addEventListener('abort', relay, { once: true });
    let mixed: AudioBuffer;
    try {
      await Promise.all(voices
        .filter((voice) => voice.start < until && voice.start + voice.duration > from)
        .map((voice) => {
          const sink = media.audioSink(voice.assetId);
          return sink ? scheduleVoice(voice, sink, {
            context, destination: context.destination, timelineOrigin: from, contextOrigin: 0, lookahead: Infinity, until, signal: local.signal,
          }) : Promise.resolve();
        }));
      if (signal.aborted) return;
      mixed = await context.startRendering();
    } finally {
      signal.removeEventListener('abort', relay);
    }
    yield mixed;
  }
}

/** The whole mix of a sequence in one buffer. Null when nothing sounds. For short formats only (speech recognition). */
export async function mixdown(
  project: Project, sequence: Sequence, media: MediaLibrary, duration: number, signal: AbortSignal, format: MixFormat,
): Promise<AudioBuffer | null> {
  if (duration <= 0 || !hasSound(project, sequence, media)) return null;
  const whole = new AudioBuffer({ length: Math.ceil(duration * format.sampleRate), numberOfChannels: format.channels, sampleRate: format.sampleRate });
  let offset = 0;
  for await (const part of mixWindows(project, sequence, media, duration, signal, format)) {
    for (let channel = 0; channel < format.channels; channel++) whole.copyToChannel(part.getChannelData(channel), channel, offset);
    offset += part.length;
  }
  return whole;
}
