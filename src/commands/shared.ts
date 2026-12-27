import { PROPS } from '../core/props';
import { BLEND_MODES, PROP_NAMES } from '../core/types';
import { bool, HEX_COLOR, int, num, obj, oneOf, str, type Schema } from './schema';

const color = (description: string): Schema => str(`${description} As #rrggbb.`, { pattern: HEX_COLOR });

/** The fields of a text style, all optional: only the ones given change. Sizes are pixels of the sequence. */
export const STYLE_PATCH: Schema = obj({
  font: str('Font family, as installed on this machine.', { minLength: 1 }),
  size: num('Height of the letters in pixels of the sequence.', { min: 4, max: 2000 }),
  weight: int('100 (thin) to 900 (black).', { min: 100, max: 900 }),
  italic: bool('Slanted letters.'),
  color: color('Colour of the letters.'),
  align: oneOf(['left', 'center', 'right'], 'How the lines line up.'),
  lineHeight: num('Line spacing as a multiple of the size.', { min: 0.5, max: 4 }),
  tracking: num('Extra space between letters, in pixels.', { min: -50, max: 200 }),
  wrap: num('Widest a line gets, as a percentage of the frame width. 0 never wraps.', { min: 0, max: 100 }),
  strokeColor: color('Colour of the outline.'),
  strokeWidth: num('Thickness of the outline in pixels. 0 draws none.', { min: 0, max: 100 }),
  shadow: num('Strength of the drop shadow, 0 to 100.', { min: 0, max: 100 }),
  boxColor: color('Colour of the box behind the text.'),
  boxOpacity: num('0 to 100. 0 draws no box.', { min: 0, max: 100 }),
  boxPadding: num('Space between the text and the edge of its box, in pixels.', { min: 0, max: 500 }),
  boxRadius: num('Roundness of the corners of the box, as a percentage.', { min: 0, max: 100 }),
}, [], 'Text style fields to change.');

/** One optional number per clip property, each with its own range. */
export const PROPS_PATCH: Schema = obj(
  Object.fromEntries(PROP_NAMES.map((name) => [name, num(`${PROPS[name].label}${PROPS[name].unit ? ` (${PROPS[name].unit})` : ''}.`, { min: PROPS[name].min, max: PROPS[name].max })])),
  [], 'Property values to set. reference_get explains each one.');

export const PROP_NAME: Schema = oneOf(PROP_NAMES, 'Name of the property. reference_get lists them with their ranges.');
export const BLEND: Schema = oneOf(BLEND_MODES, 'How the clip mixes with what is under it.');
