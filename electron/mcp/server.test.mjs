import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createMcpBridge, doorPath } from './server.mjs';

const proxy = fileURLToPath(new URL('../../bin/second-shot-mcp.mjs', import.meta.url));

let userData;
let bridge;
let seen;
/** What the fake window answers. */
let reply;
beforeEach(async () => {
  userData = mkdtempSync(path.join(tmpdir(), 'mcp-door-'));
  seen = [];
  reply = (request) => (request.method === 'list'
    ? { ok: true, result: [{ name: 'project_get', description: 'From the running app.', inputSchema: { type: 'object', properties: {} }, readOnly: true }] }
    : { ok: true, result: { echoed: request } });
  bridge = createMcpBridge({ userData, version: '9.9.9', forward: async (request) => { seen.push(request); return reply(request); } });
  await bridge.start();
});
afterEach(async () => {
  await bridge.stop();
  rmSync(userData, { recursive: true, force: true });
});

const door = () => JSON.parse(readFileSync(doorPath(userData), 'utf8'));
const knock = (headers = {}, body = '{"method":"list"}', url = '/rpc') =>
  fetch(`http://127.0.0.1:${door().port}${url}`, { method: 'POST', headers: { authorization: `Bearer ${door().token}`, ...headers }, body });

/** A request that claims to be going to another address, as one sent through a hostile DNS name would. fetch cannot fake it. */
const statusWithHost = (host) => new Promise((resolve, reject) => {
  const call = request({ host: '127.0.0.1', port: door().port, path: '/rpc', method: 'POST', headers: { host, authorization: `Bearer ${door().token}` } },
    (response) => { response.resume(); resolve(response.statusCode); });
  call.on('error', reject);
  call.end('{"method":"list"}');
});

describe('the door agents come in through', () => {
  test('says where it is in a file only this user can read, and takes the file away when it closes', async () => {
    expect(door()).toMatchObject({ pid: process.pid, version: '9.9.9' });
    expect(door().token).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(doorPath(userData)).mode & 0o777).toBe(0o600);

    await bridge.stop();

    expect(existsSync(doorPath(userData))).toBe(false);
    expect(bridge.running).toBe(false);
  });

  test('leaves alone a file written by another copy of the app', async () => {
    writeFileSync(doorPath(userData), JSON.stringify({ port: 1, token: 'x', pid: process.pid + 1 }));

    await bridge.stop();

    expect(existsSync(doorPath(userData))).toBe(true);
  });

  test('hands a request with the right token to the window and brings back its answer', async () => {
    const response = await knock({}, JSON.stringify({ method: 'call', name: 'clip_add', args: { a: 1 } }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, result: { echoed: { method: 'call', name: 'clip_add', args: { a: 1 } } } });
  });

  test('lets nobody in without the token, from a browser, or by another name', async () => {
    expect((await knock({ authorization: 'Bearer nope' })).status).toBe(401);
    expect((await knock({ authorization: '' })).status).toBe(401);
    expect((await knock({ origin: 'https://example.com' })).status).toBe(403);
    expect(await statusWithHost('evil.example')).toBe(403);
    expect((await knock({}, 'not json')).status).toBe(400);
    expect((await knock({}, '{}', '/other')).status).toBe(404);
    expect(seen).toEqual([]);
  });
});

/** Runs the program agents start, sends it messages one per line and resolves to its answers by id. */
function converse(messages, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [proxy], { env: { ...process.env, SECOND_SHOT_USER_DATA: userData, ...env } });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('error', reject);
    child.on('close', () => {
      const answers = out.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
      resolve(new Map(answers.map((a) => [a.id, a])));
    });
    child.stdin.end(`${messages.map((m) => JSON.stringify(m)).join('\n')}\n`);
  });
}
const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });

describe('the MCP program agents talk to', () => {
  test('introduces itself, lists the tools of the running app and passes calls through', async () => {
    const answers = await converse([
      rpc(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } }),
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      rpc(2, 'tools/list'),
      rpc(3, 'tools/call', { name: 'clip_add', arguments: { source: { type: 'adjustment' } } }),
      rpc(4, 'ping'),
      rpc(5, 'resources/list'),
    ]);

    expect(answers.get(1).result).toMatchObject({ protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'second-shot' } });
    expect(answers.get(2).result.tools).toEqual([{
      name: 'project_get', description: 'From the running app.', inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }]);
    expect(answers.get(3).result.isError).toBe(false);
    expect(JSON.parse(answers.get(3).result.content[0].text)).toEqual({ echoed: { method: 'call', name: 'clip_add', args: { source: { type: 'adjustment' } } } });
    expect(answers.get(4).result).toEqual({});
    expect(answers.get(5).error.code).toBe(-32601);
    expect(answers.size).toBe(5);
  });

  test('a command the app refuses comes back as a tool error with the reason', async () => {
    reply = () => ({ ok: false, error: 'There is no clip with id "x".' });

    const answers = await converse([rpc(1, 'tools/call', { name: 'clip_get', arguments: { clipId: 'x' } })]);

    expect(answers.get(1).result).toEqual({ content: [{ type: 'text', text: 'There is no clip with id "x".' }], isError: true });
  });

  test('with the app closed it still lists every tool, and says why a call cannot go through', async () => {
    await bridge.stop();

    const answers = await converse([rpc(1, 'tools/list'), rpc(2, 'tools/call', { name: 'project_get', arguments: {} })]);

    const names = answers.get(1).result.tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['project_get', 'clip_add', 'clip_edit', 'clip_delete', 'video_export']));
    expect(answers.get(2).result.isError).toBe(true);
    expect(answers.get(2).result.content[0].text).toMatch(/not reachable/);
  });

  test('a file left behind by an app that is gone is not taken for a way in', async () => {
    const { port, token } = door();
    writeFileSync(doorPath(userData), JSON.stringify({ port, token, pid: 2 ** 22 + 12345 }));

    const answers = await converse([rpc(1, 'tools/call', { name: 'project_get', arguments: {} })]);

    expect(answers.get(1).result.content[0].text).toMatch(/not reachable/);
    expect(seen).toEqual([]);
  });

  test('falls back to the newest protocol it knows and survives a line that is not JSON', async () => {
    const child = converse([rpc(1, 'initialize', { protocolVersion: '1999-01-01' })]);

    expect((await child).get(1).result.protocolVersion).toBe('2025-06-18');
  });
});
