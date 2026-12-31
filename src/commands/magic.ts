import { define, type Command } from './registry';
import { str } from './schema';

export const magicCommands: readonly Command[] = [
  define({
    entity: 'magic_settings', verb: 'get',
    description: 'Lists Magic Edit connections, their availability and the selected ID. Never returns credentials.',
    run: (host) => host.magicSettings(),
  }),
  define<{ connection: string }>({
    entity: 'magic_settings', verb: 'edit',
    description: 'Selects one ready connection for future Magic Edit jobs in the app and MCP. Changing the recipient requires confirmation on this Mac.',
    input: { connection: str('A ready connection ID from magic_settings_get. Never send a key.', { minLength: 1 }) },
    required: ['connection'],
    run: (host, { connection }) => host.selectMagicConnection(connection),
  }),
  define({
    entity: 'magic_settings', verb: 'action', name: 'magic_settings_open',
    description: 'Opens Magic Edit settings on this Mac so the user can add or remove a key privately. Never ask for credentials over MCP.',
    run: (host) => host.openMagicSettings(),
  }),
];
