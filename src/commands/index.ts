import { magicCommands } from './magic';
import { clipCommands } from './clips';
import { keyframeCommands, maskCommands } from './clipParts';
import { assetCommands, cameraCommands, lutCommands } from './library';
import { projectCommands } from './project';
import type { Command } from './registry';
import { sequenceCommands, trackCommands } from './sequences';
import { subtitleCommands } from './subtitles';

/**
 * What a project is made of. THE RULE: each of these can be added, edited and deleted
 * through a command, and every field the app lets a person change can be changed through
 * one too. A feature that adds an entity or a field is not finished until its commands
 * are here; commands.test.ts fails otherwise.
 */
export const ENTITIES = ['sequence', 'track', 'clip', 'keyframe', 'mask', 'asset', 'camera', 'lut', 'subtitle'] as const;

/** Everything an agent can do to the app, through the MCP server. */
export const COMMANDS: readonly Command[] = [
  ...projectCommands, ...sequenceCommands, ...trackCommands, ...clipCommands, ...keyframeCommands, ...maskCommands,
  ...assetCommands, ...cameraCommands, ...lutCommands, ...subtitleCommands, ...magicCommands,
];
