// What is published and whether it is newer than what is running. Each release on GitHub
// carries `latest-mac.yml`, a short list written by the packager: the version, and the
// name, size and fingerprint of every file. That list is all the app reads to decide.

/** The one place that says where releases live. `npm run release` publishes here too. */
export const RELEASES_REPO = 'Guillerming/second-shot';
export const RELEASES_URL = `https://github.com/${RELEASES_REPO}/releases`;
export const FEED_NAME = 'latest-mac.yml';

/** A failure worth showing to the user as it is. */
export class UpdateError extends Error {}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SHA512_BASE64 = /^[A-Za-z0-9+/]{86}==$/;

/** The three numbers of a version such as `1.4.0` or `v1.4.0`, or null when it is not one. */
export function parseVersion(text) {
  const match = VERSION.exec(String(text).trim());
  return match ? match.slice(1).map(Number) : null;
}

/** Whether `candidate` is a later version than `current`. Anything unreadable is never newer. */
export function isNewer(candidate, current) {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

const unquoted = (value) => value.trim().replace(/^(['"])(.*)\1$/, '$2');

/**
 * Reads `latest-mac.yml`. Only the fields the updater needs, and only in the shape the
 * packager writes them: anything else is refused rather than guessed at.
 * @returns {{ version: string, files: { name: string, sha512: string, size: number }[] }}
 */
export function parseFeed(text) {
  let version = null;
  const files = [];
  let inFiles = false;
  for (const line of String(text).split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      inFiles = line.trim() === 'files:';
      const top = /^version:(.*)$/.exec(line);
      if (top) version = unquoted(top[1]);
      continue;
    }
    if (!inFiles) continue;
    const entry = /^\s+(-\s+)?(url|sha512|size):(.*)$/.exec(line);
    if (!entry) continue;
    if (entry[1]) files.push({});
    const file = files.at(-1);
    if (!file) continue;
    if (entry[2] === 'url') file.name = unquoted(entry[3]);
    if (entry[2] === 'sha512') file.sha512 = unquoted(entry[3]);
    if (entry[2] === 'size') file.size = Number(unquoted(entry[3]));
  }
  const valid = (file) => FILE_NAME.test(file.name ?? '') && SHA512_BASE64.test(file.sha512 ?? '') && Number.isSafeInteger(file.size) && file.size > 0;
  if (!version || !parseVersion(version) || files.length === 0 || !files.every(valid)) {
    throw new UpdateError('La lista de versiones publicada no se puede leer.');
  }
  return { version, files };
}

/** The file the app updates itself from: the zipped app for this processor, if the release has one. */
export function archiveOf(feed, arch) {
  return feed.files.find((file) => file.name.endsWith(`-${arch}.zip`)) ?? null;
}
