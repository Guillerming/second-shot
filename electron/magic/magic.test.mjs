import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { registerMagic } from './index.mjs';
import { askApi, readAnswer } from './openai.mjs';

const question = {
  model: 'best', system: 'Edit', schema: { type: 'object' },
  content: [{ type: 'text', text: 'M1' }, { type: 'image', jpeg: new Uint8Array([1, 2, 3]) }],
};
const answer = { status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: '{"pieces":[]}' }] }] };
const models = { data: [{ id: 'gpt-6-luna' }, { id: 'gpt-6.2-sol' }] };
let folder, state, safeStorage, fetchMock, invoke;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'magic-test-'));
  state = {};
  const handlers = new Map();
  safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (key) => Buffer.from(key.split('').reverse().join('')),
    decryptString: (bytes) => bytes.toString().split('').reverse().join(''),
  };
  vi.stubEnv('SECOND_SHOT_CLAUDE', '/missing/claude');
  registerMagic({
    app: { getPath: () => folder, isPackaged: true }, debug: true, safeStorage,
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    readState: () => state, writeState: (patch) => Object.assign(state, patch),
  });
  invoke = (name, ...args) => handlers.get('magic:' + name)(null, ...args);
  fetchMock = vi.fn(async () => Response.json(models));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test('Responses gets ordered text and JPEGs, a strict schema and no key in its payload', async () => {
  fetchMock.mockImplementation(async () => Response.json(answer));
  expect(await askApi('secret', question, new AbortController().signal)).toEqual({ pieces: [] });
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toBe('https://api.openai.com/v1/responses');
  expect(options.headers.Authorization).toBe('Bearer secret');
  expect(options.body).not.toContain('secret');
  expect(JSON.parse(options.body)).toMatchObject({
    model: 'gpt-6.2-sol', store: false, instructions: 'Edit',
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'M1' }, { type: 'input_image', image_url: 'data:image/jpeg;base64,AQID' }] }],
    text: { format: { strict: true, type: 'json_schema', schema: question.schema } },
  });
});

test('rejects refusals, malformed JSON and partial output', () => {
  expect(() => readAnswer({ ...answer, status: 'incomplete' })).toThrow(/incompleta/);
  for (const part of [{ type: 'refusal' }, { type: 'output_text', text: '{' }]) {
    expect(() => readAnswer({ ...answer, output: [{ type: 'message', content: [part] }] })).toThrow();
  }
});

test('legacy preference and key survive switching and removing another key without fallback', async () => {
  state.claudeWay = 'key';
  const file = path.join(folder, 'claude-api-key');
  writeFileSync(file, safeStorage.encryptString('legacy'));
  expect((await invoke('status')).selected).toBe('claude');
  const saved = await invoke('setKey', 'openai', 'sk-secret');
  expect(saved.value.selected).toBe('openai');
  expect(JSON.stringify({ saved, state })).not.toContain('sk-secret');
  const other = path.join(folder, 'openai-api-key');
  expect(statSync(other).mode & 0o777).toBe(0o600);
  expect(readFileSync(other, 'utf8')).not.toContain('sk-secret');
  expect((await invoke('use', 'claude')).value.selected).toBe('claude');
  expect((await invoke('ask', 'stale', 'openai', question)).ok).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fetchMock.mockResolvedValueOnce(Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }] }));
  expect((await invoke('ask', 'active', 'claude', question)).ok).toBe(true);
  expect(fetchMock.mock.lastCall[1].headers['x-api-key']).toBe('legacy');
  expect((await invoke('removeKey', 'claude')).value.selected).toBeNull();
  expect(existsSync(other)).toBe(true);
  expect(existsSync(file)).toBe(false);
  expect((await invoke('use', 'claude')).ok).toBe(false);
  expect((await invoke('status')).selected).toBeNull();
});

test('does not send credentials to the wrong provider or store them without encryption', async () => {
  state.claudeWay = 'account';
  for (const [id, key] of [['openai', 'sk-ant-private'], ['claude', 'sk-proj-secret'], ['../state', 'secret']]) {
    expect((await invoke('setKey', id, key)).ok).toBe(false);
  }
  safeStorage.isEncryptionAvailable = () => false;
  expect((await invoke('setKey', 'openai', 'sk-secret')).ok).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
  safeStorage.isEncryptionAvailable = () => true;
  fetchMock.mockResolvedValueOnce(Response.json({ error: { message: 'sk-secret' } }, { status: 401 }));
  const outcome = await invoke('setKey', 'openai', 'sk-secret');
  expect(outcome.ok).toBe(false);
  expect(outcome.message).not.toContain('sk-secret');
  expect((await invoke('status')).selected).toBe('account');
  expect(existsSync(path.join(folder, 'openai-api-key'))).toBe(false);
});

test('cancels the actual OpenAI request without falling back', async () => {
  await invoke('setKey', 'openai', 'sk-test');
  fetchMock.mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  const work = invoke('ask', 'first', 'openai', question);
  invoke('cancel', 'first');
  expect(await work).toEqual({ ok: false, cancelled: true });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
