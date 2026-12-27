#!/usr/bin/env node
// MCP server for Second Shot. An agent (Claude Code, Claude Desktop, Codex…) starts this
// program and talks to it over standard input and output; it passes each request on to
// the Second Shot app running on this machine. No dependencies: Node is all it needs.
//
//   claude mcp add second-shot -- node /path/to/bin/second-shot-mcp.mjs
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const here = path.dirname(fileURLToPath(import.meta.url));
const NOT_RUNNING = 'Second Shot is not reachable: the app is closed, or agent control is turned off in its Archivo menu. Ask the user to open it, then try again.';
const INSTRUCTIONS = 'Controls the Second Shot video editor open on this machine. Start with project_get and reference_get. '
  + 'Every change shows in the app at once and is one step of its undo history (project_undo takes it back). Times are seconds.';

/** Folder where the app keeps its settings, and the file that says how to reach it. */
function userData() {
  if (process.env.SECOND_SHOT_USER_DATA) return process.env.SECOND_SHOT_USER_DATA;
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Second Shot');
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Second Shot');
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'Second Shot');
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Whether the app that wrote the file is still there. One that crashed leaves the file behind, and its port may be someone else's by now. */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Sends a request to the app. Null when the app cannot be reached. No time limit: an export takes as long as it takes. */
async function askApp(payload) {
  const door = await readJson(path.join(userData(), 'mcp.json'));
  if (!door || !isRunning(door.pid)) return null;
  return new Promise((resolve) => {
    const body = JSON.stringify(payload);
    const call = httpRequest({
      host: '127.0.0.1',
      port: door.port,
      path: '/rpc',
      method: 'POST',
      headers: { authorization: `Bearer ${door.token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        try {
          resolve(response.statusCode === 200 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null);
        } catch {
          resolve(null);
        }
      });
      response.on('error', () => resolve(null));
    });
    call.on('error', () => resolve(null));
    call.end(body);
  });
}

/** The tools as the running app describes them, or as they were when this program was built if the app is closed. */
async function listTools() {
  const live = await askApp({ method: 'list' });
  const tools = live?.ok ? live.result
    : (await readJson(path.join(here, 'tools.json'))) ?? (await readJson(path.join(here, '..', 'electron', 'mcp', 'tools.json'))) ?? [];
  return tools.map(({ name, description, inputSchema, readOnly }) => ({
    name, description, inputSchema, annotations: { readOnlyHint: readOnly, openWorldHint: false },
  }));
}

async function callTool(params) {
  const answer = await askApp({ method: 'call', name: params?.name, args: params?.arguments ?? {} });
  if (!answer) return { content: [{ type: 'text', text: NOT_RUNNING }], isError: true };
  if (!answer.ok) return { content: [{ type: 'text', text: answer.error }], isError: true };
  return { content: [{ type: 'text', text: JSON.stringify(answer.result, null, 1) }], isError: false };
}

async function version() {
  return (await readJson(path.join(here, '..', 'package.json')))?.version ?? (await readJson(path.join(userData(), 'mcp.json')))?.version ?? '0.0.0';
}

const methods = {
  initialize: async (params) => ({
    protocolVersion: PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: 'second-shot', title: 'Second Shot', version: await version() },
    instructions: INSTRUCTIONS,
  }),
  ping: async () => ({}),
  'tools/list': async () => ({ tools: await listTools() }),
  'tools/call': callTool,
};

/** Answers one JSON-RPC message. Null for notifications, which expect no answer. */
async function answer(message) {
  if (message === null || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32600, message: 'Invalid request' } };
  }
  if (message.id === undefined) return null;
  const method = methods[message.method];
  if (!method) return { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } };
  try {
    return { jsonrpc: '2.0', id: message.id, result: await method(message.params) };
  } catch (error) {
    return { jsonrpc: '2.0', id: message.id, error: { code: -32603, message: String(error?.message ?? error) } };
  }
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

/** Requests still being answered, so the program does not leave with one half way when its input closes. */
const pending = new Set();
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  if (line.trim() === '') return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const work = (async () => {
    if (!Array.isArray(message)) {
      const reply = await answer(message);
      if (reply) send(reply);
      return;
    }
    const replies = (await Promise.all(message.map(answer))).filter(Boolean);
    if (replies.length > 0) send(replies);
  })();
  pending.add(work);
  void work.finally(() => pending.delete(work));
});
lines.on('close', async () => {
  await Promise.allSettled([...pending]);
  process.exit(0);
});
