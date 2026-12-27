import { describe, expect, test } from 'vitest';
import { evaluate, neighborKeyframe, setValue, toggleAnimation, toggleKeyframe } from './keyframes';
import { Store } from './store';
import { snapTo, timecode } from './time';
import {
  clipEnd, fadeFactor, findClip, findFreeStart, insertClip, moveClip, removeClips,
  sequenceDuration, setClipSpeed, sourceTime, splitAt, splitClip, timelineTime, trimClip,
} from './timeline';
import { createSequence } from './project';
import type { Sequence } from './types';

const ASSET_SECONDS = 10;
const media = { type: 'asset', assetId: 'a1' } as const;

/** A sequence with one 10 second clip on its lower video track at each of the given times. */
function projectWith(...starts: number[]): { project: Sequence; ids: string[]; track: string } {
  let project = createSequence('Prueba');
  const track = project.tracks[1].id;
  const ids: string[] = [];
  for (const start of starts) {
    const result = insertClip(project, media, track, start, ASSET_SECONDS);
    project = result.sequence;
    ids.push(result.clip.id);
  }
  return { project, ids, track };
}

describe('timeline', () => {
  test('places a clip at the wanted time when the track is free', () => {
    const { project, ids } = projectWith(5);
    expect(findClip(project, ids[0])?.start).toBe(5);
    expect(sequenceDuration(project)).toBe(15);
  });

  test('pushes a clip to the nearest gap instead of overlapping', () => {
    const { project, track } = projectWith(0);
    expect(findFreeStart(project, track, 8, 10)).toBe(10);
    expect(findFreeStart(project, track, -3, 2)).toBe(10);
  });

  test('refuses to move a video clip onto an audio track', () => {
    const { project, ids } = projectWith(0);
    expect(moveClip(project, ids[0], project.tracks[2].id, 4)).toBe(project);
  });

  test('moves a clip to another video track', () => {
    const { project, ids } = projectWith(0, 20);
    const moved = moveClip(project, ids[1], project.tracks[0].id, 2);
    expect(findClip(moved, ids[1])).toMatchObject({ trackId: project.tracks[0].id, start: 2 });
  });

  test('splitting keeps the source in sync on both halves', () => {
    const { project, ids } = projectWith(2);
    const split = splitClip(project, ids[0], 6);
    const [left, right] = split.clips;
    expect(left).toMatchObject({ start: 2, in: 0, duration: 4 });
    expect(right).toMatchObject({ start: 6, in: 4, duration: 6 });
  });

  test('a cut that would leave a sliver changes nothing', () => {
    const { project, ids } = projectWith(0);
    expect(splitClip(project, ids[0], 1 / 30)).toBe(project);
    expect(splitClip(project, ids[0], 10 - 1 / 30)).toBe(project);
  });

  test('a cut outside the clip changes nothing', () => {
    const { project, ids } = projectWith(2);
    expect(splitClip(project, ids[0], 1)).toBe(project);
    expect(splitAt(project, 30)).toBe(project);
  });

  test('trimming the start cannot go before the source begins', () => {
    const { project, ids } = projectWith(5);
    const trimmed = trimClip(trimClip(project, ids[0], 'start', 8, ASSET_SECONDS), ids[0], 'start', 0, ASSET_SECONDS);
    expect(findClip(trimmed, ids[0])).toMatchObject({ start: 5, in: 0, duration: 10 });
  });

  test('trimming the end stops at the next clip and at the source end', () => {
    const { project, ids } = projectWith(0, 10);
    const shorter = trimClip(project, ids[0], 'end', 4);
    expect(clipEnd(findClip(shorter, ids[0])!)).toBe(4);
    expect(clipEnd(findClip(trimClip(shorter, ids[0], 'end', 50, ASSET_SECONDS), ids[0])!)).toBe(10);
  });

  test('a still or a title can be stretched both ways, with no source to run out of', () => {
    const { project, track } = projectWith();
    const { sequence, clip } = insertClip(project, { type: 'adjustment' }, track, 10, 5);
    const longer = trimClip(trimClip(sequence, clip.id, 'start', 2), clip.id, 'end', 60);
    expect(findClip(longer, clip.id)).toMatchObject({ start: 2, in: 0, duration: 58 });
  });

  test('ripple delete closes the gap on the same track only', () => {
    const { project, ids } = projectWith(0, 10, 20);
    const rippled = removeClips(project, [ids[0]], true);
    expect(rippled.clips.map((c) => c.start)).toEqual([0, 10]);
    expect(removeClips(project, [ids[0]]).clips.map((c) => c.start)).toEqual([10, 20]);
  });

  test('fades ramp opacity at both ends', () => {
    const { project, ids } = projectWith(0);
    const clip = { ...findClip(project, ids[0])!, fadeIn: 2, fadeOut: 1 };
    expect(fadeFactor(clip, 1)).toBe(0.5);
    expect(fadeFactor(clip, 5)).toBe(1);
    expect(fadeFactor(clip, 9.5)).toBe(0.5);
  });
});

describe('speed', () => {
  test('a faster clip gets shorter and still runs through the same stretch of source', () => {
    const { project, ids } = projectWith(2);
    const fast = findClip(setClipSpeed(project, ids[0], 4), ids[0])!;
    expect(fast).toMatchObject({ start: 2, in: 0, duration: 2.5, speed: 4 });
    expect(sourceTime(fast, 2)).toBe(0);
    expect(sourceTime(fast, 4.5)).toBe(10);
    expect(timelineTime(fast, 6)).toBe(3.5);
  });

  test('a slower clip stops at the next clip on its track instead of running over it', () => {
    const { project, ids } = projectWith(0, 14);
    const slow = findClip(setClipSpeed(project, ids[0], 0.5), ids[0])!;
    expect(slow).toMatchObject({ speed: 0.5, duration: 14 });
    expect(sourceTime(slow, 14)).toBe(7);
  });

  test('the speed stays within what the clip can take', () => {
    const { project, ids } = projectWith(0);
    expect(findClip(setClipSpeed(project, ids[0], 1000), ids[0])!.speed).toBe(16);
    expect(findClip(setClipSpeed(project, ids[0], 0), ids[0])!.speed).toBe(0.1);
    const short = trimClip(project, ids[0], 'end', 0.4);
    expect(findClip(setClipSpeed(short, ids[0], 16), ids[0])).toMatchObject({ speed: 4, duration: 0.1 });
  });

  test('cutting and trimming a fast clip keep each piece on its part of the source', () => {
    const { project, ids } = projectWith(0);
    const fast = setClipSpeed(project, ids[0], 2);
    const [left, right] = splitClip(fast, ids[0], 2).clips;
    expect(left).toMatchObject({ start: 0, in: 0, duration: 2 });
    expect(right).toMatchObject({ start: 2, in: 4, duration: 3, speed: 2 });
    const trimmed = findClip(trimClip(fast, ids[0], 'start', 1, ASSET_SECONDS), ids[0])!;
    expect(trimmed).toMatchObject({ start: 1, in: 2, duration: 4 });
    const grown = findClip(trimClip(trimClip(fast, ids[0], 'end', 2, ASSET_SECONDS), ids[0], 'end', 99, ASSET_SECONDS), ids[0])!;
    expect(grown.duration).toBe(5);
  });

  test('going back to normal speed gives the clip its length back', () => {
    const { project, ids } = projectWith(0);
    const back = setClipSpeed(setClipSpeed(project, ids[0], 8), ids[0], 1);
    expect(findClip(back, ids[0])).toMatchObject({ speed: 1, duration: 10 });
  });
});

describe('keyframes', () => {
  const base = () => { const { project, ids } = projectWith(0); return findClip(project, ids[0])!; };

  test('a property without keyframes returns its base value', () => {
    expect(evaluate(setValue(base(), 'yaw', 3, 45), 'yaw', 7)).toBe(45);
  });

  test('animated values ease between keyframes and hold outside them', () => {
    let clip = toggleAnimation(setValue(base(), 'yaw', 0, 0), 'yaw', 2);
    clip = setValue(clip, 'yaw', 4, 90);
    expect(evaluate(clip, 'yaw', 0)).toBe(0);
    expect(evaluate(clip, 'yaw', 3)).toBe(45);
    expect(evaluate(clip, 'yaw', 2.5)).toBeLessThan(22.5);
    expect(evaluate(clip, 'yaw', 9)).toBe(90);
  });

  test('setting a value on an existing keyframe replaces it', () => {
    let clip = toggleAnimation(base(), 'fov', 1);
    clip = setValue(clip, 'fov', 1, 60);
    expect(clip.keyframes.fov).toEqual([{ t: 1, v: 60 }]);
  });

  test('values are clamped to the property range', () => {
    expect(setValue(base(), 'pitch', 0, 500).props.pitch).toBe(90);
  });

  test('turning animation off keeps the value under the playhead', () => {
    let clip = toggleAnimation(base(), 'yaw', 0);
    clip = setValue(clip, 'yaw', 4, 80);
    const still = toggleAnimation(clip, 'yaw', 4);
    expect(still.keyframes.yaw).toBeUndefined();
    expect(still.props.yaw).toBe(80);
  });

  test('toggles and navigates keyframes', () => {
    let clip = toggleAnimation(base(), 'yaw', 1);
    clip = toggleKeyframe(clip, 'yaw', 5);
    expect(neighborKeyframe(clip, 'yaw', 1, 1)).toBe(5);
    expect(neighborKeyframe(clip, 'yaw', 5, -1)).toBe(1);
    expect(neighborKeyframe(clip, 'yaw', 5, 1)).toBeNull();
    expect(toggleKeyframe(clip, 'yaw', 5).keyframes.yaw).toHaveLength(1);
  });
});

describe('store', () => {
  test('a drag made of many mutations undoes in one step', () => {
    const store = new Store();
    const before = store.project;
    store.begin();
    store.mutate((p) => ({ ...p, name: 'a' }));
    store.mutate((p) => ({ ...p, name: 'b' }));
    expect(store.project.name).toBe('b');
    store.undo();
    expect(store.project).toBe(before);
    store.redo();
    expect(store.project.name).toBe('b');
  });

  test('a drag that starts with a rejected move still undoes as one step', () => {
    const store = new Store();
    store.commit((p) => ({ ...p, name: 'before' }));
    store.begin();
    store.mutate((p) => p);
    store.mutate((p) => ({ ...p, name: 'dragged' }));
    store.mutate((p) => ({ ...p, name: 'dropped' }));
    store.undo();
    expect(store.project.name).toBe('before');
  });

  test('a change that returns the same project leaves no undo step', () => {
    const store = new Store();
    store.commit((p) => p);
    expect(store.canUndo).toBe(false);
  });
});

describe('time', () => {
  test('formats timecode', () => {
    expect(timecode(3661.5, 30)).toBe('01:01:01:15');
    expect(timecode(0.999, 30)).toBe('00:00:01:00');
  });

  test('snaps only within tolerance', () => {
    expect(snapTo(4.9, [5, 10], 0.2)).toBe(5);
    expect(snapTo(4.5, [5, 10], 0.2)).toBe(4.5);
  });
});
