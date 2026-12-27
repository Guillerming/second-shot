import type { Store } from '../core/store';
import { snapToFrame } from '../core/time';
import { sequenceDuration } from '../core/timeline';
import type { Project, Sequence } from '../core/types';
import { collectVoices, scheduleVoice } from '../media/audio';
import type { MediaLibrary } from '../media/library';
import type { LutLibrary } from '../media/luts';
import { FrameRenderer } from '../render/frameRenderer';

const AUDIO_LOOKAHEAD = 1.5;
/** Clips starting within this many seconds get their audio queued. */
const AUDIO_PREROLL = 1;
const AUDIO_WARMUP_DELAY_MS = 300;

/** The program monitor: owns the playhead, plays audio and keeps the picture in step with it. */
export class Engine {
  time = 0;
  playing = false;

  private renderer: FrameRenderer;
  private audio: AudioContext | null = null;
  private abort: AbortController | null = null;
  private scheduled = new Set<string>();
  private origin = { timeline: 0, context: 0 };
  private dirty = true;
  private listeners = new Set<() => void>();
  /** Where the playhead was left in each sequence, to come back to it with its tab. */
  private playheads = new Map<string, number>();

  constructor(canvas: HTMLCanvasElement, private readonly store: Store, private readonly media: MediaLibrary, luts: LutLibrary) {
    this.renderer = new FrameRenderer(canvas, media, luts, () => { this.dirty = true; });
    let lastProject = store.project;
    let lastSequence = store.sequence.id;
    store.subscribe(() => {
      const sequenceId = store.sequence.id;
      if (sequenceId !== lastSequence) {
        if (this.playing) this.pause();
        this.playheads.set(lastSequence, this.time);
        lastSequence = sequenceId;
        this.time = this.playheads.get(sequenceId) ?? 0;
        this.dirty = true;
        this.emit();
      }
      if (store.project !== lastProject) {
        lastProject = store.project;
        if (this.playing) this.pause();
        this.dirty = true;
      }
    });
    media.onChange(() => { this.dirty = true; });
    luts.onChange(() => { this.dirty = true; });
    requestAnimationFrame(this.tick);
    // Opening the audio device takes a moment that would otherwise freeze the first Play.
    setTimeout(() => { this.audio ??= new AudioContext({ latencyHint: 'interactive' }); }, AUDIO_WARMUP_DELAY_MS);
  }

  /** Fires on every playhead move and on play/pause. */
  onChange(listener: () => void): void { this.listeners.add(listener); }
  invalidate(): void { this.dirty = true; }

  /** Back to the start with no decoder alive. Call it before closing the media of a project. */
  reset(): void {
    this.pause();
    this.renderer.reset();
    this.playheads.clear();
    this.seek(0);
  }

  play(): void {
    if (this.playing) return;
    const duration = sequenceDuration(this.store.sequence);
    if (duration <= 0) return;
    // Pausing snaps to a frame, which can land just short of the end: treat the last frame as the end.
    if (this.time >= duration - 1 / this.store.sequence.fps) this.time = 0;
    this.audio ??= new AudioContext({ latencyHint: 'interactive' });
    void this.audio.resume();
    this.abort = new AbortController();
    this.scheduled.clear();
    this.origin = { timeline: this.time, context: this.audio.currentTime + 0.06 };
    this.playing = true;
    this.emit();
  }

  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    this.abort?.abort();
    this.abort = null;
    this.time = snapToFrame(this.time, this.store.sequence.fps);
    this.dirty = true;
    this.emit();
  }

  toggle(): void { this.playing ? this.pause() : this.play(); }

  seek(time: number): void {
    if (this.playing) this.pause();
    const next = Math.max(0, time);
    if (next === this.time) return;
    this.time = next;
    this.dirty = true;
    this.emit();
  }

  /**
   * A small copy of what the monitor shows now, as RGBA bytes, for measuring it. With
   * `levelsOf`, what goes into the levels of that clip; null if it is not under the playhead.
   */
  probe(levelsOf?: string): Uint8Array | null {
    return this.renderer.probe(this.store.project, this.store.sequence.id, this.time, { subtitles: true }, levelsOf);
  }

  /** Moves the playhead by whole frames. */
  step(frames: number): void {
    const { fps } = this.store.sequence;
    this.seek(snapToFrame(this.time, fps) + frames / fps);
  }

  private tick = (): void => {
    requestAnimationFrame(this.tick);
    const project = this.store.project;
    const sequence = this.store.sequence;
    if (this.playing && this.audio) {
      const elapsed = Math.max(0, this.audio.currentTime - this.origin.context);
      this.time = this.origin.timeline + elapsed;
      if (this.time >= sequenceDuration(sequence)) {
        this.time = sequenceDuration(sequence);
        this.pause();
      } else {
        this.queueAudio(project, sequence);
        this.emit();
      }
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.renderer.render(project, sequence.id, this.time, { subtitles: true }, this.playing);
  };

  private queueAudio(project: Project, sequence: Sequence): void {
    if (!this.audio || !this.abort) return;
    for (const voice of collectVoices(project, sequence, (id) => this.media.isOnline(id))) {
      if (this.scheduled.has(voice.key) || voice.start + voice.duration <= this.time || voice.start > this.time + AUDIO_PREROLL) continue;
      const sink = this.media.audioSink(voice.assetId);
      if (!sink) continue;
      this.scheduled.add(voice.key);
      scheduleVoice(voice, sink, {
        context: this.audio,
        destination: this.audio.destination,
        timelineOrigin: this.origin.timeline,
        contextOrigin: this.origin.context,
        lookahead: AUDIO_LOOKAHEAD,
        until: Infinity,
        signal: this.abort.signal,
      }).catch((error) => console.error('Fallo al reproducir el audio', error));
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
