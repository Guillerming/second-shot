// Publishes the version written in package.json as a release on GitHub. A release carries
// the installer (.dmg), the zipped app that installed copies update themselves from, and
// latest-mac.yml, the list that tells them what is published. Needs the `gh` command, signed in.
//
//   npm version minor        (or patch, or major: raises the version)
//   npm run release -- "Qué cambia en esta versión"
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { FEED_NAME, RELEASES_REPO, archiveOf, parseFeed } from '../electron/update/feed.mjs';

const ARCH = 'arm64';
/** A name without the version, so one link always downloads the latest installer. */
const STABLE_INSTALLER = `Second-Shot-${ARCH}.dmg`;

const read = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' });
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const tag = `v${version}`;
const notes = process.argv[2];

/** Whether a command ends well, without showing what it prints. */
const succeeds = (command, args) => {
  try {
    execFileSync(command, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

if (!succeeds('gh', ['auth', 'status'])) fail('La orden gh no tiene la sesión iniciada. Ejecuta gh auth login y vuelve a intentarlo.');
// The app asks without any key, so a release in a private repository would be invisible to it.
const visibility = read('gh', ['repo', 'view', RELEASES_REPO, '--json', 'visibility', '--jq', '.visibility']);
if (visibility !== 'PUBLIC') fail(`${RELEASES_REPO} es un repositorio privado: las apps instaladas no podrían ver sus versiones. Hazlo público o cambia RELEASES_REPO (electron/update/feed.mjs) por uno público.`);
if (succeeds('gh', ['release', 'view', tag, '--repo', RELEASES_REPO])) {
  fail(`La versión ${version} ya está publicada en ${RELEASES_REPO}. Sube la versión antes (npm version patch) y vuelve a ejecutar esto.`);
}

// When releases live with the code, the tag must point at exactly what was built.
const withTheCode = read('git', ['remote', 'get-url', 'origin']).includes(RELEASES_REPO);
const head = read('git', ['rev-parse', 'HEAD']);
if (withTheCode) {
  if (read('git', ['status', '--porcelain']) !== '') fail('Hay cambios sin commitear: lo publicado no coincidiría con el código. Haz el commit antes.');
  if (read('git', ['rev-parse', '@{upstream}']) !== head) fail('El último commit no está subido a GitHub. Haz git push antes.');
  // A tag that is already up there stays where it is: publishing on it would label other code as this version.
  // `npm version` writes tags that are objects of their own: the line ending in ^{} is the commit behind one.
  const lines = read('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`]).split('\n').filter(Boolean);
  const tagged = (lines.find((line) => line.endsWith('^{}')) ?? lines[0])?.split('\t')[0];
  if (tagged && tagged !== head) fail(`La etiqueta ${tag} ya existe en GitHub y apunta a otro commit. Sube la versión (npm version patch) y vuelve a intentarlo.`);
}

run('npm', ['run', 'dist']);

const release = 'release';
const feed = parseFeed(readFileSync(path.join(release, FEED_NAME), 'utf8'));
assert.equal(feed.version, version, 'La lista generada no es de esta versión.');
const archive = archiveOf(feed, ARCH);
assert.ok(archive, 'El empaquetado no generó el .zip del que se actualizan las apps instaladas.');
const installer = feed.files.find((file) => file.name.endsWith(`-${ARCH}.dmg`));
assert.ok(installer, 'El empaquetado no generó el instalador .dmg.');
for (const file of [archive, installer]) assert.ok(existsSync(path.join(release, file.name)), `Falta ${file.name}.`);
copyFileSync(path.join(release, installer.name), path.join(release, STABLE_INSTALLER));

run('gh', [
  'release', 'create', tag,
  ...[archive.name, installer.name, FEED_NAME, STABLE_INSTALLER].map((name) => path.join(release, name)),
  '--repo', RELEASES_REPO,
  '--title', `Second Shot ${version}`,
  ...(withTheCode ? ['--target', head] : []),
  ...(notes ? ['--notes', notes] : withTheCode ? ['--generate-notes'] : ['--notes', `Second Shot ${version}`]),
]);
console.log(`Publicada la ${version}. Enlace fijo al instalador: https://github.com/${RELEASES_REPO}/releases/latest/download/${STABLE_INSTALLER}`);
