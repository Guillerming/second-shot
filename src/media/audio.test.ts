import { describe, expect, test } from 'vitest';
import { createProject, createSequence } from '../core/project';
import { insertClip, setClipSpeed, updateClip } from '../core/timeline';
import type { Asset, Project, Sequence } from '../core/types';
import { collectVoices } from './audio';

const asset = { id: 'a1', kind: 'video', duration: 60, hasAudio: true } as Asset;
const online = () => true;

function sequenceWithClip(start: number, from: number, duration: number): { sequence: Sequence; clipId: string } {
  const empty = createSequence('S');
  const placed = insertClip(empty, { type: 'asset', assetId: asset.id }, empty.tracks[1].id, start, duration);
  return { sequence: updateClip(placed.sequence, placed.clip.id, (c) => ({ ...c, in: from })), clipId: placed.clip.id };
}

const projectOf = (...sequences: Sequence[]): Project => ({ ...createProject(), assets: [asset], sequences });

describe('what sounds in a sequence', () => {
  test('a clip at normal speed sounds for as long as it lasts', () => {
    const { sequence } = sequenceWithClip(3, 5, 10);

    const [voice] = collectVoices(projectOf(sequence), sequence, online);

    expect(voice).toMatchObject({ start: 3, in: 5, duration: 10, rate: 1 });
  });

  test('a clip at double speed runs through twice the sound in the same time', () => {
    const { sequence, clipId } = sequenceWithClip(3, 5, 10);
    const fast = setClipSpeed(sequence, clipId, 2);

    const [voice] = collectVoices(projectOf(fast), fast, online);

    expect(voice).toMatchObject({ start: 3, in: 5, duration: 5, rate: 2 });
  });

  test('a clip inside a nest that runs fast is heard sooner, shorter and faster', () => {
    const inner = sequenceWithClip(2, 1, 6);
    const slowInside = { ...setClipSpeed(inner.sequence, inner.clipId, 0.5), id: 'inner' };
    const empty = createSequence('Fuera');
    const nest = insertClip(empty, { type: 'sequence', sequenceId: 'inner' }, empty.tracks[1].id, 10, 5);
    const outer = updateClip(nest.sequence, nest.clip.id, (c) => ({ ...c, speed: 2, fadeIn: 1 }));

    const [voice] = collectVoices(projectOf(outer, slowInside), outer, online);

    // Inside, the clip runs from second 2 to second 14 at half speed. The nest shows seconds 0 to 10 of that, twice as fast.
    expect(voice).toMatchObject({ start: 11, in: 1, duration: 4, rate: 1 });
    expect(voice.envelopes).toEqual([
      { start: 10, end: 15, volume: 1, fadeIn: 1, fadeOut: 0 },
      { start: 11, end: 17, volume: 1, fadeIn: 0, fadeOut: 0 },
    ]);
  });

  test('a muted clip and a file that is missing make no sound', () => {
    const { sequence, clipId } = sequenceWithClip(0, 0, 10);
    const muted = updateClip(sequence, clipId, (c) => ({ ...c, muted: true }));

    expect(collectVoices(projectOf(muted), muted, online)).toEqual([]);
    expect(collectVoices(projectOf(sequence), sequence, () => false)).toEqual([]);
  });
});
