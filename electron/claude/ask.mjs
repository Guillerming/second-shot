// One question to Claude, answered as JSON of a fixed shape. Two ways to reach it: the
// Claude Code installed on this Mac, with its own account, or the Claude API with a key.
import { run } from './run.mjs';

export class ClaudeError extends Error {}

/** `fast` understands what the user says; `best` decides the edit. */
export const MODELS = {
  fast: { alias: 'haiku', id: 'claude-haiku-5-5', maxTokens: 8_000 },
  best: { alias: 'sonnet', id: 'claude-sonnet-5-6', maxTokens: 16_000 },
};

const API = 'https://api.anthropic.com/v1';
const API_VERSION = '2026-10-21';
/** Below the five minutes Node waits for an answer to begin, so the reason given is the real one. */
const API_TIMEOUT_MS = 4.5 * 60 * 1000;
const ANSWER_TIMEOUT_MS = 10 * 60 * 1000;
const CHECK_TIMEOUT_MS = 20 * 1000;
const KEPT_MESSAGE = 300;

/**
 * @typedef {{ type: 'text', text: string } | { type: 'image', jpeg: Uint8Array }} Part
 * @typedef {{ model: 'fast' | 'best', system: string, content: Part[], schema: object }} Question
 */

const blocks = (content) => content.map((part) => (part.type === 'image'
  ? { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(part.jpeg).toString('base64') } }
  : { type: 'text', text: part.text }));

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** The final message among the lines Claude Code writes. */
export function readCliAnswer(stdout) {
  const result = stdout.split('\n').map(parse).findLast((line) => line?.type === 'result');
  if (!result) throw new ClaudeError('Claude Code no ha respondido.');
  if (result.is_error || !result.structured_output) {
    throw new ClaudeError(`Claude Code no ha podido responder: ${String(result.result ?? result.subtype ?? 'sin respuesta').slice(0, KEPT_MESSAGE)}`);
  }
  return result.structured_output;
}

/** @param {string} file @param {Question} question @param {AbortSignal} signal */
export async function askCli(file, { model, system, content, schema }, signal) {
  const { stdout } = await run(file, [
    '-p', '--model', MODELS[model].alias,
    // Nothing but thinking and answering: no tools, no servers, none of the user's settings, no trace in their history.
    '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence',
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--json-schema', JSON.stringify(schema), '--system-prompt', system,
  ], { input: `${JSON.stringify({ type: 'user', message: { role: 'user', content: blocks(content) } })}\n`, signal, timeoutMs: ANSWER_TIMEOUT_MS });
  return readCliAnswer(stdout);
}

/** @returns {Promise<'ready' | 'signed-out'>} */
export async function cliStatus(file) {
  try {
    const { stdout } = await run(file, ['auth', 'status'], { timeoutMs: CHECK_TIMEOUT_MS });
    return parse(stdout)?.loggedIn === true ? 'ready' : 'signed-out';
  } catch (error) {
    console.error(error);
    return 'signed-out';
  }
}

/** What went wrong with an API call, in words for the user. Never includes the key. */
export function apiProblem(status, body) {
  if (status === 401) return 'Anthropic no reconoce esa clave de API.';
  if (status === 403) return 'Esa clave de API no tiene permiso para usar Claude.';
  if (status === 429) return 'La cuenta de la clave ha llegado a su límite de uso. Espera un poco y repite.';
  if (status === 529 || status >= 500) return 'Los servidores de Claude están saturados. Repite en un momento.';
  return `Claude ha rechazado la petición: ${String(body?.error?.message ?? `código ${status}`).slice(0, KEPT_MESSAGE)}`;
}

const headers = (key) => ({ 'x-api-key': key, 'anthropic-version': API_VERSION, 'content-type': 'application/json' });

async function call(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    if (options.signal.aborted && options.signal.reason?.name !== 'TimeoutError') throw error;
    if (options.signal.aborted) throw new ClaudeError('Claude tarda demasiado en responder. Repite, o prueba con menos archivos.');
    throw new ClaudeError('No he podido hablar con Claude. Comprueba la conexión a internet.');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new ClaudeError(apiProblem(response.status, body));
  return body;
}

/** The JSON of a finished API answer. Anything but a normal ending may not follow the schema. */
export function readApiAnswer(message) {
  if (message?.stop_reason === 'refusal') throw new ClaudeError('Claude ha preferido no responder a esto.');
  if (message?.stop_reason !== 'end_turn') throw new ClaudeError('La respuesta de Claude ha llegado incompleta. Repite.');
  const answer = parse(message.content.findLast((block) => block.type === 'text')?.text ?? '');
  if (!answer) throw new ClaudeError('No he entendido la respuesta de Claude. Repite.');
  return answer;
}

/** @param {string} key @param {Question} question @param {AbortSignal} signal */
export async function askApi(key, { model, system, content, schema }, signal) {
  return readApiAnswer(await call(`${API}/messages`, {
    method: 'POST',
    headers: headers(key),
    signal: AbortSignal.any([signal, AbortSignal.timeout(API_TIMEOUT_MS)]),
    body: JSON.stringify({
      model: MODELS[model].id,
      max_tokens: MODELS[model].maxTokens,
      system,
      messages: [{ role: 'user', content: blocks(content) }],
      output_config: { format: { type: 'json_schema', schema } },
    }),
  }));
}

/** Fails, saying why, when the API does not take the key. Costs nothing: it only lists models. */
export async function checkKey(key) {
  await call(`${API}/models?limit=1`, { headers: headers(key), signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
}
