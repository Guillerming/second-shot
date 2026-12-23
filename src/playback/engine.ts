import { clipEnd, findAsset, findTrack, sequenceDuration } from '../core/project';
import type { Store } from '../core/store';
import { snapToFrame } from '../core/time';
import type { Clip, Project } from '../core/types';
import { scheduleClipAudio } from '../media/audio';
import type { MediaLibrary } from '../media/library';
import { FrameRenderer } from '../render/frameRenderer';

const AUDIO_LOOKAHEAD = 1.5;
/** Clips starting within this many seconds get their audio queued. */
const AUDIO_PREROLL = 1;
const AUDIO_WARMUP_DELAY_MS = 300;

/** Clips whose audio should sound: online, not muted, on a track that is not muted. */
export function audibleClips(project: Project, media: MediaLibrary): Clip[] {
  return project.clips.filter((clip) => {
    const asset = findAsset(project, clip.assetId);
    const track = findTrack(project, clip.trackId);
    return asset?.hasAudio && track && !track.muted && !clip.muted && clip.volume > 0 && media.isOnline(asset.id);
  });
}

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

  constructor(canvas: HTMLCanvasElement, private readonly store: Store, private readonly media: MediaLibrary) {
    this.renderer = new FrameRenderer(canvas, media, () => { this.dirty = true; });
    let lastProject = store.project;
    store.subscribe(() => {
      if (store.project !== lastProject) {
        lastProject = store.project;
        if (this.playing) this.pause();
        this.dirty = true;
      }
    });
    media.onChange(() => { this.dirty = true; });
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
    this.seek(0);
  }

  play(): void {
    if (this.playing) return;
    const duration = sequenceDuration(this.store.project);
    if (duration <= 0) return;
    // Pausing snaps to a frame, which can land just short of the end: treat the last frame as the end.
    if (this.time >= duration - 1 / this.store.project.sequence.fps) this.time = 0;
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
    this.time = snapToFrame(this.time, this.store.project.sequence.fps);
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

  /** Moves the playhead by whole frames. */
  step(frames: number): void {
    const { fps } = this.store.project.sequence;
    this.seek(snapToFrame(this.time, fps) + frames / fps);
  }

  private tick = (): void => {
    requestAnimationFrame(this.tick);
    const project = this.store.project;
    if (this.playing && this.audio) {
      const elapsed = Math.max(0, this.audio.currentTime - this.origin.context);
      this.time = this.origin.timeline + elapsed;
      if (this.time >= sequenceDuration(project)) {
        this.time = sequenceDuration(project);
        this.pause();
      } else {
        this.queueAudio(project);
        this.emit();
      }
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.renderer.render(project, this.time, this.playing);
  };

  private queueAudio(project: Project): void {
    if (!this.audio || !this.abort) return;
    for (const clip of audibleClips(project, this.media)) {
      if (this.scheduled.has(clip.id) || clipEnd(clip) <= this.time || clip.start > this.time + AUDIO_PREROLL) continue;
      const sink = this.media.audioSink(clip.assetId);
      if (!sink) continue;
      this.scheduled.add(clip.id);
      scheduleClipAudio(clip, sink, {
        context: this.audio,
        destination: this.audio.destination,
        timelineOrigin: this.origin.timeline,
        contextOrigin: this.origin.context,
        lookahead: AUDIO_LOOKAHEAD,
        signal: this.abort.signal,
      }).catch((error) => console.error('Fallo al reproducir el audio', error));
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
