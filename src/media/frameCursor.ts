import type { VideoSample, VideoSampleSink } from 'mediabunny';

/** Forward jumps longer than this (seconds) seek instead of decoding everything in between. */
const SEEK_THRESHOLD = 1;
const EPSILON = 1e-4;

/**
 * Keeps the decoded frame for a moving target time on one video track.
 * Playing forward it decodes sequentially (one frame ahead); any other move seeks.
 */
export class FrameCursor {
  /** Bumps whenever `frame` changes, so callers know when to upload it again. */
  version = 0;
  /** Set when decoding broke. The preview keeps its last frame; the export path throws it. */
  error: unknown = null;

  private iterator: AsyncGenerator<VideoSample, void, unknown> | null = null;
  private current: VideoSample | null = null;
  private next: VideoSample | null = null;
  private ended = false;
  private target = 0;
  private lastSeek: number | null = null;
  private running: Promise<void> | null = null;
  private disposed = false;

  constructor(private readonly sink: VideoSampleSink, private readonly onFrame: () => void) {}

  get frame(): VideoSample | null { return this.current; }

  /** Asks for the frame at `time` without waiting. `onFrame` fires when it arrives. */
  request(time: number): void {
    this.target = Math.max(0, time);
    this.start();
  }

  /** Resolves with the exact frame at `time` (export path). */
  async frameAt(time: number): Promise<VideoSample | null> {
    this.target = Math.max(0, time);
    while (!this.disposed && !this.error) {
      await this.start();
      if (this.settled()) break;
    }
    if (this.error) throw this.error;
    return this.current;
  }

  dispose(): void {
    this.disposed = true;
    void this.running?.finally(() => this.release());
    if (!this.running) this.release();
  }

  private start(): Promise<void> {
    this.running ??= this.pump()
      .catch((error) => {
        // A decoder cut short on purpose (its clip or file went away) is not a failure.
        if (this.disposed) return;
        this.error = error;
        console.error('Fallo al descodificar', error);
      })
      .finally(() => { this.running = null; });
    return this.running;
  }

  private needsSeek(): boolean {
    if (!this.iterator || !this.current) return true;
    const t = this.target;
    return t < this.current.timestamp - EPSILON || t > this.current.timestamp + this.current.duration + SEEK_THRESHOLD;
  }

  private settled(): boolean {
    if (this.needsSeek()) return this.lastSeek === this.target;
    if (this.next) return this.next.timestamp > this.target + EPSILON;
    return this.ended;
  }

  private async pump(): Promise<void> {
    while (!this.disposed && !this.settled()) {
      if (this.needsSeek()) {
        await this.seek(this.target);
      } else if (this.next) {
        this.show(this.next);
        this.next = null;
        // Having moved on, the last seek point is a valid place to seek back to.
        this.lastSeek = null;
      } else {
        const result = await this.iterator!.next();
        if (result.done) this.ended = true;
        else this.next = result.value;
      }
    }
  }

  private async seek(time: number): Promise<void> {
    this.lastSeek = time;
    await this.iterator?.return();
    this.next?.close();
    this.next = null;
    this.ended = false;
    this.iterator = this.sink.samples(time);
    const result = await this.iterator.next();
    if (result.done) this.ended = true;
    else this.show(result.value);
  }

  private show(sample: VideoSample): void {
    if (this.disposed) {
      sample.close();
      return;
    }
    this.current?.close();
    this.current = sample;
    this.version++;
    this.onFrame();
  }

  private release(): void {
    void this.iterator?.return();
    this.current?.close();
    this.next?.close();
    this.current = this.next = this.iterator = null;
  }
}
