// Replacing the running app with a newer one. The new app is downloaded and unpacked next
// to the installed one, checked, and only then swapped in; the old one is kept aside until
// the swap is done, so a failure at any step leaves the app that was there.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdtemp, readFile, readdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { downloadVerified } from '../download.mjs';
import { UpdateError, isNewer } from './feed.mjs';

const run = promisify(execFile);
const WORK_PREFIX = '.second-shot-update-';
const WORK_NAME = /^\.second-shot-update-[A-Za-z0-9]{6}$/;
const OLD_APP = 'old.app';

/**
 * Deletes a folder and what is in it. Done by the system's own command: inside Electron, Node's
 * file functions take an app's `.asar` archive for a folder and fail to delete an app.
 */
const remove = (target) => run('/bin/rm', ['-rf', '--', target]);
const exists = (target) => access(target).then(() => true, () => false);
const aborted = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR';

/** The `.app` folder an executable lives in, or null when it is not inside one (a development run). */
export function bundleOf(execPath) {
  const bundle = path.resolve(execPath, '..', '..', '..');
  return bundle.endsWith('.app') && path.basename(path.dirname(execPath)) === 'MacOS' ? bundle : null;
}

/** Why the app at `bundle` cannot be replaced where it is, in words for the user. Null when it can. */
export async function whyNotReplaceable(bundle) {
  if (!bundle) return 'Las actualizaciones automáticas solo funcionan en la app instalada, no en la versión de desarrollo.';
  // macOS runs an app straight out of its download from a hidden read-only copy.
  if (bundle.includes('/AppTranslocation/')) {
    return 'macOS está ejecutando Second Shot desde una copia temporal. Arrástrala a la carpeta Aplicaciones, ábrela desde allí y vuelve a intentarlo.';
  }
  try {
    await access(bundle, constants.W_OK);
    await access(path.dirname(bundle), constants.W_OK);
    return null;
  } catch {
    return `No se puede escribir en «${path.dirname(bundle)}», donde está Second Shot (pasa, por ejemplo, al abrirla desde la imagen de disco). Arrástrala a la carpeta Aplicaciones y ábrela desde allí.`;
  }
}

/** A value of an unpacked app's Info.plist, or null when it has no such key. */
async function plistValue(bundle, key) {
  const plist = await readFile(path.join(bundle, 'Contents', 'Info.plist'), 'utf8');
  return new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plist)?.[1] ?? null;
}

/** Whether the seal of an app is intact, as the system itself judges it. A broken one would not start on this Mac. */
export const sealIntact = (bundle, signal) => run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { signal }).then(() => true, (error) => {
  if (aborted(error)) throw error;
  return false;
});

/**
 * Puts `fresh` where `bundle` is. The old app waits in `aside` until the new one is in
 * place, and goes back if it does not get there.
 */
export async function swap(bundle, fresh, aside) {
  await rename(bundle, aside);
  try {
    await rename(fresh, bundle);
  } catch (error) {
    await rename(aside, bundle).catch(() => {
      throw new UpdateError(`La actualización falló a medias y la app no ha vuelto a su sitio. Está entera en «${aside}»: muévela a mano a «${bundle}».`);
    });
    throw error;
  }
}

/** The one app inside a folder an archive was unpacked into. */
async function unpackedApp(folder) {
  const apps = (await readdir(folder)).filter((name) => name.endsWith('.app'));
  if (apps.length !== 1) throw new UpdateError('La descarga no contiene la app que esperaba. No se ha instalado.');
  return path.join(folder, apps[0]);
}

/** Refuses an unpacked app that is not the one announced or that would not start here. */
async function inspect(fresh, { executable, version, systemVersion, verify, signal }) {
  if (!(await exists(path.join(fresh, 'Contents', 'MacOS', executable)))) throw new UpdateError('La descarga no contiene la app que esperaba. No se ha instalado.');
  if ((await plistValue(fresh, 'CFBundleShortVersionString')) !== version) throw new UpdateError('La descarga no es la versión anunciada. No se ha instalado.');
  const needs = await plistValue(fresh, 'LSMinimumSystemVersion');
  // Both are numbers separated by dots; a system without a third number counts as .0.
  const padded = (text) => `${text}.0.0`.split('.').slice(0, 3).join('.');
  if (needs && isNewer(padded(needs), padded(systemVersion))) {
    throw new UpdateError(`La versión ${version} necesita macOS ${needs} o posterior y este Mac tiene ${systemVersion}. No se ha instalado.`);
  }
  if (!(await verify(fresh, signal))) throw new UpdateError('La app descargada no pasa la comprobación de integridad de macOS. No se ha instalado.');
}

/**
 * Downloads `file`, checks it and leaves the new app in place of `bundle`.
 * @param {{ bundle: string, executable: string, url: string, file: { name: string, sha512: string, size: number }, version: string,
 *   systemVersion: string, signal: AbortSignal, onProgress: (progress: object) => void, verify?: typeof sealIntact }} options
 *   `executable` is the program's name inside the app; `systemVersion`, the macOS that is running.
 */
export async function installUpdate({ bundle, executable, url, file, version, systemVersion, signal, onProgress, verify = sealIntact }) {
  // Same folder as the app: moving folders within one disk is instant and cannot stop half way.
  const work = await mkdtemp(path.join(path.dirname(bundle), WORK_PREFIX));
  const aside = path.join(work, OLD_APP);
  try {
    const archive = path.join(work, file.name);
    let done = 0;
    await downloadVerified(url, archive, { label: 'la actualización', size: file.size, hash: createHash('sha512'), digest: file.sha512, encoding: 'base64' }, {
      signal,
      Failure: UpdateError,
      onBytes: (bytes) => {
        done += bytes;
        onProgress({ kind: 'download', done, total: file.size });
      },
    }).catch((error) => {
      if (error instanceof UpdateError || aborted(error)) throw error;
      if (error?.code === 'ENOSPC') throw new UpdateError('No queda espacio en el disco para descargar la actualización.');
      throw new UpdateError('La descarga se cortó. Comprueba la conexión y vuelve a intentarlo.', { cause: error });
    });
    onProgress({ kind: 'stage', stage: 'unpacking' });
    const unpacked = path.join(work, 'new');
    // ditto is the system's own tool for app archives: it keeps links and permissions as they were.
    await run('/usr/bin/ditto', ['-x', '-k', archive, unpacked], { signal }).catch((error) => {
      if (aborted(error)) throw error;
      throw new UpdateError('No he podido descomprimir la actualización. Puede que falte espacio en el disco.', { cause: error });
    });
    const fresh = await unpackedApp(unpacked);
    await inspect(fresh, { executable, version, systemVersion, verify, signal });
    signal.throwIfAborted();
    await swap(bundle, fresh, aside).catch((error) => {
      // macOS guards installed apps against being changed by other programs, and may count this as one.
      if (error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error;
      throw new UpdateError('macOS no ha dejado sustituir la app. Dale permiso a Second Shot en Ajustes del Sistema, «Privacidad y seguridad», «Gestión de apps», y vuelve a intentarlo; o instala la versión nueva a mano desde «Ver novedades».');
    });
  } catch (error) {
    // Never while it holds the only copy of the app. If deleting fails too, the reason that
    // matters is the first one; the next start cleans up.
    if (await exists(bundle)) await remove(work).catch(() => {});
    throw error;
  }
}

/** Removes what earlier updates left next to the app: the previous version and the download. */
export async function cleanLeftovers(bundle) {
  const folder = path.dirname(bundle);
  if (!(await exists(bundle))) return;
  const names = await readdir(folder).catch(() => []);
  await Promise.all(names.filter((name) => WORK_NAME.test(name)).map((name) => remove(path.join(folder, name))));
}
