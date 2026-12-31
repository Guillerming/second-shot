import { fitCues } from '../captions';
import { putKeyframe } from '../keyframes';
import { addSequence, createSequence } from '../project';
import { clampProp } from '../props';
import type { Cue } from '../srt';
import { addCues } from '../subtitles';
import { createClip, sequenceDuration } from '../timeline';
import type { Asset, Clip, Project, PropValues, Sequence } from '../types';
import { SHAPE_FORMATS, SHAPE_NAMES, type Shape } from './brief';
import { DIRECTIONS, DIRECTION_STEP, SHEET_FOV, isSphere, type Direction, type Footage } from './footage';
import type { Framing, Piece, Plan } from './plan';
import { beatsOf, spanOf } from './sound';

const SHORTEST_PIECE = 0.5;
const DEFAULT_SHOT = 3;
/** How far a cut may move to fall on a beat. */
const BEAT_REACH = 0.35;
/** Music under somebody talking. */
const MUSIC_UNDER_VOICE = 0.15;
const MUSIC_FADE = 1.5;
const FRAMING_FOV: Readonly<Record<Framing, number>> = { wide: 110, normal: 85, close: 60 };

/** A stretch of a file that goes in the video. `room`: how far it could go on without showing something else. */
interface Span {
  readonly footage: Footage;
  readonly piece: Piece;
  readonly start: number;
  readonly end: number;
  readonly room: number;
}

const joins = (a: Piece | undefined, b: Piece): boolean => a !== undefined && a.type === 'speech' && b.type === 'speech'
  && a.clip === b.clip && b.from === a.to + 1 && a.look === b.look && a.lookEnd === b.lookEnd && a.framing === b.framing;

/** Consecutive sentences of one file become a single piece: there is no cut between them. */
function joined(pieces: readonly Piece[]): Piece[] {
  return pieces.reduce<Piece[]>((done, piece) => {
    const last = done.at(-1);
    return last && joins(last, piece) ? [...done.slice(0, -1), { ...last, to: piece.to }] : [...done, piece];
  }, []);
}

function spanFor(footage: Footage, piece: Piece): Span {
  const { asset, cuts, sentences, loudness } = footage;
  if (piece.type === 'speech') {
    const { start, end } = spanOf({ sentences, cuts, loudness, duration: asset.duration }, piece.from, piece.to);
    return { footage, piece, start, end, room: end };
  }
  const seconds = Math.max(SHORTEST_PIECE, piece.seconds || DEFAULT_SHOT);
  if (asset.duration === 0) return { footage, piece, start: 0, end: seconds, room: Infinity };
  const moment = footage.moments[piece.from];
  const length = Math.min(seconds, moment.end - moment.start);
  // Around the middle, which is what the provider saw.
  const start = (moment.start + moment.end - length) / 2;
  return { footage, piece, start, end: start + length, room: cuts.find((cut) => cut >= moment.end - 1e-6) ?? asset.duration };
}

/** Moves the cuts of a montage to the beats of its music, when there is one close and enough footage to reach it. */
function onBeat(spans: readonly Span[], beats: readonly number[]): Span[] {
  let at = 0;
  return spans.map((span) => {
    const wanted = at + span.end - span.start;
    const near = beats.filter((beat) => Math.abs(beat - wanted) <= BEAT_REACH && beat - at >= SHORTEST_PIECE && span.start + beat - at <= span.room);
    const cut = near.reduce((best, beat) => (Math.abs(beat - wanted) < Math.abs(best - wanted) ? beat : best), near[0] ?? wanted);
    const end = span.start + cut - at;
    at = cut;
    return { ...span, end };
  });
}

/**
 * How a flat picture fills a frame of another shape, with its subject as close to the centre
 * as the edges allow. An upright picture in a wide frame is shown whole: filling it would
 * leave less than a third of what was shot.
 */
export function cropFor(asset: Asset, frame: { width: number; height: number }, subjectX: number, subjectY: number): Pick<PropValues, 'scale' | 'x' | 'y'> {
  if (asset.width <= 0 || asset.height <= 0 || (asset.height > asset.width && frame.width > frame.height)) return { scale: 100, x: 0, y: 0 };
  const ratios = [frame.width / asset.width, frame.height / asset.height];
  const fit = Math.min(...ratios);
  const cover = Math.max(...ratios);
  const shift = (size: number, room: number, subject: number) => {
    const share = (size * cover) / room;
    const limit = Math.max(0, (share - 1) / 2) * 100;
    // `|| 0` turns -0 into 0.
    return Math.min(limit, Math.max(-limit, (50 - subject) * share)) || 0;
  };
  return {
    scale: clampProp('scale', (100 * cover) / fit),
    x: shift(asset.width, frame.width, subjectX),
    y: shift(asset.height, frame.height, subjectY),
  };
}

const degrees = (radians: number) => (radians * 180) / Math.PI;
/** Angle from the centre of a view of the sheet to a point of it given as a percentage. */
const angleAt = (at: number) => degrees(Math.atan(((at - 50) / 50) * Math.tan((SHEET_FOV * Math.PI) / 360)));
const yawOf = (direction: Direction) => DIRECTIONS.indexOf(direction) * DIRECTION_STEP;
/** The short way round from one direction to another. */
const turn = (from: Direction, to: Direction) => ((yawOf(to) - yawOf(from) + 540) % 360) - 180;

/** Points the virtual camera inside a 360 file, turning slowly when the piece ends looking elsewhere. */
function aim(clip: Clip, { look, lookEnd, framing, subjectX, subjectY }: Piece): Clip {
  if (!look) return clip;
  const yaw = yawOf(look) + angleAt(subjectX);
  const aimed: Clip = { ...clip, props: { ...clip.props, yaw, pitch: clampProp('pitch', -angleAt(subjectY)), fov: FRAMING_FOV[framing] } };
  if (!lookEnd || lookEnd === look) return aimed;
  const end = clip.in + clip.duration * clip.speed;
  return putKeyframe(putKeyframe(aimed, 'yaw', clip.in, yaw), 'yaw', end, yaw + turn(look, lookEnd));
}

/** What is said in a piece, in the time of the sequence. */
function cuesIn(span: Span, clip: Clip): Cue[] {
  if (span.piece.type !== 'speech') return [];
  const shift = clip.start - clip.in;
  const end = clip.start + clip.duration;
  return fitCues(span.footage.sentences.slice(span.piece.from, span.piece.to + 1).map((sentence) => ({
    text: sentence.text,
    start: Math.max(clip.start, sentence.start + shift),
    end: Math.min(end, sentence.end + shift),
  })));
}

function buildSequence(name: string, shape: Shape, spans: readonly Span[], soundtrack: { asset: Asset; role: 'music' | 'voice' } | null, subtitles: boolean): Sequence {
  const format = SHAPE_FORMATS[shape];
  const empty = createSequence(name, format);
  const videoTrack = empty.tracks.findLast((t) => t.kind === 'video')!;
  const audioTrack = empty.tracks.find((t) => t.kind === 'audio')!;
  const frames = (seconds: number) => Math.max(1, Math.round(seconds * format.fps));
  const cues: Cue[] = [];
  let at = 0;
  const clips = spans.map((span) => {
    const { asset } = span.footage;
    const length = frames(span.end - span.start);
    const base = createClip({ type: 'asset', assetId: asset.id }, videoTrack.id, at / format.fps, length / format.fps);
    at += length;
    // Rounding to whole frames must not reach past the end of the file.
    const from = asset.duration > 0 ? Math.max(0, Math.min(span.start, asset.duration - base.duration)) : 0;
    const placed: Clip = { ...base, in: from, muted: soundtrack !== null && span.piece.type === 'shot' };
    cues.push(...cuesIn(span, placed));
    return isSphere(asset) ? aim(placed, span.piece)
      : { ...placed, props: { ...placed.props, ...cropFor(asset, format, span.piece.subjectX, span.piece.subjectY) } };
  });
  const cut: Sequence = { ...empty, clips };
  const scored = soundtrack ? { ...cut, clips: [...clips, scoreClip(soundtrack, audioTrack.id, sequenceDuration(cut), spans)] } : cut;
  return subtitles && cues.length > 0 ? addCues(scored, cues).sequence : scored;
}

function scoreClip({ asset, role }: { asset: Asset; role: 'music' | 'voice' }, trackId: string, length: number, spans: readonly Span[]): Clip {
  const duration = Math.min(length, asset.duration);
  const clip = createClip({ type: 'asset', assetId: asset.id }, trackId, 0, duration);
  if (role === 'voice') return clip;
  return { ...clip, volume: spans.some((s) => s.piece.type === 'speech') ? MUSIC_UNDER_VOICE : 1, fadeOut: Math.min(MUSIC_FADE, duration / 2) };
}

/** Seconds a plan would last. */
export function lengthOf(plan: Plan, footage: readonly Footage[]): number {
  return joined(plan.pieces).map((piece) => spanFor(footage[piece.clip], piece)).reduce((sum, { start, end }) => sum + end - start, 0);
}

/** Turns a plan into sequences, one per shape. The files must already be in the project. */
export function assemble(
  project: Project, footage: readonly Footage[], plan: Plan, shapes: readonly Shape[], options: { subtitles: boolean },
): { project: Project; sequences: Sequence[] } {
  const spans = joined(plan.pieces).map((piece) => spanFor(footage[piece.clip], piece));
  const sound = plan.soundtrack && footage[plan.soundtrack.clip];
  const soundtrack = plan.soundtrack && sound ? { asset: sound.asset, role: plan.soundtrack.role } : null;
  const rhythmic = soundtrack?.role === 'music' && sound?.loudness && spans.every((s) => s.piece.type === 'shot');
  const timed = rhythmic ? onBeat(spans, beatsOf(sound!.loudness!)) : spans;
  const sequences = shapes.map((shape) => buildSequence(
    shapes.length > 1 ? `${plan.name} · ${SHAPE_NAMES[shape]}` : plan.name, shape, timed, soundtrack, options.subtitles));
  return { project: sequences.reduce(addSequence, project), sequences };
}
