// The slice of JSON Schema the commands describe their arguments with. One description
// serves two ends: it is published to agents as it is, and the same object checks what
// they send, so the two can never disagree.

export interface ObjectSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, Schema>>;
  readonly required?: readonly string[];
  readonly additionalProperties: false;
  readonly description?: string;
}

export type Schema =
  | { readonly type: 'string'; readonly enum?: readonly string[]; readonly pattern?: string; readonly minLength?: number; readonly description?: string }
  | { readonly type: 'number' | 'integer'; readonly minimum?: number; readonly maximum?: number; readonly description?: string }
  | { readonly type: 'boolean'; readonly description?: string }
  | { readonly type: 'null' }
  | { readonly type: 'array'; readonly items: Schema; readonly minItems?: number; readonly description?: string }
  | ObjectSchema
  | { readonly anyOf: readonly Schema[]; readonly description?: string };

interface Range { readonly min?: number; readonly max?: number }

export const str = (description: string, options: { pattern?: string; minLength?: number } = {}): Schema => ({ type: 'string', description, ...options });
export const oneOf = (values: readonly string[], description: string): Schema => ({ type: 'string', enum: values, description });
export const num = (description: string, { min, max }: Range = {}): Schema => ({
  type: 'number', description, ...(min === undefined ? {} : { minimum: min }), ...(max === undefined ? {} : { maximum: max }),
});
export const int = (description: string, range: Range = {}): Schema => ({ ...num(description, range), type: 'integer' } as Schema);
export const bool = (description: string): Schema => ({ type: 'boolean', description });
export const list = (items: Schema, description: string, minItems = 0): Schema => ({ type: 'array', items, description, minItems });
export const obj = (properties: Record<string, Schema>, required: readonly string[] = [], description?: string): ObjectSchema => ({
  type: 'object', properties, required, additionalProperties: false, ...(description ? { description } : {}),
});
export const orNull = (schema: Schema): Schema => ({ anyOf: [schema, { type: 'null' }] });
export const anyOf = (options: readonly Schema[], description?: string): Schema => ({ anyOf: options, ...(description ? { description } : {}) });

/** An absolute path on this machine. */
export const filePath = (description: string): Schema => str(description, { pattern: '^/' });
export const HEX_COLOR = '^#[0-9a-fA-F]{6}$';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether an option of a union is the one the value is trying to be, going by its `type` tag. */
function claims(option: Schema, value: unknown): boolean {
  if (!('type' in option) || option.type !== 'object' || !isRecord(value)) return false;
  const tag = option.properties.type;
  return tag !== undefined && 'enum' in tag && typeof value.type === 'string' && (tag.enum ?? []).includes(value.type);
}

/** Checks a value against a schema. Null when it fits; otherwise what is wrong and where, for whoever sent it. */
export function check(schema: Schema, value: unknown, path = 'arguments'): string | null {
  if ('anyOf' in schema) {
    const errors = schema.anyOf.map((option) => check(option, value, path));
    if (errors.includes(null)) return null;
    const claimed = schema.anyOf.findIndex((option) => claims(option, value));
    if (claimed >= 0) return errors[claimed];
    const real = schema.anyOf.filter((option) => !('type' in option && option.type === 'null'));
    return real.length === 1 ? check(real[0], value, path) : `${path}: does not match any of the accepted shapes`;
  }
  switch (schema.type) {
    case 'null':
      return value === null ? null : `${path}: expected null`;
    case 'boolean':
      return typeof value === 'boolean' ? null : `${path}: expected true or false`;
    case 'string':
      if (typeof value !== 'string') return `${path}: expected text`;
      if (schema.enum && !schema.enum.includes(value)) return `${path}: expected one of ${schema.enum.join(', ')}`;
      if (schema.minLength !== undefined && value.length < schema.minLength) return `${path}: cannot be empty`;
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) return `${path}: "${value}" does not have the expected form (${schema.description ?? schema.pattern})`;
      return null;
    case 'number':
    case 'integer':
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${path}: expected a number`;
      if (schema.type === 'integer' && !Number.isInteger(value)) return `${path}: expected a whole number`;
      if (schema.minimum !== undefined && value < schema.minimum) return `${path}: ${value} is below the minimum, ${schema.minimum}`;
      if (schema.maximum !== undefined && value > schema.maximum) return `${path}: ${value} is above the maximum, ${schema.maximum}`;
      return null;
    case 'array': {
      if (!Array.isArray(value)) return `${path}: expected a list`;
      if (value.length < (schema.minItems ?? 0)) return `${path}: needs at least ${schema.minItems} item(s)`;
      for (const [index, item] of value.entries()) {
        const error = check(schema.items, item, `${path}[${index}]`);
        if (error) return error;
      }
      return null;
    }
    case 'object': {
      if (!isRecord(value)) return `${path}: expected an object`;
      const known = Object.keys(schema.properties);
      const unknown = Object.keys(value).find((key) => !known.includes(key));
      if (unknown) return `${path}: unknown field "${unknown}" (accepted: ${known.join(', ') || 'none'})`;
      const missing = (schema.required ?? []).find((key) => value[key] === undefined);
      if (missing) return `${path}: "${missing}" is required`;
      for (const key of known) {
        if (value[key] === undefined) continue;
        const error = check(schema.properties[key], value[key], `${path}.${key}`);
        if (error) return error;
      }
      return null;
    }
  }
}
