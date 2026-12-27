// The Whisper models on disk: which ones the app offers, where they live, and how they
// get there. Every file is checked against the size and fingerprint pinned in models.json
// before it is accepted, so a tampered or truncated download is never installed.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { downloadVerified } from '../download.mjs';

/** A failure worth showing to the user as it is. */
export class WhisperError extends Error {}

const MARKER = 'verified.json';

export async function loadManifest() {
  return JSON.parse(await readFile(new URL('./models.json', import.meta.url), 'utf8'));
}

/** Folder of a model inside the plugin folder, laid out the way the transcription library looks models up. */
export const modelDir = (root, model) => path.join(root, ...model.repo.split('/'));

/** Big files are pinned by SHA-256; small ones by git's fingerprint, a SHA-1 of a short header plus the content. */
function hasher(file) {
  if (file.sha256) return createHash('sha256');
  return createHash('sha1').update(`blob ${file.size}\0`);
}
const pinned = (file) => file.sha256 ?? file.gitSha1;

async function matches(filePath, file) {
  try {
    if ((await stat(filePath)).size !== file.size) return false;
    const hash = hasher(file);
    for await (const chunk of createReadStream(filePath)) hash.update(chunk);
    return hash.digest('hex') === pinned(file);
  } catch {
    return false;
  }
}

/** Whether a model was fully downloaded and verified at the revision the app pins. Cheap: sizes only. */
export async function isInstalled(root, model) {
  const dir = modelDir(root, model);
  try {
    if (JSON.parse(await readFile(path.join(dir, MARKER), 'utf8')).revision !== model.revision) return false;
    for (const file of model.files) {
      if ((await stat(path.join(dir, file.path))).size !== file.size) return false;
    }
    return true;
  } catch {
    return false;
  }
}

const fetchFile = (url, target, file, { signal, onBytes }) => downloadVerified(url, target,
  { label: file.path, size: file.size, hash: hasher(file), digest: pinned(file), encoding: 'hex' },
  { signal, onBytes, Failure: WhisperError });

/**
 * Downloads the files of a model that are not already there and verified. Safe to run
 * again after a cut: what was finished is kept, what was half way starts over.
 */
export async function install(root, model, host, { signal, onProgress }) {
  const dir = modelDir(root, model);
  await rm(path.join(dir, MARKER), { force: true });
  let done = 0;
  const advance = (bytes) => {
    done += bytes;
    onProgress(done, model.bytes);
  };
  for (const file of model.files) {
    const target = path.join(dir, file.path);
    if (await matches(target, file)) {
      advance(file.size);
      continue;
    }
    const before = done;
    try {
      await fetchFile(`${host}/${model.repo}/resolve/${model.revision}/${file.path}`, target, file, { signal, onBytes: advance });
    } catch (error) {
      done = before;
      throw error;
    }
  }
  await writeFile(path.join(dir, MARKER), JSON.stringify({ revision: model.revision, verifiedAt: new Date().toISOString() }));
}

export async function uninstall(root, model) {
  await rm(modelDir(root, model), { recursive: true, force: true });
}
