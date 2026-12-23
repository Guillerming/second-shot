import type { VideoSample, VideoSampleSink } from 'mediabunny';
import { describe, expect, test } from 'vitest';
import { FrameCursor } from './frameCursor';

const FPS = 10;

/** A sink that yields one fake frame every 0.1 s for 10 s and counts how often it was asked to seek. */
function fakeSink(failAt = Infinity) {
  const state = { seeks: 0, open: 0 };
  const sink = {
    async *samples(start: number) {
      state.seeks++;
      for (let frame = Math.floor(start * FPS + 1e-6); frame < 10 * FPS; frame++) {
        if (frame / FPS >= failAt) throw new Error('decode failed');
        state.open++;
        yield { timestamp: frame / FPS, duration: 1 / FPS, close: () => { state.open--; } } as unknown as VideoSample;
      }
    },
  } as unknown as VideoSampleSink;
  return { sink, state };
}

describe('FrameCursor', () => {
  test('plays forward without seeking again', async () => {
    const { sink, state } = fakeSink();
    const cursor = new FrameCursor(sink, () => {});
    for (const time of [0, 0.1, 0.2, 0.35]) await cursor.frameAt(time);
    expect(cursor.frame?.timestamp).toBeCloseTo(0.3);
    expect(state.seeks).toBe(1);
  });

  test('returning to the point it last seeked to shows that frame again', async () => {
    const { sink } = fakeSink();
    const cursor = new FrameCursor(sink, () => {});
    await cursor.frameAt(0);
    await cursor.frameAt(0.5);
    expect((await cursor.frameAt(0))?.timestamp).toBe(0);
  });

  test('a long jump seeks instead of decoding everything in between', async () => {
    const { sink, state } = fakeSink();
    const cursor = new FrameCursor(sink, () => {});
    await cursor.frameAt(0);
    expect((await cursor.frameAt(7))?.timestamp).toBeCloseTo(7);
    expect(state.seeks).toBe(2);
  });

  test('holds the last frame past the end of the track', async () => {
    const { sink } = fakeSink();
    const cursor = new FrameCursor(sink, () => {});
    await cursor.frameAt(9.8);
    expect((await cursor.frameAt(10.4))?.timestamp).toBeCloseTo(9.9);
  });

  test('a decode failure rejects instead of handing back a stale frame', async () => {
    const { sink } = fakeSink(0.3);
    const cursor = new FrameCursor(sink, () => {});
    await cursor.frameAt(0);
    await expect(cursor.frameAt(0.5)).rejects.toThrow('decode failed');
  });

  test('closes every frame it decoded once disposed', async () => {
    const { sink, state } = fakeSink();
    const cursor = new FrameCursor(sink, () => {});
    await cursor.frameAt(0);
    await cursor.frameAt(0.4);
    cursor.dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.open).toBe(0);
  });
});
