import { KEYFRAME_EPSILON, evaluate, isAnimated, keyframeAt, putKeyframe, toggleAnimation, toggleKeyframe } from '../core/keyframes';
import { addMask, createMask, ellipseShape, imageShape, pathShape, rectShape, removeMask, updateMask } from '../core/masks';
import { findAsset } from '../core/project';
import { clipEnd, sourceTime, timelineTime, updateClip } from '../core/timeline';
import type { Clip, Mask, MaskMode, MaskPoint, MaskShape, Project, PropName } from '../core/types';
import { locateClip, round } from './describe';
import { CommandError, define, type Command, type CommandHost } from './registry';
import { anyOf, bool, list, num, obj, oneOf, str, type Schema } from './schema';
import { changeSequence } from './sequences';
import { PROP_NAME } from './shared';

const EPSILON = 1e-6;
const CLIP_ID = str('Id of the clip.');
const TIME = num('Moment of the timeline, seconds. It must fall inside the clip.', { min: 0 });

/** Changes one clip, wherever it is, as a single undo step. Returns it as it ended up. */
function changeClip(host: CommandHost, clipId: string, change: (clip: Clip, project: Project) => Clip): Clip {
  const { sequence, clip } = locateClip(host.store.project, clipId);
  const next = change(clip, host.store.project);
  changeSequence(host, sequence.id, (s) => updateClip(s, clip.id, () => next));
  return next;
}

/** Source time of a timeline moment of a clip. Keyframes are stored in source time so trimming never shifts them. */
function insideClip(clip: Clip, time: number): number {
  if (time < clip.start - EPSILON || time > clipEnd(clip) + EPSILON) {
    throw new CommandError(`${round(time)} s is outside the clip, which runs from ${round(clip.start)} s to ${round(clipEnd(clip))} s.`);
  }
  return sourceTime(clip, time);
}

const framesOf = (clip: Clip, prop: PropName): { time: number; value: number }[] =>
  (clip.keyframes[prop] ?? []).map((k) => ({ time: round(timelineTime(clip, k.t)), value: k.v }));

/** Times are listed to the millisecond of timeline; on a fast clip that is several of source. */
const LISTED_PRECISION = 0.001;

/** Source time of the keyframe an agent means by a timeline moment: the nearest one within what the listing rounds away. */
function existing(clip: Clip, prop: PropName, time: number): number {
  const at = insideClip(clip, time);
  const reach = Math.max(KEYFRAME_EPSILON, LISTED_PRECISION * clip.speed);
  const nearest = (clip.keyframes[prop] ?? []).reduce<number | null>(
    (best, k) => (Math.abs(k.t - at) <= reach && (best === null || Math.abs(k.t - at) < Math.abs(best - at)) ? k.t : best), null);
  if (nearest === null) throw new CommandError(`"${prop}" has no keyframe at ${round(time)} s. clip_get lists the ones it has.`);
  return nearest;
}

export const keyframeCommands: readonly Command[] = [
  define<{ clipId: string; prop: PropName; time: number; value: number }>({
    entity: 'keyframe',
    verb: 'add',
    description: 'Animates a property of a clip: writes a keyframe with a value at a moment. The first keyframe starts the animation; between keyframes the value eases from one to the next. '
      + 'A reframing move on a 360 clip is two keyframes of yaw, pitch or fov.',
    input: { clipId: CLIP_ID, prop: PROP_NAME, time: TIME, value: num('Value at that moment. It is held within the range of the property.') },
    required: ['clipId', 'prop', 'time', 'value'],
    run: (host, args) => {
      const clip = changeClip(host, args.clipId, (c) => putKeyframe(c, args.prop, insideClip(c, args.time), args.value));
      return { prop: args.prop, keyframes: framesOf(clip, args.prop) };
    },
  }),
  define<{ clipId: string; prop: PropName; time: number; value?: number; newTime?: number }>({
    entity: 'keyframe',
    verb: 'edit',
    description: 'Changes the value of an existing keyframe, moves it to another moment, or both.',
    input: {
      clipId: CLIP_ID,
      prop: PROP_NAME,
      time: num('Moment of the keyframe to change, seconds of the timeline.', { min: 0 }),
      value: num('Its new value.'),
      newTime: num('Its new moment, seconds of the timeline. It must fall inside the clip.', { min: 0 }),
    },
    required: ['clipId', 'prop', 'time'],
    run: (host, args) => {
      const clip = changeClip(host, args.clipId, (c) => {
        const from = existing(c, args.prop, args.time);
        const value = args.value ?? evaluate(c, args.prop, from);
        if (args.newTime === undefined) return putKeyframe(c, args.prop, from, value);
        const to = insideClip(c, args.newTime);
        const frames = (c.keyframes[args.prop] ?? []).filter((k) => k !== keyframeAt(c, args.prop, from));
        return putKeyframe({ ...c, keyframes: { ...c.keyframes, [args.prop]: frames } }, args.prop, to, value);
      });
      return { prop: args.prop, keyframes: framesOf(clip, args.prop) };
    },
  }),
  define<{ clipId: string; prop: PropName; time?: number }>({
    entity: 'keyframe',
    verb: 'delete',
    description: 'Removes one keyframe, or with no time every keyframe of the property, which stops its animation. The property keeps the value it had at that point.',
    input: { clipId: CLIP_ID, prop: PROP_NAME, time: num('Moment of the keyframe to remove. Leave it out to remove them all.', { min: 0 }) },
    required: ['clipId', 'prop'],
    run: (host, args) => {
      const clip = changeClip(host, args.clipId, (c) => {
        if (!isAnimated(c, args.prop)) throw new CommandError(`"${args.prop}" is not animated on this clip.`);
        if (args.time === undefined) return toggleAnimation(c, args.prop, sourceTime(c, Math.min(Math.max(host.time(), c.start), clipEnd(c))));
        return toggleKeyframe(c, args.prop, existing(c, args.prop, args.time));
      });
      return { prop: args.prop, value: clip.props[args.prop], keyframes: framesOf(clip, args.prop) };
    },
  }),
];

const BOX: Record<string, Schema> = {
  x: num('Centre, as a fraction of the frame width: 0 is the left edge, 1 the right.'),
  y: num('Centre, as a fraction of the frame height: 0 is the top, 1 the bottom.'),
  width: num('Width as a fraction of the frame width.', { min: 0.001 }),
  height: num('Height as a fraction of the frame height.', { min: 0.001 }),
  rotation: num('Degrees, clockwise.'),
};
const POINT = obj({
  x: num('Fraction of the frame width.'),
  y: num('Fraction of the frame height.'),
  smooth: bool('The outline curves through the point instead of turning a corner on it. Default false.'),
}, ['x', 'y']);

const SHAPE = anyOf([
  obj({ type: oneOf(['rect'], 'A rectangle.'), ...BOX, radius: num('Roundness of the corners, 0 to 100.', { min: 0, max: 100 }) }, ['type']),
  obj({ type: oneOf(['ellipse'], 'An ellipse.'), ...BOX }, ['type']),
  obj({ type: oneOf(['path'], 'A closed outline drawn point by point.'), points: list(POINT, 'The points, in order. At least three.', 3) }, ['type', 'points']),
  obj({ type: oneOf(['image'], 'A greyscale picture of the library: white shows, black hides.'), assetId: str('Id of an image asset.'), ...BOX }, ['type', 'assetId']),
], 'The shape. Positions and sizes are fractions of the frame (of the clip itself when its masks follow it). Fields left out take their defaults: a centred shape.');

type ShapeArgs = Partial<MaskShape> & { type: MaskShape['type']; points?: Partial<MaskPoint>[]; assetId?: string };

/** A full shape from the fields given, on top of the previous shape when it is of the same type, else of the defaults. */
function toShape(project: Project, given: ShapeArgs, previous?: MaskShape): MaskShape {
  if (given.type === 'path') return pathShape((given.points ?? []).map((p) => ({ x: p.x!, y: p.y!, smooth: p.smooth ?? false })));
  if (given.type === 'image') {
    const asset = findAsset(project, given.assetId ?? '');
    if (!asset || asset.kind !== 'image') throw new CommandError('An image mask needs the id of an image of the library. Add the picture with asset_add first.');
  }
  const base = previous?.type === given.type ? previous
    : given.type === 'rect' ? rectShape() : given.type === 'ellipse' ? ellipseShape() : imageShape(given.assetId!);
  return { ...base, ...given } as MaskShape;
}

const MASK_FIELDS: Record<string, Schema> = {
  name: str('Name shown in the inspector.', { minLength: 1 }),
  mode: oneOf(['add', 'subtract', 'intersect'], 'How it combines with the masks before it: add shows more, subtract hides, intersect keeps what both show.'),
  invert: bool('Shows what is outside the shape instead of what is inside.'),
  feather: num('Softness of the edge, as a percentage of the frame height.', { min: 0, max: 50 }),
  opacity: num('0 to 100.', { min: 0, max: 100 }),
};

interface MaskArgs { clipId: string; maskId: string; shape?: ShapeArgs; name?: string; mode?: MaskMode; invert?: boolean; feather?: number; opacity?: number }

function fieldsOf(args: Partial<MaskArgs>): Partial<Mask> {
  return Object.fromEntries((['name', 'mode', 'invert', 'feather', 'opacity'] as const).filter((key) => args[key] !== undefined).map((key) => [key, args[key]]));
}

function maskOf(clip: Clip, maskId: string): Mask {
  const mask = clip.masks.find((m) => m.id === maskId);
  if (!mask) throw new CommandError(`That clip has no mask with id "${maskId}". clip_get lists its masks.`);
  return mask;
}

export const maskCommands: readonly Command[] = [
  define<Omit<MaskArgs, 'maskId'> & { shape: ShapeArgs }>({
    entity: 'mask',
    verb: 'add',
    description: 'Adds a mask to a clip so only part of it shows: a rectangle, an ellipse, a hand-drawn outline or a greyscale picture. Several masks combine in order.',
    input: { clipId: CLIP_ID, shape: SHAPE, ...MASK_FIELDS },
    required: ['clipId', 'shape'],
    run: (host, args) => {
      const mask: Mask = { ...createMask(toShape(host.store.project, args.shape)), ...fieldsOf(args) };
      changeClip(host, args.clipId, (c) => addMask(c, mask));
      return mask;
    },
  }),
  define<MaskArgs>({
    entity: 'mask',
    verb: 'edit',
    description: 'Changes a mask: its shape (only the fields given, or a whole new shape when the type changes), how it combines, its edge or its opacity.',
    input: { clipId: CLIP_ID, maskId: str('Id of the mask.'), shape: SHAPE, ...MASK_FIELDS },
    required: ['clipId', 'maskId'],
    run: (host, args) => {
      const clip = changeClip(host, args.clipId, (c, project) => {
        const mask = maskOf(c, args.maskId);
        const shape = args.shape ? toShape(project, args.shape, mask.shape) : mask.shape;
        return updateMask(c, mask.id, (m) => ({ ...m, ...fieldsOf(args), shape }));
      });
      return maskOf(clip, args.maskId);
    },
  }),
  define<{ clipId: string; maskId: string }>({
    entity: 'mask',
    verb: 'delete',
    description: 'Removes a mask from a clip.',
    input: { clipId: CLIP_ID, maskId: str('Id of the mask.') },
    required: ['clipId', 'maskId'],
    run: (host, args) => {
      changeClip(host, args.clipId, (c) => removeMask(c, maskOf(c, args.maskId).id));
      return { deleted: args.maskId };
    },
  }),
];
