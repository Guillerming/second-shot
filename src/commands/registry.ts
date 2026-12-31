import type { MagicSettings } from '../core/magic/connection';
import type { Shape } from '../core/magic/brief';
import type { Cue } from '../core/srt';
import type { Store } from '../core/store';
import type { Asset } from '../core/types';
import type { WhisperModel } from '../platform/native';
import { check, obj, type ObjectSchema, type Schema } from './schema';

/** A failure the caller can act on. Its message goes back to the agent as written. */
export class CommandError extends Error {}

/**
 * What a command does to its entity. Every entity of the project must offer add, edit and
 * delete: that is the development rule, and commands.test.ts enforces it.
 */
export type Verb = 'list' | 'get' | 'add' | 'edit' | 'delete' | 'action';

export interface ExportRequest {
  readonly sequenceId: string;
  readonly path: string;
  /** Megabits per second; null for the one suggested for the frame size. */
  readonly megabits: number | null;
  readonly subtitles: boolean;
}

export interface MagicRequest {
  readonly paths: readonly string[];
  readonly idea: string;
  /** Null lets the idea decide. */
  readonly shapes: readonly Shape[] | null;
  readonly maxSeconds: number | null;
  readonly subtitles: boolean | null;
}

/** Everything a command may touch besides the project itself. The app provides it; tests fake it. */
export interface CommandHost {
  readonly store: Store;
  /** File of the open project, or null while it has none. */
  projectPath(): string | null;
  projectName(): string;
  /** Position of the playhead, seconds. */
  time(): number;
  seek(time: number): void;
  /** Whether the file behind an asset is there to be read. */
  isOnline(assetId: string): boolean;
  /** Size of a file in bytes, or null when there is none at that path. */
  fileSize(path: string): Promise<number | null>;
  readText(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<void>;
  /** Adds files to the project. Resolves to the ones that could be opened. */
  importMedia(paths: readonly string[]): Promise<Asset[]>;
  /** Adds a .cube file to the project. Resolves to its id, or null when it is not a usable table. */
  loadLut(path: string): Promise<string | null>;
  /** Saves the project, to `path` when given. Resolves to whether it ended up on disk. */
  saveProject(path?: string): Promise<boolean>;
  /** Replaces the open project with the one at `path`. Resolves to whether it did. */
  openProject(path: string): Promise<boolean>;
  exportVideo(request: ExportRequest): Promise<{ bytes: number | null; seconds: number }>;
  /** Edits files into new sequences the way the Magic Edit button does. Resolves to their ids and to what was asked for and could not be done. */
  magicEdit(request: MagicRequest): Promise<{ sequenceIds: string[]; missing: string }>;
  magicSettings(): Promise<MagicSettings>;
  selectMagicConnection(id: string): Promise<MagicSettings>;
  openMagicSettings(): void;
  speechModels(): Promise<WhisperModel[]>;
  transcribe(sequenceId: string, modelId: string, language: string | null): Promise<{ cues: Cue[]; language: string | null }>;
}

export interface Command {
  /** The name agents call it by: `<entity>_<verb>`. */
  readonly name: string;
  readonly entity: string;
  readonly verb: Verb;
  readonly description: string;
  readonly input: ObjectSchema;
  run(host: CommandHost, args: unknown): unknown;
}

interface CommandSpec<A> {
  readonly entity: string;
  readonly verb: Verb;
  /** For actions, which have no verb of their own: the full name. */
  readonly name?: string;
  readonly description: string;
  readonly input?: Record<string, Schema>;
  readonly required?: readonly string[];
  /** `args` has already been checked against `input`. */
  run(host: CommandHost, args: A): unknown;
}

export function define<A = Record<string, never>>(spec: CommandSpec<A>): Command {
  return {
    name: spec.name ?? `${spec.entity}_${spec.verb}`,
    entity: spec.entity,
    verb: spec.verb,
    description: spec.description,
    input: obj(spec.input ?? {}, spec.required ?? []),
    run: (host, args) => spec.run(host, args as A),
  };
}

export type CommandOutcome = { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly error: string };

/** Runs a command by name with unchecked arguments. Never throws: what went wrong comes back as data. */
export async function runCommand(commands: readonly Command[], host: CommandHost, name: string, args: unknown): Promise<CommandOutcome> {
  const command = commands.find((c) => c.name === name);
  if (!command) return { ok: false, error: `There is no command called "${name}".` };
  const invalid = check(command.input, args ?? {});
  if (invalid) return { ok: false, error: invalid };
  try {
    return { ok: true, result: (await command.run(host, args ?? {})) ?? null };
  } catch (error) {
    if (!(error instanceof CommandError)) console.error(error);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** The commands as an agent sees them. */
export function describeCommands(commands: readonly Command[]): { name: string; description: string; inputSchema: ObjectSchema; readOnly: boolean }[] {
  return commands.map((c) => ({ name: c.name, description: c.description, inputSchema: c.input, readOnly: c.verb === 'list' || c.verb === 'get' }));
}
