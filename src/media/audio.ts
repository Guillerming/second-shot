import type { AudioBufferSink } from 'mediabunny';
import { clipEnd } from '../core/project';
import type { Clip } from '../core/types';

export interface AudioSchedule {
  readonly context: BaseAudioContext;
  readonly destination: AudioNode;
  /** Timeline second that plays at `contextOrigin` on the context clock. */
  readonly timelineOrigin: number;
  readonly contextOrigin: number;
  /** Seconds of audio to keep queued ahead of the clock. Infinity renders everything (export). */
  readonly lookahead: number;
  readonly signal: AbortSignal;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Decodes a clip's audio and queues it on an audio context, with its volume and fades. */
export async function scheduleClipAudio(clip: Clip, sink: AudioBufferSink, schedule: AudioSchedule): Promise<void> {
  const { context, timelineOrigin, contextOrigin, signal } = schedule;
  const toContext = (timeline: number) => contextOrigin + (timeline - timelineOrigin);
  const from = Math.max(clip.start, timelineOrigin);
  const end = clipEnd(clip);
  if (from >= end) return;

  const gain = context.createGain();
  gain.connect(schedule.destination);
  applyEnvelope(gain.gain, clip, from, toContext);

  const nodes: AudioBufferSourceNode[] = [];
  signal.addEventListener('abort', () => {
    nodes.forEach((n) => n.stop());
    gain.disconnect();
  }, { once: true });

  const sourceFrom = clip.in + (from - clip.start);
  const sourceEnd = clip.in + clip.duration;
  for await (const { buffer, timestamp } of sink.buffers(sourceFrom, sourceEnd)) {
    if (signal.aborted) return;
    const timeline = clip.start + (timestamp - clip.in);
    // Skip what falls before the start point, and whatever the clock has already passed
    // while this buffer was being decoded, so late audio never plays out of step.
    const late = Math.max(0, context.currentTime - toContext(timeline));
    const skip = Math.max(0, from - timeline, late);
    if (skip >= buffer.duration) continue;
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(gain);
    node.start(toContext(timeline + skip), skip, Math.min(buffer.duration - skip, end - timeline - skip));
    nodes.push(node);
    while (!signal.aborted && toContext(timeline) - context.currentTime > schedule.lookahead) await sleep(100);
  }
}

function applyEnvelope(param: AudioParam, clip: Clip, from: number, toContext: (t: number) => number): void {
  const end = clipEnd(clip);
  const level = (timeline: number) => {
    const fadeIn = clip.fadeIn > 0 ? Math.min(1, (timeline - clip.start) / clip.fadeIn) : 1;
    const fadeOut = clip.fadeOut > 0 ? Math.min(1, (end - timeline) / clip.fadeOut) : 1;
    return clip.volume * Math.max(0, Math.min(fadeIn, fadeOut));
  };
  param.setValueAtTime(level(from), toContext(from));
  const points = [clip.start + clip.fadeIn, end - clip.fadeOut, end].filter((t) => t > from).sort((a, b) => a - b);
  for (const point of points) param.linearRampToValueAtTime(level(point), toContext(point));
}
