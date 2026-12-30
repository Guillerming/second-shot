// Lets the page ask Claude. The key of the API, when there is one, is encrypted with the
// keychain of the Mac and stays on this side: the page can set it or remove it, never read it.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ClaudeError, MODELS, askApi, askCli, checkKey, cliStatus } from './ask.mjs';
import { findClaude } from './run.mjs';

const WAYS = ['account', 'key'];

/**
 * @param {{ app: import('electron').App, ipcMain: import('electron').IpcMain, safeStorage: import('electron').SafeStorage, debug: boolean,
 *   readState: () => Record<string, unknown>, writeState: (patch: Record<string, unknown>) => void }} deps
 */
export function registerClaude({ app, ipcMain, safeStorage, debug, readState, writeState }) {
  const keyFile = () => path.join(app.getPath('userData'), 'claude-api-key');
  // Tests put a stand-in here: no real account is ever used by them.
  const program = () => (debug && process.env.SECOND_SHOT_CLAUDE) || findClaude();

  const readKey = () => {
    if (!existsSync(keyFile())) return null;
    try {
      return safeStorage.decryptString(readFileSync(keyFile()));
    } catch (error) {
      console.error('The stored API key cannot be read any more', error);
      return null;
    }
  };

  /** Requests under way by the id the page gave them. @type {Map<string, AbortController>} */
  const running = new Map();

  /** Errors cross to the page as data, so the message arrives as written. */
  const outcome = async (work) => {
    try {
      return { ok: true, value: await work() };
    } catch (error) {
      if (error?.name === 'AbortError') return { ok: false, cancelled: true };
      if (!(error instanceof ClaudeError)) console.error(error);
      return { ok: false, message: error instanceof ClaudeError ? error.message : `Algo falló al hablar con Claude: ${error?.message ?? error}` };
    }
  };

  /** The way that answered last time it was looked at, so that asking does not check the account again. */
  let known = null;

  async function status() {
    const file = program();
    const account = file ? await cliStatus(file) : 'missing';
    const key = existsSync(keyFile());
    const ready = { account: account === 'ready', key };
    const preferred = WAYS.includes(readState().claudeWay) ? readState().claudeWay : 'account';
    known = ready[preferred] ? preferred : (WAYS.find((way) => ready[way]) ?? null);
    return { account, key, using: known };
  }

  ipcMain.handle('claude:status', () => status());
  ipcMain.handle('claude:use', (_event, way) => {
    if (WAYS.includes(way)) writeState({ claudeWay: way });
    return status();
  });
  ipcMain.handle('claude:setKey', (_event, value) => outcome(async () => {
    const key = String(value ?? '').trim();
    if (!/^[\x21-\x7e]+$/.test(key)) throw new ClaudeError('Pega la clave tal como la da Anthropic, sin espacios.');
    if (!safeStorage.isEncryptionAvailable()) throw new ClaudeError('El llavero de este Mac no está disponible, y no guardo la clave sin cifrar.');
    await checkKey(key);
    mkdirSync(path.dirname(keyFile()), { recursive: true });
    writeFileSync(keyFile(), safeStorage.encryptString(key), { mode: 0o600 });
    writeState({ claudeWay: 'key' });
    return status();
  }));
  ipcMain.handle('claude:removeKey', () => {
    rmSync(keyFile(), { force: true });
    return status();
  });

  ipcMain.handle('claude:ask', (_event, id, question) => outcome(async () => {
    if (!Object.hasOwn(MODELS, question.model)) throw new ClaudeError('No conozco ese modelo.');
    const controller = new AbortController();
    running.set(id, controller);
    try {
      const using = known ?? (await status()).using;
      controller.signal.throwIfAborted();
      if (using === 'account') return await askCli(program(), question, controller.signal);
      const key = using === 'key' ? readKey() : null;
      if (!key) throw new ClaudeError('Claude no está conectado: inicia sesión en Claude Code o añade una clave de API.');
      return await askApi(key, question, controller.signal);
    } finally {
      running.delete(id);
    }
  }));
  ipcMain.handle('claude:cancel', (_event, id) => running.get(id)?.abort());
}
