import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { WhisperError, install, isInstalled, loadManifest, modelDir, uninstall } from './store.mjs';

const big = Buffer.alloc(300_000, 7);
const small = Buffer.from('{"model":"de prueba"}');
/** What the server hands out for each path. Tests swap entries to play a bad server. */
const served = new Map();
const model = {
  id: 'test',
  repo: 'acme/whisper-test',
  revision: 'abc123',
  bytes: big.length + small.length,
  files: [
    { path: 'config.json', size: small.length, gitSha1: createHash('sha1').update(`blob ${small.length}\0`).update(small).digest('hex') },
    { path: 'onnx/encoder_model.onnx', size: big.length, sha256: createHash('sha256').update(big).digest('hex') },
  ],
};
const urlOf = (file) => `/${model.repo}/resolve/${model.revision}/${file}`;

let server;
let host;
let root;
let requests;
const run = (options = {}) => install(root, model, host, { signal: new AbortController().signal, onProgress: () => {}, ...options });

beforeAll(async () => {
  server = createServer((request, response) => {
    requests.push(request.url);
    const body = served.get(request.url);
    if (!body) return response.writeHead(404).end();
    response.writeHead(200).end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  host = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'whisper-store-'));
  requests = [];
  served.clear();
  served.set(urlOf('config.json'), small);
  served.set(urlOf('onnx/encoder_model.onnx'), big);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('whisper model store', () => {
  test('installs a model whose files match their pinned size and fingerprint', async () => {
    const progress = [];
    expect(await isInstalled(root, model)).toBe(false);

    await run({ onProgress: (done, total) => progress.push([done, total]) });

    expect(await isInstalled(root, model)).toBe(true);
    expect(readFileSync(path.join(modelDir(root, model), 'onnx', 'encoder_model.onnx')).equals(big)).toBe(true);
    expect(progress.at(-1)).toEqual([model.bytes, model.bytes]);
  });

  test('refuses a file with the right size and the wrong content, and leaves nothing behind', async () => {
    served.set(urlOf('onnx/encoder_model.onnx'), Buffer.alloc(big.length, 8));

    await expect(run()).rejects.toThrow(/no coincide con la huella/);

    expect(await isInstalled(root, model)).toBe(false);
    expect(readdirSync(path.join(modelDir(root, model), 'onnx'))).toEqual([]);
  });

  test('refuses a file that is longer or shorter than published', async () => {
    served.set(urlOf('config.json'), Buffer.concat([small, small]));
    await expect(run()).rejects.toBeInstanceOf(WhisperError);

    served.set(urlOf('config.json'), small.subarray(0, 5));
    await expect(run()).rejects.toBeInstanceOf(WhisperError);
    expect(existsSync(path.join(modelDir(root, model), 'config.json'))).toBe(false);
  });

  test('a second run keeps what was already verified and only fetches the rest', async () => {
    served.delete(urlOf('onnx/encoder_model.onnx'));
    await expect(run()).rejects.toThrow(/404/);
    served.set(urlOf('onnx/encoder_model.onnx'), big);
    requests = [];

    await run();

    expect(requests).toEqual([urlOf('onnx/encoder_model.onnx')]);
    expect(await isInstalled(root, model)).toBe(true);
  });

  test('a file changed on disk after installing is caught and fetched again on the next install', async () => {
    await run();
    writeFileSync(path.join(modelDir(root, model), 'config.json'), Buffer.alloc(small.length, 1));
    requests = [];

    await run();

    expect(requests).toEqual([urlOf('config.json')]);
  });

  test('a newer pinned revision makes the installed one count as missing', async () => {
    await run();

    expect(await isInstalled(root, { ...model, revision: 'def456' })).toBe(false);
  });

  test('uninstalling removes the folder of the model', async () => {
    await run();

    await uninstall(root, model);

    expect(existsSync(modelDir(root, model))).toBe(false);
  });

  test('the shipped list pins a revision and a fingerprint for every file', async () => {
    const manifest = await loadManifest();

    expect(manifest.host).toBe('https://huggingface.co');
    for (const entry of manifest.models) {
      expect(entry.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(entry.bytes).toBe(entry.files.reduce((sum, file) => sum + file.size, 0));
      for (const file of entry.files) expect(file.sha256 ?? file.gitSha1).toMatch(/^[0-9a-f]{40,64}$/);
    }
  });
});
