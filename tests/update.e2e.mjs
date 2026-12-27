// Updates a packaged copy of the app from a version published on a local server, the way
// an installed app updates itself from GitHub. Slow: it packages the app twice.
// Needs a build (npm run test:update does it).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OLD = '0.0.1';
const NEW = '99.0.0';
const APP = 'Second Shot.app';
const work = mkdtempSync(path.join(tmpdir(), 'second-shot-update-e2e-'));
const applications = path.join(work, 'Applications');
const installed = path.join(applications, APP);
const executable = path.join(installed, 'Contents', 'MacOS', 'Second Shot');
const userData = path.join(work, 'user-data');
mkdirSync(applications);

const step = async (name, run) => {
  const startedAt = Date.now();
  await run();
  console.log(`✓ ${name} (${((Date.now() - startedAt) / 1000).toFixed(1)} s)`);
};

/** Packages the app as `version`, as a folder (`dir`) or as what a release carries (`zip`), and returns the output folder. */
function packageApp(version, target) {
  const output = path.join(work, `build-${version}`);
  execFileSync('npx', ['electron-builder', '--mac', target, '--arm64', `-c.directories.output=${output}`, `-c.extraMetadata.version=${version}`],
    { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  return output;
}

const installedVersion = () => /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(path.join(installed, 'Contents', 'Info.plist'), 'utf8'))[1];
const leftovers = () => readdirSync(applications).filter((name) => name !== APP);
/** Processes running the installed copy. Only ever ours: the folder is this test's own. */
const running = () => {
  try {
    return execFileSync('pgrep', ['-f', executable], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
};
async function until(condition, what, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(250);
  }
  assert.fail(`No ha llegado a tiempo: ${what}`);
}

/** The folder of the new version, served the way a release serves its files. */
let published;
/** While true, the list announces a fingerprint that is not the one of the file. */
let lying = false;
const server = createServer((request, response) => {
  const file = path.join(published, path.basename(decodeURIComponent(request.url)));
  if (!existsSync(file) || !statSync(file).isFile()) return response.writeHead(404).end();
  if (request.url !== '/latest-mac.yml') return createReadStream(file).pipe(response.writeHead(200));
  // The list is the packager's own, untouched unless the test wants a lie in it.
  const list = readFileSync(file, 'utf8');
  const fake = createHash('sha512').update('otro archivo').digest('base64');
  return response.writeHead(200).end(lying ? list.replace(/sha512: .*/g, `sha512: ${fake}`) : list);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

let app;
let page;
async function launch() {
  const env = { ...process.env, SECOND_SHOT_DEBUG: '1', SECOND_SHOT_USER_DATA: userData, SECOND_SHOT_UPDATE_FEED: `http://127.0.0.1:${server.address().port}` };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SECOND_SHOT_DEV_URL;
  app = await electron.launch({ executablePath: executable, env });
  page = await app.firstWindow();
  await page.waitForFunction(() => 'secondShot' in window);
}
const badge = () => page.locator('.topbar .version');
const dialog = () => page.locator('dialog[open]');

try {
  await step('empaquetar la versión instalada y la nueva', async () => {
    execFileSync('/usr/bin/ditto', [path.join(packageApp(OLD, 'dir'), 'mac-arm64', APP), installed]);
    published = packageApp(NEW, 'zip');
    assert.ok(existsSync(path.join(published, 'latest-mac.yml')), 'el empaquetado no escribió la lista de versiones');
    assert.ok(existsSync(path.join(published, `Second-Shot-${NEW}-arm64.zip`)), 'el empaquetado no generó el .zip');
    assert.equal(installedVersion(), OLD);
  });

  await step('la app avisa sola de que hay una versión nueva', async () => {
    lying = true;
    await launch();
    await badge().filter({ hasText: `Actualizar a ${NEW}` }).waitFor();
  });

  await step('una descarga que no es la publicada no se instala', async () => {
    await badge().click();
    await dialog().getByRole('button', { name: /Descargar .* e instalar/ }).click();
    await dialog().locator('.export-status.is-error').filter({ hasText: 'no coincide con la huella publicada' }).waitFor({ timeout: 120_000 });
    assert.equal(installedVersion(), OLD);
    assert.deepEqual(leftovers(), []);
    await dialog().getByRole('button', { name: 'Cerrar' }).click();
  });

  await step('la descarga correcta sustituye la app y la reinicia', async () => {
    lying = false;
    await badge().click();
    await dialog().locator('.facts').filter({ hasText: NEW }).waitFor();
    const previous = app.process().pid;
    await dialog().getByRole('button', { name: /Descargar .* e instalar/ }).click();
    // A failure is written in the dialog; success closes the window. (The app's own «close» is no use
    // here: the copy that reopens inherits its output, which keeps it from ever being reported.)
    const failed = dialog().locator('.export-status.is-error');
    const ending = await Promise.race([
      page.waitForEvent('close', { timeout: 180_000 }).then(() => 'closed'),
      failed.waitFor({ timeout: 180_000 }).then(() => 'failed', () => 'closed'),
    ]);
    if (ending === 'failed') assert.fail(`La instalación falló: ${await failed.textContent()}`);
    await until(() => !running().includes(previous), 'que se cierre la versión anterior');
    assert.equal(installedVersion(), NEW);
    // The app reopens by itself; that copy is not driven by this test, so it is stopped once seen.
    await until(() => running().length > 0, 'que la app se vuelva a abrir sola');
    await sleep(1500);
    for (const pid of running()) process.kill(pid);
    await until(() => running().length === 0, 'que se cierre la copia reabierta');
  });

  await step('la versión nueva arranca, dice su número y limpia lo que dejó la anterior', async () => {
    await launch();
    assert.equal(await badge().textContent(), NEW);
    await badge().click();
    await dialog().locator('.export-status').filter({ hasText: 'Tienes la última versión.' }).waitFor();
    await until(() => leftovers().length === 0, 'que se borre la versión anterior');
    await app.close();
  });

  console.log('Todo en orden.');
} finally {
  await app?.close().catch(() => {});
  for (const pid of running()) process.kill(pid);
  server.close();
  rmSync(work, { recursive: true, force: true });
}
