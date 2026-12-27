// One file from the network to disk, accepted only when its size and fingerprint are the
// published ones. A tampered, truncated or oversized download never reaches its target.
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * @param {string} url
 * @param {string} target Where the file ends up. Bytes go to a `.partial` neighbour until they are verified.
 * @param {{ label: string, size: number, hash: import('node:crypto').Hash, digest: string, encoding: 'hex' | 'base64' }} expected
 *   `hash` is a fresh hasher; `digest` is what it must give, written in `encoding`.
 * @param {{ signal: AbortSignal, onBytes: (bytes: number) => void, Failure: new (message: string) => Error }} options
 *   `Failure` is the error to raise for what the user should read as it is.
 */
export async function downloadVerified(url, target, expected, { signal, onBytes, Failure }) {
  const response = await fetch(url, { signal, redirect: 'follow' });
  if (!response.ok || !response.body) throw new Failure(`El servidor respondió ${response.status} al pedir ${expected.label}.`);
  await mkdir(path.dirname(target), { recursive: true });
  const partial = `${target}.partial`;
  const out = createWriteStream(partial);
  // A full disk or a folder that cannot be written can fail the file at any moment, also
  // while the next piece is still on its way: it is caught here and raised at the next step.
  const broken = new Promise((_resolve, reject) => { out.once('error', reject); });
  broken.catch(() => {});
  let received = 0;
  try {
    for await (const chunk of response.body) {
      if (out.errored) throw out.errored;
      received += chunk.length;
      // Stop as soon as it outgrows what was published instead of filling the disk.
      if (received > expected.size) throw new Failure(`La descarga de ${expected.label} pesa más de lo publicado. No se ha instalado.`);
      expected.hash.update(chunk);
      if (!out.write(chunk)) await Promise.race([once(out, 'drain'), broken]);
      onBytes(chunk.length);
    }
    out.end();
    await Promise.race([once(out, 'finish'), broken]);
    if (received !== expected.size || expected.hash.digest(expected.encoding) !== expected.digest) {
      throw new Failure(`La descarga de ${expected.label} no coincide con la huella publicada. No se ha instalado.`);
    }
    await rename(partial, target);
  } catch (error) {
    out.destroy();
    await rm(partial, { force: true });
    throw error;
  }
}
