import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { apiProblem, askApi, askCli, cliStatus, readApiAnswer, readCliAnswer } from './ask.mjs';
import { findClaude } from './run.mjs';

const QUESTION = { model: 'fast', system: 'Be brief', content: [{ type: 'text', text: 'Hi' }, { type: 'image', jpeg: new Uint8Array([1, 2, 3]) }], schema: { type: 'object' } };
let folder;
/** Writes a stand-in for the claude program and returns its path. */
const program = (body) => {
  const file = path.join(folder, 'claude');
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
  return file;
};

beforeEach(() => { folder = mkdtempSync(path.join(tmpdir(), 'claude-test-')); });
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe('the Claude Code of this Mac', () => {
  test('is found in the folders it installs to', () => {
    const file = program('');

    expect(findClaude(['/nowhere', folder])).toBe(file);
    expect(findClaude(['/nowhere'])).toBeNull();
  });

  test('is ready only when it says it is signed in', async () => {
    expect(await cliStatus(program('console.log(JSON.stringify({ loggedIn: true }))'))).toBe('ready');
    expect(await cliStatus(program('console.log(JSON.stringify({ loggedIn: false })); process.exit(1)'))).toBe('signed-out');
    expect(await cliStatus(program('console.log("what?")'))).toBe('signed-out');
  });

  test('gets text and pictures, and runs with every tool switched off', async () => {
    const file = program(`
      let input = '';
      process.stdin.on('data', (d) => { input += d; }).on('end', () => {
        console.log(JSON.stringify({ type: 'system' }));
        console.log(JSON.stringify({ type: 'result', structured_output: { args: process.argv.slice(2), message: JSON.parse(input).message } }));
      });`);

    const { args, message } = await askCli(file, QUESTION, new AbortController().signal);

    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
    expect(args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--no-session-persistence', 'haiku']));
    expect(message.content[1].source).toEqual({ type: 'base64', media_type: 'image/jpeg', data: 'AQID' });
  });

  test('stops when it is cancelled', async () => {
    const controller = new AbortController();
    const asked = askCli(program('setTimeout(() => {}, 60000)'), QUESTION, controller.signal);
    controller.abort();

    await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('its failures are told apart from its answers', () => {
    expect(() => readCliAnswer('')).toThrow(/no ha respondido/);
    expect(() => readCliAnswer(JSON.stringify({ type: 'result', is_error: true, result: 'limit reached' }))).toThrow(/limit reached/);
  });
});

describe('the Claude API', () => {
  test('is asked for JSON of the given shape, with the key in a header only', async () => {
    const fetched = vi.fn(async () => new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'thinking' }, { type: 'text', text: '{"a":1}' }] })));
    vi.stubGlobal('fetch', fetched);

    expect(await askApi('sk-secret', QUESTION, new AbortController().signal)).toEqual({ a: 1 });

    const [url, options] = fetched.mock.calls[0];
    expect(url + options.body).not.toContain('sk-secret');
    expect(options.headers).toMatchObject({ 'x-api-key': 'sk-secret', 'anthropic-version': '2026-10-21' });
    expect(JSON.parse(options.body)).toMatchObject({ model: 'claude-haiku-5-5', output_config: { format: { type: 'json_schema', schema: QUESTION.schema } } });
  });

  test('an answer that did not end normally is never read', () => {
    const content = [{ type: 'text', text: '{"a":1}' }];

    for (const stop_reason of ['max_tokens', 'refusal', 'schema_enforcement_failed']) expect(() => readApiAnswer({ stop_reason, content })).toThrow();
  });

  test('says what is wrong in words', () => {
    expect(apiProblem(401, null)).toMatch(/clave/);
    expect(apiProblem(429, null)).toMatch(/límite/);
    expect(apiProblem(400, { error: { message: 'bad image' } })).toMatch(/bad image/);
  });
});
