import {
  DIRECTIONS, DIRECTION_STEP, SHEET_COLUMNS, SHEET_FOV, isSphere, momentsOf, type Footage, type Heard, type Moment,
} from '../core/magic/footage';
import { sentencesFrom } from '../core/magic/sentences';
import { loudnessOf } from '../core/magic/sound';
import { addSequence, createProject, createSequence } from '../core/project';
import { createClip } from '../core/timeline';
import type { Asset, Project, PropValues } from '../core/types';
import { FrameRenderer } from '../render/frameRenderer';
import { mixdown } from './audio';
import type { MediaLibrary } from './library';
import type { LutLibrary } from './luts';
import { SPEECH_RATE, hearSamples } from './speech';

/** Enough of a sound file to tell a song from somebody talking. */
const SONG_PROBE_SECONDS = 40;

const PICTURE_SIDE = 512;
const TILE_SIDE = 256;
const JPEG_QUALITY = 0.72;

/** Pictures compared to look for changes of shot. */
const MAX_SAMPLES = 240;
const MIN_SAMPLE_GAP = 1;
const SAMPLE_HEIGHT = 18;
/** Average difference between two pictures, of 255, from which they are different shots. */
const CUT_DIFFERENCE = 28;
const MAX_CUTS = 40;

export interface ListenOptions {
  /** Null: only measures how loud it is. */
  readonly modelId: string | null;
  readonly signal: AbortSignal;
}

/** A project with a single file laid out from its start, to run the app's own tools on it before it is part of anything. */
function alone(asset: Asset, width: number, height: number, props: Partial<PropValues> = {}, clipId?: string): { project: Project; sequenceId: string; clipId: string } {
  const empty = createSequence('', { width, height, fps: 30 });
  const track = empty.tracks.find((t) => t.kind === (asset.kind === 'audio' ? 'audio' : 'video'))!;
  const made = createClip({ type: 'asset', assetId: asset.id }, track.id, 0, asset.duration || 1);
  const clip = { ...made, id: clipId ?? made.id, props: { ...made.props, ...props } };
  const project = addSequence({ ...createProject(), assets: [asset] }, { ...empty, clips: [clip] });
  return { project, sequenceId: empty.id, clipId: clip.id };
}

/** What is said in a file and how loud it is. */
export async function listenTo(asset: Asset, media: MediaLibrary, { modelId, signal }: ListenOptions): Promise<Heard> {
  if (!asset.hasAudio) return { sentences: [], loudness: null, listened: true };
  const { project, sequenceId } = alone(asset, 16, 16);
  const sequence = project.sequences.find((s) => s.id === sequenceId)!;
  const mixed = await mixdown(project, sequence, media, asset.duration, signal, { channels: 1, sampleRate: SPEECH_RATE });
  signal.throwIfAborted();
  if (!mixed) return { sentences: [], loudness: null, listened: true };
  const samples = mixed.getChannelData(0);
  const loudness = loudnessOf(samples, SPEECH_RATE);
  if (!modelId) return { sentences: [], loudness, listened: false };
  const heard = await hearSamples(asset.kind === 'audio' ? samples.slice(0, SONG_PROBE_SECONDS * SPEECH_RATE) : samples, { modelId, language: null, signal });
  if (!heard.ok) {
    signal.throwIfAborted();
    throw new Error(heard.message ?? 'La transcripción se ha cancelado.');
  }
  return { sentences: sentencesFrom(heard.value.segments), loudness, listened: true };
}

function difference(a: ImageData, b: ImageData): number {
  let sum = 0;
  for (let i = 0; i < a.data.length; i += 4) sum += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
  return sum / ((a.data.length / 4) * 3);
}

/**
 * Times at which a video jumps to another shot. Looks at it from time to time and, where two
 * looks differ, narrows down between them: a real cut is still there between two consecutive
 * frames, while a camera that moves is not.
 */
export async function findCuts(asset: Asset, media: MediaLibrary, signal: AbortSignal): Promise<number[]> {
  if (asset.kind !== 'video' || isSphere(asset)) return [];
  const gap = Math.max(MIN_SAMPLE_GAP, asset.duration / MAX_SAMPLES);
  const times = Array.from({ length: Math.floor(asset.duration / gap) + 1 }, (_, i) => Math.min(i * gap, Math.max(0, asset.duration - 0.05)));
  const looks = await media.framesAt(asset, times, SAMPLE_HEIGHT, signal);
  if (looks.length < times.length) return [];
  const suspects = times.slice(1)
    .map((to, i) => ({ from: times[i], to, first: looks[i], last: looks[i + 1], by: difference(looks[i], looks[i + 1]) }))
    .filter(({ by }) => by > CUT_DIFFERENCE)
    .sort((a, b) => b.by - a.by)
    .slice(0, MAX_CUTS);
  const frame = 1 / (asset.fps || 30);
  const cuts: number[] = [];
  for (const suspect of suspects) {
    let { from, to, first, last } = suspect;
    while (to - from > frame * 1.2) {
      signal.throwIfAborted();
      const middle = (from + to) / 2;
      const [look] = await media.framesAt(asset, [middle], SAMPLE_HEIGHT);
      if (!look) break;
      if (difference(first, look) > difference(look, last)) [to, last] = [middle, look];
      else [from, first] = [middle, look];
    }
    if (to - from <= frame * 1.2 && difference(first, last) > CUT_DIFFERENCE) cuts.push(to);
  }
  return cuts.sort((a, b) => a - b);
}

async function jpegOf(canvas: OffscreenCanvas): Promise<Uint8Array> {
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY })).arrayBuffer());
}

/** Whole even size with the shape of the asset, its longest side `PICTURE_SIDE`. */
function pictureSize(asset: Asset): [number, number] {
  const shrink = PICTURE_SIDE / Math.max(asset.width, asset.height, 1);
  return [asset.width, asset.height].map((side) => Math.max(16, Math.round((side * shrink) / 2) * 2)) as [number, number];
}

/** Writes the letter of a view in its corner. */
function label(ctx: OffscreenCanvasRenderingContext2D, letter: string, x: number, y: number): void {
  ctx.fillStyle = '#000';
  ctx.fillRect(x, y, 34, 34);
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 26px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(letter, x + 17, y + 18);
}

/** Pictures of the middle of each moment, drawn as the app itself draws the file. */
async function picture(asset: Asset, spans: readonly { start: number; end: number }[], media: MediaLibrary, luts: LutLibrary, signal: AbortSignal): Promise<Moment[]> {
  const sphere = isSphere(asset);
  const [width, height] = sphere ? [TILE_SIDE, TILE_SIDE] : pictureSize(asset);
  const stage = new OffscreenCanvas(width, height);
  const renderer = new FrameRenderer(stage, media, luts);
  const rows = Math.ceil(DIRECTIONS.length / SHEET_COLUMNS);
  const sheet = sphere ? new OffscreenCanvas(width * SHEET_COLUMNS, height * rows) : new OffscreenCanvas(width, height);
  const ctx = sheet.getContext('2d')!;
  const first = alone(asset, width, height);
  // The same clip looking elsewhere each time, so its frame is decoded once.
  const views = sphere
    ? DIRECTIONS.map((_, i) => alone(asset, width, height, { yaw: i * DIRECTION_STEP, fov: SHEET_FOV }, first.clipId))
    : [first];
  const moments: Moment[] = [];
  try {
    for (const { start, end } of spans) {
      for (const [index, view] of views.entries()) {
        signal.throwIfAborted();
        await renderer.renderExact(view.project, view.sequenceId, (start + end) / 2, { subtitles: false });
        const x = (index % SHEET_COLUMNS) * width;
        const y = Math.floor(index / SHEET_COLUMNS) * height;
        ctx.drawImage(stage, x, y);
        if (sphere) label(ctx, DIRECTIONS[index], x, y);
      }
      moments.push({ start, end, jpeg: await jpegOf(sheet) });
    }
  } finally {
    renderer.dispose();
  }
  return moments;
}

/** Looks at a file: where its shots change, and up to `pictures` pictures of it. */
export async function lookAt(
  asset: Asset, heard: Heard, pictures: number, { media, luts, signal }: { media: MediaLibrary; luts: LutLibrary; signal: AbortSignal },
): Promise<Footage> {
  if (asset.kind === 'audio') return { ...heard, asset, cuts: [], moments: [] };
  const cuts = await findCuts(asset, media, signal);
  signal.throwIfAborted();
  const spans = pictures > 0 ? momentsOf(asset.duration, cuts, pictures) : [];
  return { ...heard, asset, cuts, moments: spans.length > 0 ? await picture(asset, spans, media, luts, signal) : [] };
}
