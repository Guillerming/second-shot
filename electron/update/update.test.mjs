import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { UpdateError, archiveOf, isNewer, parseFeed, parseVersion } from './feed.mjs';
import { bundleOf, cleanLeftovers, installUpdate, sealIntact, swap, whyNotReplaceable } from './install.mjs';

const SHA = `${'A'.repeat(86)}==`;
const FEED = `version: 0.2.0
files:
  - url: Second-Shot-0.2.0-arm64.zip
    sha512: ${SHA}
    size: 1200
    blockMapSize: 40
  - url: Second-Shot-0.2.0-arm64.dmg
    sha512: ${SHA}
    size: 1300
path: Second-Shot-0.2.0-arm64.zip
sha512: ${SHA}
releaseDate: '2026-12-27T15:01:40.103Z'
`;

describe('versions', () => {
  test('reads the three numbers, with or without the leading v', () => {
    expect(parseVersion('1.4.0')).toEqual([1, 4, 0]);
    expect(parseVersion('v0.10.2')).toEqual([0, 10, 2]);
    expect(parseVersion('1.4')).toBeNull();
    expect(parseVersion('1.4.0-beta')).toBeNull();
  });

  test('compares number by number, not letter by letter', () => {
    expect(isNewer('0.10.0', '0.9.0')).toBe(true);
    expect(isNewer('1.0.0', '0.99.99')).toBe(true);
    expect(isNewer('0.2.1', '0.2.0')).toBe(true);
    expect(isNewer('0.2.0', '0.2.0')).toBe(false);
    expect(isNewer('0.1.9', '0.2.0')).toBe(false);
  });

  test('never calls something it cannot read newer', () => {
    expect(isNewer('latest', '0.1.0')).toBe(false);
    expect(isNewer('9.9.9', 'dev')).toBe(false);
  });
});

describe('the published list', () => {
  test('gives the version and every file with its size and fingerprint', () => {
    const feed = parseFeed(FEED);
    expect(feed.version).toBe('0.2.0');
    expect(feed.files).toEqual([
      { name: 'Second-Shot-0.2.0-arm64.zip', sha512: SHA, size: 1200 },
      { name: 'Second-Shot-0.2.0-arm64.dmg', sha512: SHA, size: 1300 },
    ]);
  });

  test('picks the zipped app for this processor, or nothing when the release has none', () => {
    const feed = parseFeed(FEED);
    expect(archiveOf(feed, 'arm64')?.name).toBe('Second-Shot-0.2.0-arm64.zip');
    expect(archiveOf(feed, 'x64')).toBeNull();
  });

  test.each([
    ['a page that is not a list', '<html>Not Found</html>'],
    ['a list without files', 'version: 0.2.0\nfiles:\n'],
    ['a version that is not one', FEED.replace('version: 0.2.0', 'version: latest')],
    ['a file name that leaves the folder', FEED.replace('Second-Shot-0.2.0-arm64.zip', '../../evil.zip')],
    ['a file without a fingerprint', FEED.replace(`    sha512: ${SHA}\n    size: 1200`, '    size: 1200')],
    ['a file without a size', FEED.replace('    size: 1300\n', '')],
  ])('refuses %s', (_name, text) => {
    expect(() => parseFeed(text)).toThrow(UpdateError);
  });
});

describe('where the app is', () => {
  test('finds the app folder around the program, and none in a development run', () => {
    expect(bundleOf('/Applications/Second Shot.app/Contents/MacOS/Second Shot')).toBe('/Applications/Second Shot.app');
    expect(bundleOf('/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')).toBe('/repo/node_modules/electron/dist/Electron.app');
    expect(bundleOf('/usr/local/bin/electron')).toBeNull();
  });

  test('says why an app cannot be replaced where it is', async () => {
    expect(await whyNotReplaceable(null)).toMatch(/versión de desarrollo/);
    expect(await whyNotReplaceable('/private/var/folders/x/AppTranslocation/ABC/d/Second Shot.app')).toMatch(/copia temporal/);
    expect(await whyNotReplaceable('/no/such/folder/Second Shot.app')).toMatch(/No se puede escribir/);
  });
});

describe.runIf(process.platform === 'darwin')('installing', () => {
  let root;
  let bundle;
  let server;
  let host;
  /** What the server hands out, by path. */
  const served = new Map();
  const progress = [];

  /** A stand-in app: the folders and files the installer looks at, and a mark to tell versions apart. */
  function fakeApp(folder, version, { name = 'Second Shot.app', needs = '12.0' } = {}) {
    const app = path.join(folder, name);
    mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<plist><dict><key>CFBundleShortVersionString</key>\n<string>${version}</string><key>LSMinimumSystemVersion</key><string>${needs}</string></dict></plist>`);
    writeFileSync(path.join(app, 'Contents', 'MacOS', 'Second Shot'), `#!/bin/sh\necho ${version}\n`);
    chmodSync(path.join(app, 'Contents', 'MacOS', 'Second Shot'), 0o755);
    return app;
  }

  /** Zips a stand-in app the way the packager does and publishes it. */
  function publish(version, name = 'new.zip', options = {}) {
    const staging = mkdtempSync(path.join(root, 'staging-'));
    const app = fakeApp(staging, version, options);
    const zip = path.join(staging, name);
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip]);
    const bytes = readFileSync(zip);
    served.set(`/${name}`, bytes);
    return { name, size: bytes.length, sha512: createHash('sha512').update(bytes).digest('base64') };
  }

  const install = (file, version, options = {}) => installUpdate({
    bundle, executable: 'Second Shot', url: `${host}/${file.name}`, file, version, systemVersion: '26.7.3',
    // The stand-in apps carry no seal; the real check runs against a packaged app in tests/update.e2e.mjs.
    verify: async () => true,
    signal: new AbortController().signal, onProgress: (p) => progress.push(p), ...options,
  });
  const installedVersion = (app = bundle) => /<string>([^<]+)<\/string>/.exec(readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8'))[1];
  const leftovers = () => readdirSync(path.dirname(bundle)).filter((name) => name.startsWith('.second-shot-update-'));

  beforeAll(async () => {
    server = createServer((request, response) => {
      const body = served.get(request.url);
      if (!body) return response.writeHead(404).end();
      response.writeHead(200).end(body);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    host = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => server.close());
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'second-shot-update-'));
    mkdirSync(path.join(root, 'Applications'));
    bundle = fakeApp(path.join(root, 'Applications'), '0.1.0');
    served.clear();
    progress.length = 0;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('leaves the new app where the old one was and keeps the old one aside until cleaned', async () => {
    const file = publish('0.2.0');
    await install(file, '0.2.0');
    expect(installedVersion()).toBe('0.2.0');
    expect(execFileSync(path.join(bundle, 'Contents', 'MacOS', 'Second Shot'), { encoding: 'utf8' }).trim()).toBe('0.2.0');
    expect(progress.at(0)).toMatchObject({ kind: 'download', total: file.size });
    expect(progress.at(-1)).toEqual({ kind: 'stage', stage: 'unpacking' });
    const [work] = leftovers();
    expect(existsSync(path.join(path.dirname(bundle), work, 'old.app', 'Contents', 'Info.plist'))).toBe(true);
    await cleanLeftovers(bundle);
    expect(leftovers()).toEqual([]);
    expect(installedVersion()).toBe('0.2.0');
  });

  test('keeps the installed app when the download is not the published one', async () => {
    const file = publish('0.2.0');
    await expect(install({ ...file, sha512: createHash('sha512').update('otra cosa').digest('base64') }, '0.2.0')).rejects.toThrow(/no coincide con la huella/);
    expect(installedVersion()).toBe('0.1.0');
    expect(leftovers()).toEqual([]);
  });

  test('keeps the installed app when the download is another version than announced', async () => {
    const file = publish('0.3.0');
    await expect(install(file, '0.2.0')).rejects.toThrow(/no es la versión anunciada/);
    expect(installedVersion()).toBe('0.1.0');
    expect(leftovers()).toEqual([]);
  });

  test('keeps the installed app when the download holds something else', async () => {
    const staging = mkdtempSync(path.join(root, 'staging-'));
    writeFileSync(path.join(staging, 'leeme.txt'), 'nada');
    const zip = path.join(staging, 'otra.zip');
    execFileSync('/usr/bin/ditto', ['-c', '-k', path.join(staging, 'leeme.txt'), zip]);
    const bytes = readFileSync(zip);
    served.set('/otra.zip', bytes);
    const file = { name: 'otra.zip', size: bytes.length, sha512: createHash('sha512').update(bytes).digest('base64') };
    await expect(install(file, '0.2.0')).rejects.toThrow(/no contiene la app/);
    expect(installedVersion()).toBe('0.1.0');
    expect(leftovers()).toEqual([]);
  });

  test('keeps the installed app when the server has no such file or the user cancels', async () => {
    const file = publish('0.2.0');
    await expect(install({ ...file, name: 'no-esta.zip' }, '0.2.0')).rejects.toThrow(/respondió 404/);
    const controller = new AbortController();
    controller.abort();
    await expect(install(file, '0.2.0', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(installedVersion()).toBe('0.1.0');
    expect(leftovers()).toEqual([]);
  });

  test('puts the old app back when the new one cannot take its place', async () => {
    const aside = path.join(root, 'aside.app');
    await expect(swap(bundle, path.join(root, 'no-existe.app'), aside)).rejects.toThrow();
    expect(installedVersion()).toBe('0.1.0');
    expect(existsSync(aside)).toBe(false);
  });

  test('updates an app the user renamed', async () => {
    const renamed = path.join(path.dirname(bundle), 'Second Shot 2.app');
    renameSync(bundle, renamed);
    await install(publish('0.2.0'), '0.2.0', { bundle: renamed });
    expect(installedVersion(renamed)).toBe('0.2.0');
    expect(existsSync(bundle)).toBe(false);
  });

  test('keeps the installed app when the new one would not start on this Mac', async () => {
    await expect(install(publish('0.2.0', 'futura.zip', { needs: '27.0' }), '0.2.0')).rejects.toThrow(/necesita macOS 27\.0 o posterior y este Mac tiene 26\.7\.3/);
    await expect(install(publish('0.2.0'), '0.2.0', { verify: async () => false })).rejects.toThrow(/comprobación de integridad/);
    expect(installedVersion()).toBe('0.1.0');
    expect(leftovers()).toEqual([]);
  });

  test('the real integrity check refuses an app without a seal', async () => {
    await expect(install(publish('0.2.0'), '0.2.0', { verify: sealIntact })).rejects.toThrow(/comprobación de integridad/);
    expect(installedVersion()).toBe('0.1.0');
  });

  test('says what to do when the system does not let the app be replaced', async () => {
    const file = publish('0.2.0');
    const folder = path.dirname(bundle);
    // The download and the unpacking need the folder writable; it is closed right before the swap.
    const lock = (progress) => { if (progress.kind === 'stage') chmodSync(folder, 0o555); };
    try {
      await expect(install(file, '0.2.0', { onProgress: lock })).rejects.toThrow(/Gestión de apps/);
    } finally {
      chmodSync(folder, 0o755);
    }
    expect(installedVersion()).toBe('0.1.0');
  });

  test('cleaning never touches anything while the app is not in its place', async () => {
    const folder = path.dirname(bundle);
    const work = path.join(folder, '.second-shot-update-Ab12Cd');
    mkdirSync(work);
    renameSync(bundle, path.join(work, 'old.app'));
    await cleanLeftovers(bundle);
    expect(installedVersion(path.join(work, 'old.app'))).toBe('0.1.0');
  });

  test('cleaning only removes what updates left behind', async () => {
    const folder = path.dirname(bundle);
    mkdirSync(path.join(folder, '.second-shot-update-Ab12Cd'));
    mkdirSync(path.join(folder, '.second-shot-update-nope'));
    mkdirSync(path.join(folder, 'Otra.app'));
    await cleanLeftovers(bundle);
    expect(readdirSync(folder).sort()).toEqual(['.second-shot-update-nope', 'Otra.app', 'Second Shot.app']);
  });
});
