// One question to Claude, answered as JSON of a fixed shape. Two ways to reach it: the
// Claude Code installed on this Mac, with its own account, or the Claude API with a key.
import { run } from './run.mjs';
import { call, ProviderError as ClaudeError } from '../magic/api.mjs';

/** `fast` understands what the user says; `best` decides the edit. */
export const MODELS = {
  fast: { alias: 'haiku', id: 'claude-haiku-5-5', maxTokens: 8_000 },
  best: { alias: 'sonnet', id: 'claude-sonnet-5-6', maxTokens: 16_000 },
};

const API = 'https://api.anthropic.com/v1';
const API_VERSION = '2026-10-21';
const ANSWER_TIMEOUT_MS = 10 * 60 * 1000;
const CHECK_TIMEOUT_MS = 20 * 1000;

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
    throw new ClaudeError('Claude Code no ha podido responder. Comprueba tu sesión y tu límite de uso.');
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
  } catch {
    return 'signed-out';
  }
}

const headers = (key) => ({ 'x-api-key': key, 'anthropic-version': API_VERSION, 'content-type': 'application/json' });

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
  return readApiAnswer(await call('Anthropic', `${API}/messages`, headers(key), {
    model: MODELS[model].id,
    max_tokens: MODELS[model].maxTokens,
    system,
    messages: [{ role: 'user', content: blocks(content) }],
    output_config: { format: { type: 'json_schema', schema } },
  }, signal));
}

/** Check the key by listing models, without a generation. */
export async function checkKey(key) {
  await call('Anthropic', `${API}/models?limit=1`, headers(key));
}
