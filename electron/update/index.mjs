// Updates: the app asks GitHub which version is published, says so, and replaces itself
// when the user agrees. Nothing is downloaded before that, and the only thing sent is the
// request for the list of versions.
import path from 'node:path';
import { FEED_NAME, RELEASES_URL, UpdateError, archiveOf, isNewer, parseFeed } from './feed.mjs';
import { bundleOf, cleanLeftovers, installUpdate, whyNotReplaceable } from './install.mjs';

const PROGRESS_EVERY_MS = 120;
const FEED_TIMEOUT_MS = 15_000;

/**
 * @param {{ app: import('electron').App, ipcMain: import('electron').IpcMain, shell: import('electron').Shell, debug: boolean,
 *   send: (channel: string, payload: unknown) => void, readState: () => { updateChecks?: boolean }, writeState: (patch: object) => void }} deps
 */
export function registerUpdates({ app, ipcMain, shell, debug, send, readState, writeState }) {
  // Tests publish their own versions on a local server; fingerprints are checked all the same.
  const override = debug ? process.env.SECOND_SHOT_UPDATE_FEED : undefined;
  const base = override ? `${override.replace(/\/$/, '')}/` : `${RELEASES_URL}/latest/download/`;
  const bundle = app.isPackaged ? bundleOf(process.execPath) : null;
  // What the last update left next to the app (the previous version, the download) is no longer
  // needed. An install waits for this, so it can never sweep away a folder that is in use.
  const cleaned = bundle ? cleanLeftovers(bundle).catch((error) => console.error(error)) : Promise.resolve();
  /** The last list of versions read, which is what an install acts on. */
  let feed = null;
  let stop = null;
  let lastProgress = 0;

  const progress = (payload, force = false) => {
    const now = Date.now();
    if (!force && now - lastProgress < PROGRESS_EVERY_MS) return;
    lastProgress = now;
    send('updates:progress', payload);
  };
  /** Errors cross to the page as data, so the message arrives as written. */
  const outcome = async (run) => {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') return { ok: false, cancelled: true };
      // The message of an UpdateError is for the user; what caused it, when known, is for the log.
      if (!(error instanceof UpdateError) || error.cause) console.error(error);
      return { ok: false, message: error instanceof UpdateError ? error.message : `Algo falló: ${error?.message ?? error}` };
    }
  };

  async function readFeed() {
    let response;
    let text = '';
    try {
      response = await fetch(`${base}${FEED_NAME}`, { redirect: 'follow', signal: AbortSignal.timeout(FEED_TIMEOUT_MS) });
      if (response.ok) text = await response.text();
    } catch {
      throw new UpdateError('No he podido conectar con GitHub. Comprueba la conexión y vuelve a intentarlo.');
    }
    if (response.status === 404) throw new UpdateError('Todavía no hay ninguna versión publicada.');
    if (!response.ok) throw new UpdateError(`GitHub respondió ${response.status} al pedir la lista de versiones.`);
    return parseFeed(text);
  }

  ipcMain.handle('updates:status', async () => ({
    auto: readState().updateChecks !== false,
    // A development run only looks for updates when a test tells it where.
    unattended: app.isPackaged || Boolean(override),
    blocked: await whyNotReplaceable(bundle),
  }));
  ipcMain.handle('updates:setAuto', (_event, on) => writeState({ updateChecks: Boolean(on) }));

  ipcMain.handle('updates:check', () => outcome(async () => {
    feed = await readFeed();
    return { latest: feed.version, newer: isNewer(feed.version, app.getVersion()), bytes: archiveOf(feed, process.arch)?.size ?? null };
  }));

  ipcMain.handle('updates:install', () => outcome(async () => {
    if (stop) throw new UpdateError('Ya hay una actualización en marcha.');
    const controller = new AbortController();
    stop = () => controller.abort();
    try {
      await cleaned;
      const blocked = await whyNotReplaceable(bundle);
      if (blocked) throw new UpdateError(blocked);
      if (!feed || !isNewer(feed.version, app.getVersion())) throw new UpdateError('No hay ninguna versión más nueva que la instalada.');
      const { version } = feed;
      const file = archiveOf(feed, process.arch);
      if (!file) throw new UpdateError('Esa versión no trae descarga para este Mac.');
      controller.signal.throwIfAborted();
      await installUpdate({
        bundle,
        executable: path.basename(process.execPath),
        // By its own version, not «the latest»: another release published meanwhile must not change what this one downloads.
        url: `${override ? base : `${RELEASES_URL}/download/v${version}/`}${file.name}`,
        file,
        version,
        systemVersion: process.getSystemVersion(),
        signal: controller.signal,
        onProgress: (payload) => progress(payload, payload.kind === 'stage' || payload.done === payload.total),
      });
    } finally {
      stop = null;
    }
    progress({ kind: 'stage', stage: 'restarting' }, true);
    // Closing the window saves the project; the new app opens once this one is gone.
    app.relaunch();
    app.quit();
  }));

  ipcMain.handle('updates:cancel', () => stop?.());
  // The page never chooses the address: it is always the releases page.
  ipcMain.handle('updates:openReleases', () => shell.openExternal(`${RELEASES_URL}/latest`));
}
