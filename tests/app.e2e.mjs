// Drives the real desktop app end to end: import, edit, save, export, relaunch, moved files.
// Needs the example clips (npm run samples) and a build (npm run test:app does it).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const samples = path.join(root, 'public', 'samples');
assert.ok(existsSync(path.join(samples, 'manifest.json')), 'Faltan los clips de ejemplo: ejecuta `npm run samples`.');

const work = mkdtempSync(path.join(tmpdir(), 'second-shot-e2e-'));
const footage = path.join(work, 'rodaje');
const moved = path.join(work, 'disco-externo');
const userData = path.join(work, 'user-data');
mkdirSync(footage);
mkdirSync(moved);
const names = JSON.parse(readFileSync(path.join(samples, 'manifest.json'), 'utf8'));
for (const name of names) copyFileSync(path.join(samples, name), path.join(footage, name));
const mediaPaths = names.map((name) => path.join(footage, name));
const projectPath = path.join(work, 'Viaje.secondshot');
const exportPath = path.join(work, 'Viaje.mp4');

const errors = [];
let app;
let page;

async function launch(...extraArgs) {
  const env = { ...process.env, SECOND_SHOT_DEBUG: '1', SECOND_SHOT_USER_DATA: userData };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SECOND_SHOT_DEV_URL;
  // SECOND_SHOT_APP points the same checks at a packaged app instead of the source tree.
  const packaged = process.env.SECOND_SHOT_APP;
  app = await electron.launch(packaged ? { executablePath: packaged, args: extraArgs, env } : { args: ['.', ...extraArgs], cwd: root, env });
  page = await app.firstWindow();
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.waitForFunction(() => 'secondShot' in window);
}

const menu = (id) => app.evaluate(({ Menu }, itemId) => Menu.getApplicationMenu().getMenuItemById(itemId).click(), id);
const answerOpenDialog = (filePaths) => app.evaluate(({ dialog }, paths) => {
  dialog.showOpenDialog = async () => ({ canceled: paths.length === 0, filePaths: paths });
}, filePaths);
const answerSaveDialog = (filePath) => app.evaluate(({ dialog }, target) => {
  dialog.showSaveDialog = async () => ({ canceled: !target, filePath: target });
}, filePath);
const answerQuestion = (button) => app.evaluate(({ dialog }, label) => {
  globalThis.questionsAsked = 0;
  dialog.showMessageBox = async (_window, options) => {
    globalThis.questionsAsked++;
    return { response: options.buttons.indexOf(label) };
  };
}, button);
const questionsAsked = () => app.evaluate(() => globalThis.questionsAsked);
const state = () => page.evaluate(() => {
  const { store, media, projectFile, engine } = window.secondShot;
  return {
    assets: store.project.assets.map((a) => ({ name: a.name, path: a.path, online: media.isOnline(a.id) })),
    clips: store.project.clips.length,
    path: projectFile.path,
    name: projectFile.name,
    time: engine.time,
  };
});
const allOnline = (count) => page.waitForFunction((n) => {
  const { store, media } = window.secondShot;
  return store.project.assets.length === n && store.project.assets.every((a) => media.isOnline(a.id));
}, count);

/** Colour of the viewer at a fraction of its size, read from a real screenshot of the window. */
async function viewerPixel(fx, fy) {
  const box = await page.locator('canvas').boundingBox();
  const png = await page.screenshot({ clip: { x: box.x + box.width * fx - 2, y: box.y + box.height * fy - 2, width: 4, height: 4 } });
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const context = new OffscreenCanvas(4, 4).getContext('2d');
    context.drawImage(image, 0, 0, 4, 4);
    return [...context.getImageData(1, 1, 1, 1).data].slice(0, 3);
  }, png.toString('base64'));
}

async function step(name, run) {
  const startedAt = Date.now();
  await run();
  console.log(`  ✓ ${name} (${Date.now() - startedAt} ms)`);
}

try {
  await launch();

  await step('arranca vacía y sin proyecto', async () => {
    const s = await state();
    assert.deepEqual([s.assets.length, s.clips, s.path], [0, 0, null]);
  });

  await step('importa desde el diálogo del sistema y recuerda las rutas reales', async () => {
    await answerOpenDialog(mediaPaths);
    await menu('import');
    await allOnline(names.length);
    assert.deepEqual((await state()).assets.map((a) => a.path), mediaPaths);
    await menu('import');
    await page.waitForTimeout(300);
    assert.equal((await state()).assets.length, names.length, 'importar dos veces el mismo archivo no lo duplica');
  });

  await step('monta los clips y reencuadra el 360 en el visor', async () => {
    await page.evaluate(() => {
      const { store, actions } = window.secondShot;
      for (const asset of store.project.assets) actions.addToTimeline(asset.id);
      store.setUi({ selection: [] });
      window.secondShot.engine.seek(1);
    });
    const sphere = await page.evaluate(() => {
      const { store } = window.secondShot;
      const asset = store.project.assets.find((a) => a.projection === 'equirect');
      return store.project.clips.find((c) => c.assetId === asset.id).id;
    });
    await page.waitForTimeout(700);
    const front = await viewerPixel(0.5, 0.5);
    assert.ok(front[0] > 150 && front[1] < 110, `yaw 0 mira al frente (rojo), salió ${front}`);
    await page.evaluate((id) => window.secondShot.actions.setProp(id, 'yaw', 90), sphere);
    await page.waitForTimeout(500);
    const right = await viewerPixel(0.5, 0.5);
    assert.ok(right[1] > 110 && right[0] < 110, `yaw 90 mira a la derecha (verde), salió ${right}`);
  });

  await step('reproduce en tiempo real', async () => {
    await page.evaluate(() => { window.secondShot.engine.seek(0); window.secondShot.engine.play(); });
    await page.waitForTimeout(2000);
    const { time } = await state();
    await page.evaluate(() => window.secondShot.engine.pause());
    assert.ok(time > 1.6 && time < 2.3, `en 2 s avanzó ${time.toFixed(2)} s`);
  });

  await step('antes de guardar, el trabajo queda en el archivo de recuperación', async () => {
    await page.waitForTimeout(1200);
    const recovery = JSON.parse(readFileSync(path.join(userData, 'autosave.secondshot'), 'utf8'));
    assert.equal(recovery.clips.length, names.length);
  });

  await step('Nuevo proyecto pregunta antes de soltar un proyecto sin guardar', async () => {
    await answerQuestion('Cancelar');
    await menu('new');
    await page.waitForTimeout(400);
    assert.equal(await questionsAsked(), 1);
    assert.equal((await state()).clips, names.length, 'cancelar deja el proyecto como estaba');
  });

  await step('Guardar crea un archivo de proyecto con las rutas de los medios', async () => {
    await answerSaveDialog(projectPath);
    await menu('save');
    await page.waitForFunction(() => window.secondShot.projectFile.path !== null);
    const saved = JSON.parse(readFileSync(projectPath, 'utf8'));
    assert.deepEqual(saved.assets.map((a) => a.path), mediaPaths);
    assert.equal((await state()).name, 'Viaje');
    assert.equal(await page.locator('.project-name').textContent(), 'Viaje');
  });

  await step('cada cambio posterior se escribe solo en ese archivo', async () => {
    await page.evaluate(() => {
      const { store, actions } = window.secondShot;
      store.setUi({ selection: [store.project.clips[0].id] });
      actions.deleteSelection(false);
    });
    await page.waitForTimeout(1300);
    assert.equal(JSON.parse(readFileSync(projectPath, 'utf8')).clips.length, names.length - 1);
    await page.evaluate(() => window.secondShot.store.undo());
    await page.waitForTimeout(1300);
    assert.equal(JSON.parse(readFileSync(projectPath, 'utf8')).clips.length, names.length);
  });

  await step('cancelar una exportación no toca el archivo que iba a sustituir', async () => {
    writeFileSync(exportPath, 'vídeo anterior');
    await answerSaveDialog(exportPath);
    await menu('export');
    await page.getByRole('button', { name: 'Exportar MP4' }).click();
    await page.waitForFunction(() => document.querySelector('.export-bar').value > 0.15);
    assert.ok(existsSync(`${exportPath}.partial`), 'mientras exporta escribe en un archivo aparte');
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('dialog'));
    await page.waitForTimeout(500);
    assert.equal(readFileSync(exportPath, 'utf8'), 'vídeo anterior');
    assert.ok(!existsSync(`${exportPath}.partial`), 'no deja restos');
  });

  await step('exporta un MP4 con vídeo H.264 y audio AAC de la duración de la secuencia', async () => {
    await menu('export');
    await page.getByRole('button', { name: 'Exportar MP4' }).click();
    await page.waitForFunction(() => document.querySelector('dialog')?.dataset.done === 'true', null, { timeout: 120_000 });
    assert.ok(!existsSync(`${exportPath}.partial`));
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', exportPath], { encoding: 'utf8' }));
    const expected = await page.evaluate(() => {
      const { clips } = window.secondShot.store.project;
      return Math.max(...clips.map((c) => c.start + c.duration));
    });
    assert.deepEqual(probe.streams.map((s) => s.codec_name).sort(), ['aac', 'h264']);
    assert.ok(Math.abs(Number(probe.format.duration) - expected) < 0.15, `dura ${probe.format.duration}, esperaba ${expected}`);
    await page.getByRole('button', { name: 'Cerrar', exact: true }).click();
  });

  await step('al volver a abrir la app, el proyecto está como se dejó, sin pedir permisos', async () => {
    await app.close();
    await launch();
    await allOnline(names.length);
    const s = await state();
    assert.deepEqual([s.path, s.clips], [projectPath, names.length]);
    await page.waitForTimeout(700);
    assert.notDeepEqual(await viewerPixel(0.5, 0.5), [0, 0, 0], 'el visor pinta el primer clip');
  });

  await step('si la carpeta de los medios cambia de sitio, basta señalar un archivo', async () => {
    await app.close();
    for (const name of names) renameSync(path.join(footage, name), path.join(moved, name));
    await launch();
    await page.waitForFunction((n) => window.secondShot.store.project.assets.length === n, names.length);
    await page.waitForTimeout(500);
    assert.ok((await state()).assets.every((a) => !a.online), 'todos figuran como ausentes');
    await answerOpenDialog([path.join(moved, names[0])]);
    await page.getByRole('button', { name: 'Localizar' }).click();
    await allOnline(names.length);
    await page.waitForTimeout(1300);
    const saved = JSON.parse(readFileSync(projectPath, 'utf8'));
    assert.deepEqual(saved.assets.map((a) => a.path), names.map((name) => path.join(moved, name)));
  });

  await step('Nuevo proyecto empieza de cero y deja intacto el archivo anterior', async () => {
    const before = readFileSync(projectPath, 'utf8');
    await menu('new');
    await page.waitForFunction(() => window.secondShot.projectFile.path === null);
    const s = await state();
    assert.deepEqual([s.assets.length, s.clips], [0, 0]);
    assert.equal(readFileSync(projectPath, 'utf8'), before);
  });

  await step('un proyecto sin guardar sobrevive al cierre y solo se descarta si se pide', async () => {
    await page.evaluate((file) => window.secondShot.actions.importPaths([file]), path.join(moved, names[0]));
    await page.waitForTimeout(1200);
    await app.close();
    await launch();
    await allOnline(1);
    assert.equal((await state()).path, null);
    const rescued = path.join(work, 'Rescatado.secondshot');
    await answerQuestion('Guardar…');
    await answerSaveDialog(rescued);
    await menu('new');
    await page.waitForFunction(() => window.secondShot.store.project.assets.length === 0);
    assert.equal(JSON.parse(readFileSync(rescued, 'utf8')).assets.length, 1, 'se guardó antes de empezar el nuevo');
    await page.evaluate((file) => window.secondShot.actions.importPaths([file]), path.join(moved, names[1]));
    await answerQuestion('No guardar');
    await menu('new');
    await page.waitForFunction(() => window.secondShot.store.project.assets.length === 0);
    assert.equal(await questionsAsked(), 1);
  });

  await step('abrir un archivo de proyecto desde el sistema lo carga al arrancar', async () => {
    await app.close();
    await launch(projectPath);
    await allOnline(names.length);
    assert.equal((await state()).path, projectPath);
  });

  await step('un archivo que no es un proyecto se rechaza sin perder el actual', async () => {
    const bogus = path.join(work, 'roto.secondshot');
    writeFileSync(bogus, '{"version": 99}');
    await answerOpenDialog([bogus]);
    await menu('open');
    await page.locator('.toast').first().waitFor();
    assert.equal((await state()).path, projectPath);
  });

  assert.deepEqual(errors, [], 'la consola no tiene errores');
  assert.deepEqual(readdirSync(work).filter((f) => /\.(partial|tmp|closing)$/.test(f)), []);
  console.log('Todo en orden.');
} finally {
  await app?.close().catch(() => {});
  rmSync(work, { recursive: true, force: true });
}
