// The door agents come in through. A small HTTP server that only this machine can reach,
// and only with the token it writes to a file that only this user can read. It carries
// requests to the window, where the commands live, and brings the answers back. The MCP
// protocol itself is spoken by bin/second-shot-mcp.mjs, which knocks here.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';

const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 8 * 1024 * 1024;

export const doorPath = (userData) => path.join(userData, 'mcp.json');

function sameToken(given, token) {
  const a = Buffer.from(given ?? '');
  const b = Buffer.from(`Bearer ${token}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * @param {{ userData: string, version: string, forward: (request: unknown) => Promise<unknown> }} options
 *   `forward` hands a request to the window and resolves to its answer.
 */
export function createMcpBridge({ userData, version, forward }) {
  /** @type {import('node:http').Server | null} */
  let server = null;

  async function handle(request, response, token, port) {
    const reply = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    // A web page open in a browser could reach this port. It cannot know the token, and it
    // always says where it comes from: both are checked, along with the address it used.
    if (request.headers.origin !== undefined) return reply(403, { error: 'Browsers are not let in.' });
    if (request.headers.host !== `${HOST}:${port}`) return reply(403, { error: 'Wrong address.' });
    if (!sameToken(request.headers.authorization, token)) return reply(401, { error: 'Missing or wrong token.' });
    if (request.method !== 'POST' || request.url !== '/rpc') return reply(404, { error: 'Not found.' });
    const body = await readBody(request);
    if (body === null) return reply(413, { error: 'Too large.' });
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return reply(400, { error: 'Not JSON.' });
    }
    return reply(200, await forward(parsed));
  }

  return {
    get running() {
      return server !== null;
    },

    async start() {
      if (server) return;
      const token = randomBytes(32).toString('hex');
      const created = createServer((request, response) => {
        handle(request, response, token, created.address().port).catch((error) => {
          console.error(error);
          if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: 'Internal error.' }));
        });
      });
      await new Promise((resolve, reject) => {
        created.once('error', reject);
        created.listen(0, HOST, resolve);
      });
      server = created;
      await mkdir(userData, { recursive: true });
      await writeFile(doorPath(userData), JSON.stringify({ port: created.address().port, token, pid: process.pid, version }), { mode: 0o600 });
    },

    async stop() {
      if (!server) return;
      const closing = server;
      server = null;
      // Another copy of the app started later may have put its own file there: that one stays.
      const written = await readFile(doorPath(userData), 'utf8').then(JSON.parse).catch(() => null);
      if (written?.pid === process.pid) await rm(doorPath(userData), { force: true });
      closing.closeAllConnections();
      await new Promise((resolve) => closing.close(resolve));
    },
  };
}
