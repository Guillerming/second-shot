// Finds and runs the Claude Code that is already on this Mac. The app never sees, reads or
// keeps the account behind it: it starts the program the way its owner would in a terminal.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

const KEPT_STDERR = 4000;

/** An app opened from the Finder does not get the PATH of the terminal, so the usual places are looked at one by one. */
const FOLDERS = [
  path.join(homedir(), '.local', 'bin'),
  path.join(homedir(), '.claude', 'local'),
  path.join(homedir(), '.npm-global', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
];

export function findClaude(folders = FOLDERS) {
  return folders.map((folder) => path.join(folder, 'claude')).find((file) => existsSync(file)) ?? null;
}

const environment = () => ({ ...process.env, PATH: [...FOLDERS, process.env.PATH ?? '/usr/bin:/bin'].join(':') });

/**
 * Runs a program without a shell, in an empty folder of its own, so it finds no project to read.
 * @param {string} file
 * @param {string[]} args
 * @param {{ input?: string, signal?: AbortSignal, timeoutMs: number }} options
 * @returns {Promise<{ stdout: string, stderr: string, code: number | null }>}
 */
export async function run(file, args, { input = '', signal, timeoutMs }) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'second-shot-claude-'));
  try {
    return await new Promise((resolve, reject) => {
      const limits = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
      const child = spawn(file, args, { cwd, env: environment(), signal: AbortSignal.any(limits), stdio: ['pipe', 'pipe', 'pipe'] });
      const out = [];
      let stderr = '';
      child.stdout.on('data', (chunk) => out.push(chunk));
      child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr = (stderr + chunk).slice(-KEPT_STDERR); });
      child.on('error', (error) => reject(limits[0].aborted && !signal?.aborted ? new Error('Claude Code tarda demasiado en responder.') : error));
      child.on('close', (code) => resolve({ stdout: Buffer.concat(out).toString('utf8'), stderr, code }));
      // It may close its input before reading all of it.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
