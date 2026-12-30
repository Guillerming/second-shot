// Speech to text as an optional add-on: nothing is downloaded until the user asks for a
// model, and nothing ever leaves the machine. This file wires the page to the model store
// and to the transcription process.
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WhisperError, install, isInstalled, loadManifest, uninstall } from './store.mjs';

const PROGRESS_EVERY_MS = 120;
const CANCELLED = 'cancelled';

/**
 * @param {{ app: import('electron').App, ipcMain: import('electron').IpcMain, utilityProcess: typeof import('electron').utilityProcess,
 *   send: (channel: string, payload: unknown) => void, debug: boolean }} deps
 */
export function registerWhisper({ app, ipcMain, utilityProcess, send, debug }) {
  const root = () => path.join(app.getPath('userData'), 'plugins', 'whisper');
  const manifest = loadManifest();
  // Tests may serve the files from somewhere else; they are checked against the same pinned fingerprints.
  const hostOf = (list) => (debug && process.env.SECOND_SHOT_WHISPER_HOST) || list.host;
  const find = async (id) => {
    const model = (await manifest).models.find((m) => m.id === id);
    if (!model) throw new WhisperError('No conozco ese modelo.');
    return model;
  };

  /**
   * What is running now and how to stop it, one thing at a time per lane: `work` is downloads
   * and footage, `answer` is what the user says to the app, which must not wait for the rest.
   * @type {{ work: (() => void) | null, answer: (() => void) | null }}
   */
  const stops = { work: null, answer: null };
  /** Temporary audio files handed to the page; only these are ever read and deleted. */
  const scratch = new Set();
  let lastProgress = 0;
  const progress = (payload, force = false) => {
    const now = Date.now();
    if (!force && now - lastProgress < PROGRESS_EVERY_MS) return;
    lastProgress = now;
    send('whisper:progress', payload);
  };
  /** Errors cross to the page as data, so the message arrives as written. */
  const outcome = async (run) => {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      if (error?.name === 'AbortError' || error?.message === CANCELLED) return { ok: false, cancelled: true };
      if (!(error instanceof WhisperError)) console.error(error);
      return { ok: false, message: error instanceof WhisperError ? error.message : `Algo falló: ${error?.message ?? error}` };
    }
  };

  ipcMain.handle('whisper:list', async () => {
    const list = await manifest;
    return Promise.all(list.models.map(async (model) => {
      const { id, name, note, bytes, repo, revision } = model;
      return { id, name, note, bytes, repo, revision, installed: await isInstalled(root(), model) };
    }));
  });

  ipcMain.handle('whisper:install', (_event, id) => outcome(async () => {
    if (stops.work) throw new WhisperError('Ya hay una descarga o una transcripción en marcha.');
    const model = await find(id);
    const controller = new AbortController();
    stops.work = () => controller.abort();
    try {
      await install(root(), model, hostOf(await manifest), {
        signal: controller.signal,
        onProgress: (done, total) => progress({ kind: 'download', done, total }, done === total),
      });
    } finally {
      stops.work = null;
    }
  }));

  ipcMain.handle('whisper:uninstall', (_event, id) => outcome(async () => uninstall(root(), await find(id))));

  // Sound that will not be transcribed after all.
  ipcMain.handle('whisper:discard', async (_event, pcmPath) => {
    if (scratch.delete(pcmPath)) await rm(pcmPath, { force: true });
  });
  ipcMain.handle('whisper:scratch', () => {
    const file = path.join(app.getPath('temp'), `second-shot-${randomUUID()}.f32`);
    scratch.add(file);
    return file;
  });

  ipcMain.handle('whisper:transcribe', (_event, { id, pcmPath, language, answer }) => outcome(async () => {
    const lane = answer ? 'answer' : 'work';
    if (!scratch.has(pcmPath)) throw new WhisperError('No reconozco ese audio.');
    try {
      if (stops[lane]) throw new WhisperError('Ya hay una descarga o una transcripción en marcha.');
      const model = await find(id);
      if (!(await isInstalled(root(), model))) throw new WhisperError('Ese modelo no está instalado.');
      return await new Promise((resolve, reject) => {
        const child = utilityProcess.fork(fileURLToPath(new URL('./worker.mjs', import.meta.url)), [], { serviceName: 'Second Shot · transcripción' });
        let settled = false;
        const finish = (settle, value) => {
          if (settled) return;
          settled = true;
          stops[lane] = null;
          child.kill();
          settle(value);
        };
        stops[lane] = () => finish(reject, new Error(CANCELLED));
        child.on('message', (message) => {
          if (lane === 'answer' && (message.type === 'progress' || message.type === 'stage')) return;
          if (message.type === 'progress') progress({ kind: 'transcribe', done: message.done, total: message.total }, message.done === message.total);
          if (message.type === 'stage') progress({ kind: 'stage', stage: message.stage }, true);
          if (message.type === 'done') finish(resolve, { segments: message.segments, language: message.language });
          if (message.type === 'error') finish(reject, new WhisperError(`La transcripción falló: ${message.message}`));
        });
        child.on('exit', (code) => finish(reject, new WhisperError(`El proceso de transcripción se cerró solo (código ${code}).`)));
        child.postMessage({ root: root(), repo: model.repo, pcmPath, language: language || null });
      });
    } finally {
      scratch.delete(pcmPath);
      await rm(pcmPath, { force: true });
    }
  }));

  ipcMain.handle('whisper:cancel', (_event, answer) => stops[answer ? 'answer' : 'work']?.());
}
