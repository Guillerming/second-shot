// One command for the whole local environment: stops the previous run if there is one,
// starts the Vite server and opens the desktop app pointing at it.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import electronBinary from 'electron';
import { createServer } from 'vite';

const PID_FILE = 'node_modules/.cache/second-shot-dev.json';
const SHUTDOWN_WAIT_MS = 500;

/** When a process started, as the system reports it. Empty when there is no such process. */
function startedAt(pid) {
  try {
    return execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

/** The processes of the last run: each with its start time, which tells it apart from a stranger that reused the number. */
const recorded = () => {
  try {
    return JSON.parse(readFileSync(PID_FILE, 'utf8'));
  } catch {
    return [];
  }
};

const previous = recorded().filter(({ pid, started }) => started !== '' && startedAt(pid) === started);
for (const { pid } of previous) process.kill(pid);
if (previous.length > 0) await sleep(SHUTDOWN_WAIT_MS);

const server = await createServer();
await server.listen();
const url = server.resolvedUrls.local[0];

const env = { ...process.env, SECOND_SHOT_DEV_URL: url };
// Some terminals (editors built on Electron) set this, and it would start Electron as plain Node.
delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(electronBinary, ['.'], { stdio: 'inherit', env });

mkdirSync(path.dirname(PID_FILE), { recursive: true });
writeFileSync(PID_FILE, JSON.stringify([process.pid, app.pid].map((pid) => ({ pid, started: startedAt(pid) }))));
console.log(`Second Shot abierto (servidor de desarrollo en ${url}). Cierra la ventana o pulsa Ctrl+C para parar.`);

// However this process ends, the app goes with it and the record of this run is cleared.
process.on('exit', () => {
  app.kill();
  if (existsSync(PID_FILE) && recorded().some(({ pid }) => pid === process.pid)) rmSync(PID_FILE, { force: true });
});
app.on('exit', () => process.exit(0));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(0));
