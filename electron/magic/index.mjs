import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as claude from '../claude/ask.mjs';
import { findClaude } from '../claude/run.mjs';
import { ProviderError } from './api.mjs';
import * as openai from './openai.mjs';

const apis = { claude, openai };
const isApi = (id) => typeof id === 'string' && Object.hasOwn(apis, id);

async function developmentAdapter(app) {
  if (app.isPackaged || process.env.SECOND_SHOT_CLAUDE) return null;
  const file = path.join(homedir(), '.config', 'second-shot', 'magic.mjs');
  if (!existsSync(file)) return null;
  return import(pathToFileURL(file).href).catch(() => null);
}

/** Keep the old encrypted file and preference readable without moving or copying any keys. */
export function registerMagic({ app, ipcMain, safeStorage, debug, readState, writeState }) {
  const keyFile = (id) => path.join(app.getPath('userData'), `${id}-api-key`);
  const program = () => (debug && process.env.SECOND_SHOT_CLAUDE) || findClaude();
  let adapter;
  const development = () => adapter ??= developmentAdapter(app);
  const running = new Map();

  function selected() {
    const state = readState();
    if (Object.hasOwn(state, 'magicConnection')) return state.magicConnection;
    if (state.claudeWay === 'account') return 'account';
    if (state.claudeWay === 'key' || existsSync(keyFile('claude'))) return 'claude';
    return null;
  }

  function select(id) {
    const patch = { magicConnection: id };
    if (id === 'claude' || id === 'account') patch.claudeWay = id === 'claude' ? 'key' : 'account';
    writeState(patch);
  }

  function keyStatus(id, label) {
    const saved = existsSync(keyFile(id));
    return { id, label, saved, ready: saved && safeStorage.isEncryptionAvailable() };
  }

  async function status() {
    const file = program();
    const extra = await development();
    const [account, personal] = await Promise.all([
      file ? claude.cliStatus(file) : 'missing',
      extra ? extra.ready().catch(() => false) : false,
    ]);
    const connections = [keyStatus('claude', 'Claude · API de Anthropic'), keyStatus('openai', 'ChatGPT · API de OpenAI')];
    const choice = selected();
    if (file || choice === 'account') connections.push({ id: 'account', label: 'Claude Code', ready: account === 'ready' });
    if (extra) connections.push({ id: 'personal', label: extra.label, ready: personal });
    return { selected: connections.some((c) => c.id === choice) ? choice : null, connections };
  }

  const outcome = async (work) => {
    try {
      return { ok: true, value: await work() };
    } catch (error) {
      if (error?.name === 'AbortError') return { ok: false, cancelled: true };
      return { ok: false, message: error instanceof ProviderError ? error.message : 'Ha fallado la conexión de Magic Edit. Revisa los ajustes e inténtalo de nuevo.' };
    }
  };

  ipcMain.handle('magic:status', status);
  ipcMain.handle('magic:use', (_event, id) => outcome(async () => {
    const result = await status();
    if (!result.connections.some((c) => c.id === id && c.ready)) throw new ProviderError('Esa conexión no está disponible.');
    select(id);
    return { ...result, selected: id };
  }));
  ipcMain.handle('magic:setKey', (_event, id, value) => outcome(async () => {
    if (!isApi(id)) throw new ProviderError('Proveedor desconocido.');
    const key = typeof value === 'string' ? value.trim() : '';
    if (!/^[\x21-\x7e]+$/.test(key)) throw new ProviderError('Pega la clave completa, sin espacios.');
    if ((id === 'openai' && key.startsWith('sk-ant-')) || (id === 'claude' && !key.startsWith('sk-ant-'))) {
      throw new ProviderError('Comprueba que la clave corresponde al proveedor elegido.');
    }
    if (!safeStorage.isEncryptionAvailable()) throw new ProviderError('El llavero de este Mac no está disponible. No guardo claves sin cifrar.');
    await apis[id].checkKey(key);
    const file = keyFile(id);
    mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + '.tmp';
    try {
      writeFileSync(temp, safeStorage.encryptString(key), { mode: 0o600, flag: 'wx' });
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
    select(id);
    return status();
  }));
  ipcMain.handle('magic:removeKey', (_event, id) => outcome(async () => {
    if (!isApi(id)) throw new ProviderError('Proveedor desconocido.');
    if (selected() === id) select(null);
    rmSync(keyFile(id), { force: true });
    return status();
  }));

  ipcMain.handle('magic:ask', (_event, request, id, question) => outcome(async () => {
    if (selected() !== id || !id) throw new ProviderError('La conexión ha cambiado. Vuelve a abrir Magic Edit.');
    if (!['fast', 'best'].includes(question.model)) throw new ProviderError('Modelo desconocido.');
    const controller = new AbortController();
    const { signal } = controller;
    running.set(request, controller);
    try {
      if (id === 'account') {
        const file = program();
        if (file) return await claude.askCli(file, question, signal);
      }
      if (id === 'personal') {
        const extra = await development();
        if (extra && await extra.ready() && selected() === id) {
          signal.throwIfAborted();
          return await extra.ask(question, signal);
        }
      }
      if (!isApi(id)) throw new ProviderError('Revisa la sesión en los ajustes de Magic Edit.');
      let key;
      try {
        key = safeStorage.decryptString(readFileSync(keyFile(id)));
      } catch {
        throw new ProviderError('No he podido leer la clave del llavero. Vuelve a guardarla en Magic Edit.');
      }
      return await apis[id].askApi(key, question, signal);
    } finally {
      running.delete(request);
    }
  }));
  ipcMain.handle('magic:cancel', (_event, request) => running.get(request)?.abort());
}
