// Drives the real desktop app end to end: import, edit, save, export, relaunch, moved files.
// Needs the example clips (npm run samples) and a build (npm run test:app does it).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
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

// Stands in for the model host: every file has the published size and the wrong content.
const whisperModels = JSON.parse(readFileSync(path.join(root, 'electron', 'whisper', 'models.json'), 'utf8')).models;
const modelRequests = [];
/** The version the stand-in for GitHub says is published. Null: the one that is running, so nothing asks to update. */
let publishedVersion = null;
const ownVersion = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const modelHost = createServer((request, response) => {
  if (request.url === '/updates/latest-mac.yml') {
    const version = publishedVersion ?? ownVersion;
    return response.writeHead(200).end(`version: ${version}\nfiles:\n  - url: Second-Shot-${version}-arm64.zip\n    sha512: ${'A'.repeat(86)}==\n    size: 181000000\n`);
  }
  modelRequests.push(request.url);
  const file = whisperModels.flatMap((m) => m.files.map((f) => ({ ...f, url: `/${m.repo}/resolve/${m.revision}/${f.path}` }))).find((f) => f.url === request.url);
  if (!file) return response.writeHead(404).end();
  response.writeHead(200).end(Buffer.alloc(file.size));
});
await new Promise((resolve) => modelHost.listen(0, '127.0.0.1', resolve));

// Stands in for Claude Code: signed in, and with an answer for each kind of question.
const claudeProgram = path.join(work, 'claude');
const claudeLog = path.join(work, 'claude.jsonl');
writeFileSync(claudeProgram, `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'auth') return console.log(JSON.stringify({ loggedIn: true }));
let input = '';
process.stdin.on('data', (d) => { input += d; }).on('end', () => {
  const content = JSON.parse(input).message.content;
  const schema = args[args.indexOf('--json-schema') + 1];
  const planning = schema.includes('pieces');
  appendFileSync(${JSON.stringify(claudeLog)}, JSON.stringify({ planning, images: content.filter((c) => c.type === 'image').length, text: content.filter((c) => c.type === 'text').map((c) => c.text).join('\\n') }) + '\\n');
  const shot = (clip, from, more) => ({ clip, type: 'shot', from, to: from, seconds: 1.5, subjectX: 50, subjectY: 50, look: 'none', lookEnd: 'none', framing: 'normal', ...more });
  const answer = planning
    ? { name: 'Prueba mágica', pieces: [shot(0, 0, { look: 'C', lookEnd: 'D' }), shot(1, 0)], soundtrackClip: -1, soundtrackRole: 'none', missing: 'No puedo poner títulos.' }
    : { kind: 'montage', shapes: ['vertical', 'square'], knowsPurpose: true, maxSeconds: 0, subtitles: false, question: '' };
  console.log(JSON.stringify({ type: 'result', structured_output: answer }));
});
`);
chmodSync(claudeProgram, 0o755);

const errors = [];
let app;
let page;

async function launch(...extraArgs) {
  const host = `http://127.0.0.1:${modelHost.address().port}`;
  const env = { ...process.env, SECOND_SHOT_DEBUG: '1', SECOND_SHOT_USER_DATA: userData, SECOND_SHOT_CLAUDE: claudeProgram, SECOND_SHOT_WHISPER_HOST: host, SECOND_SHOT_UPDATE_FEED: `${host}/updates` };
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
/** Waits until the settings file on disk is as `check` wants it. */
async function expectState(check) {
  const file = path.join(userData, 'state.json');
  for (let attempt = 0; attempt < 40; attempt++) {
    if (existsSync(file) && check(JSON.parse(readFileSync(file, 'utf8')))) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`state.json no ha quedado como se esperaba: ${existsSync(file) ? readFileSync(file, 'utf8') : 'no existe'}`);
}
const state = () => page.evaluate(() => {
  const { store, media, projectFile, engine } = window.secondShot;
  return {
    assets: store.project.assets.map((a) => ({ name: a.name, path: a.path, online: media.isOnline(a.id) })),
    clips: store.sequence.clips.length,
    path: projectFile.path,
    name: projectFile.name,
    time: engine.time,
  };
});
const allOnline = (count) => page.waitForFunction((n) => {
  const { store, media } = window.secondShot;
  return store.project.assets.length === n && store.project.assets.every((a) => media.isOnline(a.id));
}, count);

/** Colour of the viewer at a fraction of its size, read from a real screenshot of the window. With a size, the brightest value of each channel in that area. */
async function viewerPixel(fx, fy, width = 4, height = 4) {
  const box = await page.locator('.viewer-canvas').boundingBox();
  const png = await page.screenshot({ clip: { x: box.x + box.width * fx - width / 2, y: box.y + box.height * fy - height / 2, width, height } });
  return page.evaluate(async ([base64, w, h]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const context = new OffscreenCanvas(w, h).getContext('2d');
    context.drawImage(image, 0, 0, w, h);
    if (w === 4) return [...context.getImageData(1, 1, 1, 1).data].slice(0, 3);
    const { data } = context.getImageData(0, 0, w, h);
    const top = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) top[c] = Math.max(top[c], data[i + c]);
    return top;
  }, [png.toString('base64'), width, height]);
}

/**
 * An agent, as the app sees one: the MCP program that ships with it, talked to over its
 * standard input and output the way Claude Code would.
 */
function startAgent() {
  const child = spawn(process.execPath, [path.join(root, 'bin', 'second-shot-mcp.mjs')], { env: { ...process.env, SECOND_SHOT_USER_DATA: userData } });
  const waiting = new Map();
  let nextId = 1;
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  const rpc = (method, params) => new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  /** Calls a tool and returns its outcome: `{ ok, value }` with the parsed result, or the reason it was refused. */
  const tool = async (name, args = {}) => {
    const { result } = await rpc('tools/call', { name, arguments: args });
    const text = result.content[0].text;
    return result.isError ? { ok: false, error: text } : { ok: true, value: JSON.parse(text) };
  };
  /** Calls a tool that is expected to work and returns its result. */
  const use = async (name, args) => {
    const outcome = await tool(name, args);
    assert.ok(outcome.ok, `${name}: ${outcome.error}`);
    return outcome.value;
  };
  return { rpc, tool, use, close: () => child.stdin.end() };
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
      for (const asset of store.project.assets) actions.addToTimeline({ type: 'asset', assetId: asset.id });
      store.setUi({ selection: [] });
      window.secondShot.engine.seek(1);
    });
    const sphere = await page.evaluate(() => {
      const { store } = window.secondShot;
      const asset = store.project.assets.find((a) => a.projection === 'equirect');
      return store.sequence.clips.find((c) => c.source.assetId === asset.id).id;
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
    assert.equal(recovery.version, 2);
    assert.equal(recovery.sequences[0].clips.length, names.length);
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
      store.setUi({ selection: [store.sequence.clips[0].id] });
      actions.deleteSelection(false);
    });
    await page.waitForTimeout(1300);
    assert.equal(JSON.parse(readFileSync(projectPath, 'utf8')).sequences[0].clips.length, names.length - 1);
    await page.evaluate(() => window.secondShot.store.undo());
    await page.waitForTimeout(1300);
    assert.equal(JSON.parse(readFileSync(projectPath, 'utf8')).sequences[0].clips.length, names.length);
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
      const { clips } = window.secondShot.store.sequence;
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

  // ---------- Composición: imágenes, máscaras, textos, ajustes, subtítulos, secuencias, cámaras ----------
  const still = path.join(work, 'fondo.png');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=magenta:s=640x360', '-frames:v', '1', still]);
  const srtIn = path.join(work, 'entrada.srt');
  const srtOut = path.join(work, 'salida.srt');
  writeFileSync(srtIn, '1\n00:00:00,500 --> 00:00:02,000\nHola\n\n2\n00:00:02,500 --> 00:00:04,000\nSegunda línea\n');
  const composedPath = path.join(work, 'Compuesto.mp4');
  const isMagenta = ([r, g, b]) => r > 190 && g < 70 && b > 190;
  const isGrey = ([r, g, b]) => Math.abs(r - g) < 14 && Math.abs(g - b) < 14 && r > 30;
  const isSepia = ([r, g, b]) => r > g + 8 && g > b + 8;
  const isBlack = ([r, g, b]) => r < 12 && g < 12 && b < 12;
  const settle = () => page.waitForTimeout(450);
  /** Brings a page of the inspector to the front. */
  // The app is restarted along the way: the page is looked up each time.
  const inspectorTabs = (options) => page.locator('.inspector').getByRole('tab', options);
  const tab = (name) => inspectorTabs({ name, exact: true }).click();
  const inBox = [0.5, 0.43];
  const inPicture = [0.5, 0.7];
  const corner = [0.08, 0.08];
  let adjustment;

  await step('una secuencia nueva se abre en su propia pestaña', async () => {
    await page.evaluate(() => window.secondShot.actions.newSequence());
    assert.equal(await page.locator('.tl-tab').count(), 2);
    assert.equal((await state()).clips, 0);
    assert.equal(await page.locator('.asset-sequence').count(), 2, 'las secuencias figuran en la biblioteca');
  });

  await step('una imagen se monta como un clip más', async () => {
    await page.evaluate((file) => window.secondShot.actions.importPaths([file]), still);
    await allOnline(names.length + 1);
    await page.evaluate(() => {
      const { store, actions, engine } = window.secondShot;
      const image = store.project.assets.find((a) => a.kind === 'image');
      actions.addToTimeline({ type: 'asset', assetId: image.id });
      engine.seek(1);
    });
    await settle();
    assert.ok(isMagenta(await viewerPixel(...inPicture)), `la imagen llena el cuadro, salió ${await viewerPixel(...inPicture)}`);
  });

  await step('una máscara deja ver solo una parte del clip y se edita sobre el monitor', async () => {
    await tab('Máscaras');
    await page.getByRole('button', { name: 'Añadir máscara' }).click();
    await page.getByRole('menuitem', { name: 'Rectángulo' }).click();
    await settle();
    assert.ok(isMagenta(await viewerPixel(0.5, 0.5)), 'dentro de la máscara se ve');
    assert.ok(isBlack(await viewerPixel(...corner)), 'fuera no');
    const width = () => page.evaluate(() => window.secondShot.actions.selectedClip().masks[0].shape.width);
    assert.equal(await width(), 0.5);
    const handle = await page.locator('.mask-handle[data-handle="corner"]').nth(2).boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + 60, handle.y + 40, { steps: 4 });
    await page.mouse.up();
    assert.ok(await width() > 0.55, `arrastrar una esquina la agranda, quedó en ${await width()}`);
    await page.getByLabel('Invertir').check();
    await settle();
    assert.ok(isBlack(await viewerPixel(0.5, 0.5)) && isMagenta(await viewerPixel(...corner)), 'invertida, se ve lo de fuera');
    await page.getByLabel('Invertir').uncheck();
    // Three steps back: the two clicks on Invertir and the whole drag.
    for (let i = 0; i < 3; i++) await page.evaluate(() => window.secondShot.store.undo());
    assert.equal(await width(), 0.5, 'el arrastre se deshace de una vez');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.secondShot.store.ui.maskId), null);
  });

  await step('un título se compone encima y su texto se escribe en el inspector', async () => {
    await page.evaluate(() => {
      const { actions } = window.secondShot;
      const clip = actions.addTitle();
      actions.changeClip(clip.id, (c) => ({ ...c, source: { ...c.source, style: { ...c.source.style, boxColor: '#00ff00', boxOpacity: 100, boxPadding: 60 } } }));
    });
    await settle();
    const box = await viewerPixel(...inBox);
    assert.ok(box[1] > 200 && box[0] < 80 && box[2] < 80, `la caja del título es verde, salió ${box}`);
    await tab('Texto');
    await page.getByLabel('Texto', { exact: true }).fill('Hola');
    assert.equal(await page.evaluate(() => window.secondShot.actions.selectedClip().source.content), 'Hola');
  });

  await step('una capa de ajuste y sus filtros cambian el color de lo que tiene debajo', async () => {
    adjustment = await page.evaluate(() => {
      const { actions, store } = window.secondShot;
      const clip = actions.addAdjustment();
      store.begin();
      actions.setProp(clip.id, 'saturation', -100);
      return clip.id;
    });
    await settle();
    assert.ok(isGrey(await viewerPixel(...inBox)) && isGrey(await viewerPixel(...inPicture)), `sin saturación todo es gris, salió ${await viewerPixel(...inPicture)}`);
    await page.evaluate((id) => {
      const { actions, store } = window.secondShot;
      store.begin();
      actions.setProp(id, 'saturation', 0);
    }, adjustment);
    await settle();
    assert.ok(isMagenta(await viewerPixel(...inPicture)), 'al quitar el ajuste vuelve el color');
    await page.evaluate((id) => window.secondShot.actions.changeClip(id, (c) => ({ ...c, filter: 'mono' })), adjustment);
    await settle();
    assert.ok(isGrey(await viewerPixel(...inPicture)), `el filtro blanco y negro quita el color, salió ${await viewerPixel(...inPicture)}`);
    await page.evaluate((id) => window.secondShot.actions.changeClip(id, (c) => ({ ...c, filter: 'sepia' })), adjustment);
    await settle();
    assert.ok(isSepia(await viewerPixel(...inPicture)), `el filtro sepia tiñe, salió ${await viewerPixel(...inPicture)}`);
  });

  await step('los subtítulos se leen de un .srt, se ven y se vuelven a escribir', async () => {
    const lit = async () => Math.max(...await viewerPixel(0.5, 0.88, 220, 70));
    assert.ok(await lit() < 30, 'antes no hay nada en la zona de subtítulos');
    await answerOpenDialog([srtIn]);
    await page.evaluate(() => window.secondShot.actions.importSrt());
    await page.waitForFunction(() => window.secondShot.store.sequence.tracks.some((t) => t.kind === 'subtitle'));
    const cues = await page.evaluate(() => {
      const { sequence } = window.secondShot.store;
      const track = sequence.tracks.find((t) => t.kind === 'subtitle');
      return sequence.clips.filter((c) => c.trackId === track.id).map((c) => [c.start, c.duration, c.source.content]);
    });
    assert.deepEqual(cues, [[0.5, 1.5, 'Hola'], [2.5, 1.5, 'Segunda línea']]);
    await settle();
    assert.ok(await lit() > 150, `el subtítulo se dibuja abajo, brillo ${await lit()}`);
    await answerSaveDialog(srtOut);
    await page.evaluate(() => window.secondShot.actions.exportSrt('salida.srt'));
    await page.waitForFunction(() => document.querySelectorAll('.toast').length > 0);
    await page.waitForTimeout(200);
    assert.match(readFileSync(srtOut, 'utf8'), /1\n00:00:00,500 --> 00:00:02,000\nHola\n\n2\n00:00:02,500 --> 00:00:04,000\nSegunda línea/);
  });

  await step('la selección se anida en una secuencia propia y la imagen no cambia', async () => {
    const before = [await viewerPixel(...inBox), await viewerPixel(...inPicture), await viewerPixel(...corner)];
    await page.evaluate(() => {
      const { store, actions } = window.secondShot;
      store.setUi({ selection: store.sequence.clips.map((c) => c.id) });
      actions.nestSelection();
    });
    await settle();
    const nested = await page.evaluate(() => {
      const { store } = window.secondShot;
      return { kinds: store.sequence.clips.map((c) => c.source.type), sequences: store.project.sequences.length };
    });
    assert.deepEqual(nested, { kinds: ['sequence'], sequences: 3 });
    const after = [await viewerPixel(...inBox), await viewerPixel(...inPicture), await viewerPixel(...corner)];
    for (const [i, colour] of before.entries()) {
      assert.ok(colour.every((v, c) => Math.abs(v - after[i][c]) < 10), `punto ${i}: antes ${colour}, anidado ${after[i]}`);
    }
    const host = await page.evaluate(() => window.secondShot.store.sequence.id);
    await page.locator('.clip-sequence').dblclick();
    assert.equal(await page.locator('.tl-tab').count(), 3, 'doble clic abre la secuencia anidada en otra pestaña');
    assert.equal((await state()).clips, 5);
    const refused = await page.evaluate((id) => window.secondShot.actions.addToTimeline({ type: 'sequence', sequenceId: id }), host);
    assert.equal(refused, null, 'una secuencia no puede contenerse a sí misma');
    await page.evaluate((id) => window.secondShot.store.openSequence(id), host);
  });

  await step('las cámaras agrupan archivos y el igualado propone su corrección', async () => {
    const main = await page.evaluate(() => {
      const { store } = window.secondShot;
      store.openSequence(store.project.sequences[0].id);
      return store.sequence.clips.filter((c) => c.source.type === 'asset').map((c) => c.id);
    });
    // The .insv file named its camera when it was imported; the sphere gets one by hand.
    assert.deepEqual(await page.evaluate(() => window.secondShot.store.project.cameras.map((c) => c.name)), ['Insta360']);
    await page.evaluate((clipId) => window.secondShot.store.setUi({ selection: [clipId] }), main[0]);
    await tab('Color');
    await page.getByLabel('Cámara', { exact: true }).selectOption('+');
    assert.equal(await page.evaluate(() => window.secondShot.store.project.cameras.length), 2);
    await page.evaluate(() => window.secondShot.store.setUi({ selection: [] }));
    await page.getByRole('button', { name: 'Igualar el color entre cámaras…' }).click();
    await page.getByRole('button', { name: 'Analizar' }).click();
    await page.getByRole('button', { name: 'Aplicar a las cámaras' }).click({ timeout: 30_000 });
    const cameras = await page.evaluate(() => window.secondShot.store.project.cameras);
    const changed = cameras.filter((c) => c.exposure !== 0 || c.contrast !== 0 || c.saturation !== 0 || c.temperature !== 0 || c.tint !== 0);
    assert.equal(changed.length, 1, `solo cambia la cámara que no es la referencia: ${JSON.stringify(cameras)}`);
  });

  await step('lo compuesto se guarda en el proyecto y vuelve tal cual', async () => {
    await page.waitForTimeout(1300);
    const saved = JSON.parse(readFileSync(projectPath, 'utf8'));
    assert.deepEqual([saved.version, saved.sequences.length, saved.cameras.length], [2, 3, 2]);
    await app.close();
    await launch();
    await allOnline(names.length + 1);
    await page.evaluate(() => {
      const { store, engine } = window.secondShot;
      store.openSequence(store.project.sequences[1].id);
      engine.seek(1);
    });
    await page.waitForTimeout(900);
    assert.ok(isSepia(await viewerPixel(...inPicture)), `tras reabrir sigue igual, salió ${await viewerPixel(...inPicture)}`);
    assert.ok(isBlack(await viewerPixel(...corner)));
  });

  await step('exporta la secuencia compuesta, con lo anidado y los subtítulos incrustados', async () => {
    await answerSaveDialog(composedPath);
    await menu('export');
    await page.getByRole('button', { name: 'Exportar MP4' }).click();
    await page.waitForFunction(() => document.querySelector('dialog')?.dataset.done === 'true', null, { timeout: 120_000 });
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', composedPath], { encoding: 'utf8' }));
    const video = probe.streams.find((s) => s.codec_type === 'video');
    // The still lasts 5 s; the title and the adjustment start at second 1 and last 5 more.
    assert.ok(Math.abs(Number(probe.format.duration) - 6) < 0.15, `dura ${probe.format.duration}`);
    const frame = execFileSync('ffmpeg', ['-loglevel', 'error', '-ss', '1', '-i', composedPath, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64e6 });
    const at = (fx, fy) => {
      const offset = (Math.round(fy * video.height) * video.width + Math.round(fx * video.width)) * 3;
      return [...frame.subarray(offset, offset + 3)];
    };
    assert.ok(isSepia(at(...inPicture)), `el vídeo lleva el filtro, salió ${at(...inPicture)}`);
    assert.ok(isBlack(at(...corner)), `y la máscara, salió ${at(...corner)}`);
    let brightest = 0;
    for (let x = 0.42; x < 0.58; x += 0.004) for (let y = 0.85; y < 0.91; y += 0.004) brightest = Math.max(brightest, ...at(x, y));
    assert.ok(brightest > 150, `y el subtítulo, brillo ${brightest}`);
    await page.getByRole('button', { name: 'Cerrar', exact: true }).click();
  });

  // ---------- Transcripción (complemento opcional) ----------
  await step('la transcripción dice cuánto pesa cada modelo antes de descargar nada', async () => {
    await page.evaluate(() => {
      const { store } = window.secondShot;
      store.openSequence(store.project.sequences[0].id);
    });
    await page.getByRole('button', { name: 'Subtítulos' }).click();
    await page.getByRole('menuitem', { name: /Transcribir/ }).click();
    await page.locator('.model-row').first().waitFor();
    assert.deepEqual(await page.locator('.model-size').allTextContents(), whisperModels.map((m) => `${Math.round(m.bytes / 1e6)} MB`));
    assert.deepEqual(await page.locator('.model-row .chip').allTextContents(), whisperModels.map(() => 'Sin descargar'));
    assert.deepEqual(modelRequests, [], 'abrir el diálogo no descarga nada');
  });

  await step('un modelo cuyo contenido no coincide con su huella publicada no se instala', async () => {
    await page.getByText('Rápido', { exact: true }).click();
    await page.getByRole('button', { name: /Descargar 66 MB y transcribir/ }).click();
    await page.locator('.export-status.is-error').waitFor();
    assert.match(await page.locator('.export-status').textContent(), /no coincide con la huella publicada/);
    assert.equal(modelRequests.length, 1, 'se detiene en el primer archivo que no cuadra');
    const leftovers = readdirSync(path.join(userData, 'plugins', 'whisper'), { recursive: true }).filter((f) => /\.(json|onnx|partial)$/.test(String(f)));
    assert.deepEqual(leftovers, []);
    assert.deepEqual(await page.locator('.model-row .chip').allTextContents(), whisperModels.map(() => 'Sin descargar'));
    await page.getByRole('button', { name: 'Cerrar', exact: true }).click();
  });

  // ---------- Agentes (MCP) ----------
  const agent = startAgent();
  const agentVideo = path.join(work, 'Agente.mp4');
  let agentSequence;

  await step('un agente se conecta y ve las mismas herramientas y el mismo proyecto que la app', async () => {
    const hello = await agent.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
    assert.equal(hello.result.serverInfo.name, 'second-shot');
    const { tools } = (await agent.rpc('tools/list')).result;
    const shipped = JSON.parse(readFileSync(path.join(root, 'electron', 'mcp', 'tools.json'), 'utf8'));
    assert.deepEqual(tools.map((t) => t.name), shipped.map((t) => t.name));
    const project = await agent.use('project_get');
    assert.equal(project.path, projectPath);
    assert.deepEqual(project.sequences.map((s) => s.name), await page.evaluate(() => window.secondShot.store.project.sequences.map((s) => s.name)));
  });

  await step('lo que monta el agente aparece en la app, clip a clip', async () => {
    agentSequence = await agent.use('sequence_add', { name: 'Del agente', width: 1280, height: 720, fps: 30 });
    const assets = await agent.use('asset_list');
    const sphere = assets.find((a) => a.projection !== 'flat' && a.kind === 'video');
    const clip = await agent.use('clip_add', { source: { type: 'asset', assetId: sphere.id }, duration: 2 });
    await agent.use('keyframe_add', { clipId: clip.id, prop: 'yaw', time: 0, value: -40 });
    await agent.use('keyframe_add', { clipId: clip.id, prop: 'yaw', time: 2, value: 40 });
    await agent.use('mask_add', { clipId: clip.id, shape: { type: 'ellipse', width: 0.8, height: 0.8 }, feather: 3 });
    const title = await agent.use('clip_add', { source: { type: 'title', text: 'Hecho por un agente', style: { size: 64 } }, start: 0, duration: 2 });
    await agent.use('clip_edit', { clipId: title.id, props: { y: -30 }, fadeIn: 0.2 });
    await agent.use('subtitle_add', { cues: [{ start: 0.2, end: 1.8, text: 'Sin tocar el ratón' }] });
    const refused = await agent.tool('clip_edit', { clipId: title.id, props: { opacity: 400 } });
    assert.match(refused.error, /above the maximum, 100/);

    const shown = await page.evaluate(() => {
      const { store } = window.secondShot;
      return {
        open: store.sequence.name,
        tabs: [...document.querySelectorAll('.tl-tab')].map((tab) => tab.textContent.trim()),
        clips: document.querySelectorAll('.tl-track .clip').length,
        yaw: store.sequence.clips[0].keyframes.yaw.map((k) => k.v),
        masks: store.sequence.clips[0].masks.length,
      };
    });
    assert.equal(shown.open, 'Del agente');
    assert.ok(shown.tabs.some((tab) => tab.includes('Del agente')), `pestañas: ${shown.tabs}`);
    assert.equal(shown.clips, 3);
    assert.deepEqual(shown.yaw, [-40, 40]);
    assert.equal(shown.masks, 1);
  });

  await step('cada orden del agente es un paso de deshacer para la persona', async () => {
    await page.keyboard.press('Meta+z');
    assert.equal((await agent.use('subtitle_list')).length, 0);
    await agent.use('project_redo');
    assert.equal((await agent.use('subtitle_list')).length, 1);
  });

  await step('el agente exporta la secuencia y no pisa archivos sin permiso', async () => {
    const done = await agent.use('video_export', { path: agentVideo, megabits: 2 });
    assert.equal(done.subtitles, true);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', agentVideo], { encoding: 'utf8' }));
    const video = probe.streams.find((s) => s.codec_type === 'video');
    assert.deepEqual([video.width, video.height], [1280, 720]);
    assert.ok(Math.abs(Number(probe.format.duration) - 2) < 0.15, `dura ${probe.format.duration}`);
    assert.match((await agent.tool('video_export', { path: agentVideo })).error, /already a file/);
  });

  await step('el inspector reparte los controles en pestañas, y cada una trae solo lo suyo', async () => {
    const sphere = await page.evaluate(() => {
      const { store, engine } = window.secondShot;
      const clip = store.sequence.clips.find((c) => c.source.type === 'asset');
      store.setUi({ selection: [clip.id] });
      engine.seek(0.5);
      return clip.id;
    });
    await settle();
    assert.deepEqual(await inspectorTabs().allTextContents(), ['Clip', 'Máscaras', 'Color', 'Sonido']);
    const legends = () => page.locator('.inspector-body legend').allTextContents();
    await tab('Clip');
    assert.deepEqual(await legends(), ['Fuente', 'Encuadre 360', 'Transformación', 'Tiempo']);
    await tab('Sonido');
    assert.deepEqual(await legends(), ['Sonido']);
    await tab('Color');
    assert.deepEqual(await legends(), ['Imagen final', 'Luz', 'Niveles', 'Color', 'Coloración y filtro', 'Cámara']);
    // The page stays in front when another clip, or none, is selected.
    await page.evaluate(() => window.secondShot.store.setUi({ selection: [] }));
    assert.equal(await inspectorTabs({ selected: true }).textContent(), 'Color');
    await page.evaluate((id) => window.secondShot.store.setUi({ selection: [id] }), sphere);
    assert.equal(await inspectorTabs({ selected: true }).textContent(), 'Color');
  });

  await step('los niveles se ajustan sobre el histograma de la imagen, y un deslizador mueve cada ajuste', async () => {
    const clipNow = () => page.evaluate(() => window.secondShot.actions.selectedClip());
    await page.waitForFunction(() => {
      const canvases = [...document.querySelectorAll('.scope-canvas')];
      const drawn = (canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((value) => value > 0);
      return canvases.length === 2 && canvases.every(drawn);
    });
    const sizes = await page.evaluate(() => {
      const { engine, actions } = window.secondShot;
      return [engine.probe().length, engine.probe(actions.selectedClip().id).length, engine.probe('nadie')];
    });
    assert.ok(sizes[0] > 0 && sizes[0] === sizes[1] && sizes[2] === null, `la sonda mide la imagen final y la del clip: ${sizes}`);

    await page.locator('.levels-actions').scrollIntoViewIfNeeded();
    const track = await page.locator('.levels-track').boundingBox();
    const black = await page.locator('.levels-handle-blacks').boundingBox();
    await page.mouse.move(black.x + black.width / 2, black.y + black.height / 2);
    await page.mouse.down();
    await page.mouse.move(track.x + track.width * 0.1, black.y + 5, { steps: 4 });
    await page.mouse.move(track.x + track.width * 0.25, black.y + 5, { steps: 4 });
    await page.mouse.up();
    assert.ok(Math.abs((await clipNow()).props.blacks - 25) < 1.5, `el punto negro queda donde se soltó: ${(await clipNow()).props.blacks}`);
    await page.locator('.levels-handle-gamma').focus();
    await page.keyboard.press('ArrowLeft');
    assert.ok((await clipNow()).props.gamma > 1, 'llevar los medios tonos hacia el negro aclara la imagen');
    await page.keyboard.press('Meta+z');
    await page.keyboard.press('Meta+z');
    assert.deepEqual([(await clipNow()).props.blacks, (await clipNow()).props.gamma], [0, 1], 'cada arrastre se deshace de una vez');

    await page.getByRole('button', { name: 'Automático' }).click();
    const auto = (await clipNow()).props;
    assert.ok(auto.blacks >= 0 && auto.whites >= 0 && auto.blacks + auto.whites <= 98, `niveles automáticos: ${auto.blacks} y ${auto.whites}`);
    if (auto.blacks + auto.whites > 0) await page.keyboard.press('Meta+z');

    await page.getByLabel('Exposición, deslizador').fill('1.5');
    assert.equal((await clipNow()).props.exposure, 1.5);
    await page.getByLabel('Exposición, deslizador').dblclick();
    assert.equal((await clipNow()).props.exposure, 0);
  });

  await step('un clip se pone a cámara rápida o lenta desde el inspector', async () => {
    const clipNow = () => page.evaluate(() => window.secondShot.actions.selectedClip());
    await tab('Clip');
    const before = await clipNow();
    await page.getByLabel('Velocidad', { exact: true }).fill('200');
    await page.keyboard.press('Tab');
    const fast = await clipNow();
    assert.equal(fast.speed, 2);
    assert.ok(Math.abs(fast.duration - before.duration / 2) < 1e-6, `dura la mitad: ${fast.duration}`);
    assert.equal(await page.locator(`.clip[data-clip="${fast.id}"] .clip-speed`).textContent(), '2×');
    assert.equal(await page.getByRole('button', { name: '2×', exact: true }).getAttribute('aria-pressed'), 'true');
    // Its keyframes stay on the same pictures: the one at the end of the clip is still at its end.
    const yaw = fast.keyframes.yaw.map((k) => k.t);
    assert.deepEqual(yaw, before.keyframes.yaw.map((k) => k.t));
    await page.getByRole('button', { name: '1×', exact: true }).click();
    const back = await clipNow();
    assert.deepEqual([back.speed, back.duration], [1, before.duration]);
  });

  await step('una secuencia larga se exporta sin atascarse en el sonido, y a doble velocidad suena una octava más aguda', async () => {
    const long = path.join(work, 'largo.mp4');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=160x90:r=5', '-f', 'lavfi', '-i', 'sine=f=440:r=48000',
      '-t', '240', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', long]);
    const sequence = await agent.use('sequence_add', { name: 'Larga', width: 320, height: 180, fps: 5 });
    const { added } = await agent.use('asset_add', { paths: [long] });
    const clip = await agent.use('clip_add', { source: { type: 'asset', assetId: added[0].id }, sequenceId: sequence.id });
    const fast = await agent.use('clip_edit', { clipId: clip.id, speed: 2 });
    assert.deepEqual([fast.speed, fast.end], [2, 120]);

    const out = path.join(work, 'Larga.mp4');
    const startedAt = Date.now();
    await agent.use('video_export', { path: out, sequenceId: sequence.id, megabits: 1 });
    const seconds = (Date.now() - startedAt) / 1000;
    assert.ok(seconds < 90, `dos minutos de secuencia se exportan en un rato razonable: ${seconds} s`);

    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', out], { encoding: 'utf8' }));
    for (const stream of probe.streams) assert.ok(Math.abs(Number(stream.duration) - 120) < 0.5, `${stream.codec_type} dura ${stream.duration}`);
    // The tone of the file is 440 Hz. Counting how often the wave crosses zero gives the pitch that came out.
    const heard = (from) => {
      const samples = new Int16Array(execFileSync('ffmpeg', ['-loglevel', 'error', '-ss', String(from), '-t', '1', '-i', out, '-ac', '1', '-ar', '48000', '-f', 's16le', '-'], { maxBuffer: 1 << 24 }).buffer);
      let crossings = 0;
      for (let i = 1; i < samples.length; i++) if ((samples[i - 1] < 0) !== (samples[i] < 0)) crossings++;
      return crossings / 2 / (samples.length / 48000);
    };
    // Second 9.5 to 10.5 straddles the join between two stretches of the mix.
    for (const from of [3, 9.5, 99.5]) assert.ok(Math.abs(heard(from) - 880) < 12, `en el segundo ${from} suena a ${heard(from)} Hz`);
    await agent.use('sequence_delete', { sequenceId: sequence.id });
    await agent.use('sequence_open', { sequenceId: agentSequence.id });
  });

  await step('Archivo explica cómo conectar un agente y permite cerrarle la puerta', async () => {
    await menu('agents');
    const command = await page.locator('dialog .copy-text').first().textContent();
    assert.match(command, /^claude mcp add second-shot -- node ".*second-shot-mcp\.mjs"$/);
    await page.getByRole('button', { name: 'Cerrar', exact: true }).click();

    await menu('agentsEnabled');
    await app.evaluate(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    assert.equal(existsSync(path.join(userData, 'mcp.json')), false);
    assert.match((await agent.tool('project_get')).error, /not reachable/);

    await menu('agentsEnabled');
    await app.evaluate(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    assert.equal((await agent.use('project_get')).path, projectPath);
    agent.close();
  });

  await step('la app dice su versión, mira qué hay publicado y avisa cuando hay una más nueva', async () => {
    const version = await app.evaluate(({ app: electronApp }) => electronApp.getVersion());
    const badge = page.locator('.topbar .version');
    const dialog = page.locator('dialog[open]');
    assert.equal(await badge.textContent(), version);
    await app.evaluate(({ shell }) => {
      globalThis.opened = [];
      shell.openExternal = async (url) => { globalThis.opened.push(url); };
    });

    await menu('updates');
    await dialog.locator('.export-status').filter({ hasText: 'Tienes la última versión.' }).waitFor();
    assert.deepEqual(await dialog.locator('.facts dd').allTextContents(), [version, `${version} · 181 MB`]);
    assert.equal(await dialog.getByRole('button', { name: /instalar|descargas/ }).count(), 0);
    await dialog.getByRole('button', { name: 'Ver novedades' }).click();
    const auto = dialog.getByRole('checkbox', { name: 'Buscar actualizaciones al abrir la app' });
    assert.equal(await auto.isChecked(), true);
    await auto.uncheck();
    await expectState((saved) => saved.updateChecks === false);
    await auto.check();
    await expectState((saved) => saved.updateChecks === true);
    await dialog.getByRole('button', { name: 'Cerrar', exact: true }).click();

    publishedVersion = '99.0.0';
    await badge.click();
    await dialog.locator('.export-status').filter({ hasText: 'Hay una versión nueva: la 99.0.0.' }).waitFor();
    assert.equal(await badge.textContent(), 'Actualizar a 99.0.0');
    if (!process.env.SECOND_SHOT_APP) {
      // Run from the source tree there is no installed app to replace: the way out is the downloads page.
      assert.match(await dialog.locator('.note-warn').textContent(), /versión de desarrollo/);
      await dialog.getByRole('button', { name: 'Abrir la página de descargas' }).click();
    }
    await dialog.getByRole('button', { name: 'Cerrar', exact: true }).click();
    const opened = await app.evaluate(() => globalThis.opened);
    assert.ok(opened.length >= 1 && opened.every((url) => url === 'https://github.com/Guillerming/second-shot/releases/latest'), `abrió ${opened}`);
    publishedVersion = null;
  });

  await step('Magic Edit pregunta, monta una secuencia por formato y todo se deshace de una vez', async () => {
    await menu('new');
    await page.waitForFunction(() => window.secondShot.projectFile.path === null && window.secondShot.store.project.assets.length === 0);
    const sphere = mediaPaths.find((file) => file.includes('esfera'));
    const phone = mediaPaths.find((file) => file.includes('vertical'));
    await answerOpenDialog([sphere, phone].map((file) => (existsSync(file) ? file : path.join(moved, path.basename(file)))));
    const magic = page.locator('dialog.magic');
    await page.getByRole('button', { name: 'Magic Edit', exact: true }).click();
    await magic.getByRole('radio', { name: /Claude Code/ }).check();
    // No speech model here: it says so and goes on in writing.
    await magic.getByRole('button', { name: 'Seguir sin él, escribiendo' }).click();
    await magic.locator('.magic-type').fill('Un paseo con música para Instagram');
    await magic.locator('.magic-type').press('Enter');
    await magic.getByRole('button', { name: 'Elegir archivos…' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.magic-tile canvas').length === 2);
    assert.equal((await state()).assets.length, 0, 'nada entra en el proyecto hasta el final');
    await magic.getByRole('button', { name: 'Seguir', exact: true }).click();
    await magic.getByRole('button', { name: 'Nada más' }).click();

    const offer = page.locator('.magic-offer');
    await offer.waitFor({ timeout: 60_000 });
    assert.match(await offer.textContent(), /Si te gusta el resultado, puedo exportarlo.*No puedo poner títulos/);
    const made = await page.evaluate(() => {
      const { store } = window.secondShot;
      return { open: store.sequence.name, sequences: store.project.sequences.slice(1).map((s) => ({ size: [s.width, s.height], clips: s.clips.map((c) => [c.duration, c.props.yaw, c.keyframes.yaw?.length ?? 0]) })) };
    });
    assert.equal(made.open, 'Prueba mágica · vertical');
    const clips = [[1.5, 90, 2], [1.5, 0, 0]];
    assert.deepEqual(made.sequences, [{ size: [1080, 1920], clips }, { size: [1080, 1080], clips }]);
    const asked = readFileSync(claudeLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.match(asked[0].text, /Un paseo con música/);
    assert.ok(asked.at(-1).planning && asked.at(-1).images >= 2, 'recibe imágenes de los dos clips');

    await menu('undo');
    await offer.waitFor({ state: 'detached' });
    const after = await page.evaluate(() => [window.secondShot.store.project.assets.length, window.secondShot.store.project.sequences.length]);
    assert.deepEqual(after, [0, 1]);
  });

  await step('un agente pide la misma edición y también es un solo paso de deshacer', async () => {
    const agent = startAgent();
    try {
      await agent.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
      const paths = mediaPaths.filter((file) => /esfera|vertical/.test(file)).map((file) => (existsSync(file) ? file : path.join(moved, path.basename(file))));
      const made = await agent.use('sequence_magic_edit', { paths, idea: 'Un paseo con música', shapes: ['horizontal'] });
      assert.deepEqual(made.sequences.map((s) => [s.width, s.height]), [[1920, 1080]]);
      assert.equal(made.notDone, 'No puedo poner títulos.');
      await agent.use('project_undo');
      assert.equal((await state()).assets.length, 0);
    } finally {
      await agent.close();
    }
  });

  await step('las dos API guardan claves independientes y Magic Edit respeta la selección en la interfaz y por MCP', async () => {
    // Real Electron, keychain, IPC and MCP. Only the two remote APIs are replaced.
    await app.evaluate(() => {
      const original = globalThis.fetch;
      globalThis.providers = [];
      globalThis.fetch = async (url, options) => {
        if (!/^https:\/\/api\.(openai|anthropic)\.com\//.test(url)) return original(url, options);
        const openai = url.includes('openai');
        if (openai ? options.headers.Authorization !== 'Bearer sk-proj-e2e' : options.headers['x-api-key'] !== 'sk-ant-e2e') return Response.json({}, { status: 401 });
        if (url.includes('/models')) return Response.json({ data: [{ id: 'gpt-6-luna' }, { id: 'gpt-6.2-sol' }] });
        const body = JSON.parse(options.body);
        const parts = openai ? body.input[0].content : body.messages[0].content;
        const planning = parts.some((p) => p.type === (openai ? 'input_image' : 'image'));
        globalThis.providers.push([openai ? 'openai' : 'claude', planning]);
        const text = JSON.stringify(planning
          ? { name: 'Desde la API', pieces: [{ clip: 0, type: 'shot', from: 0, to: 0, seconds: 1.5 }], soundtrackClip: -1, missing: '' }
          : { kind: 'montage', shapes: ['vertical'], knowsPurpose: true, maxSeconds: 0, subtitles: false, question: '' });
        return Response.json(openai
          ? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] }
          : { stop_reason: 'end_turn', content: [{ type: 'text', text }] });
      };
    });
    const agent = startAgent();
    try {
      await agent.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
      await agent.use('magic_settings_open');
      const magic = page.locator('dialog.magic');
      for (const [provider, key, file] of [['Anthropic', 'sk-ant-e2e', 'claude'], ['OpenAI', 'sk-proj-e2e', 'openai']]) {
        const row = magic.locator('.magic-way').filter({ hasText: provider });
        await row.locator('input[type=password]').fill(key);
        await row.getByText('Guardar y activar').click();
        await row.getByText('Activa', { exact: true }).waitFor();
        assert.equal(await magic.locator('input:checked').count(), 1);
        assert.ok(!readFileSync(path.join(userData, file + '-api-key')).includes(key));
        assert.ok(!readFileSync(path.join(userData, 'state.json')).includes(key));
      }
      const paths = [mediaPaths.find((file) => file.includes('vertical'))].map((file) => existsSync(file) ? file : path.join(moved, path.basename(file)));
      await answerOpenDialog(paths);
      await magic.getByRole('button', { name: 'Seguir sin él, escribiendo' }).click();
      await magic.locator('.magic-type').fill('Un vídeo para Instagram');
      await magic.locator('.magic-type').press('Enter');
      await magic.getByRole('button', { name: 'Elegir archivos…' }).click();
      await magic.locator('.magic-tile canvas').waitFor();
      await magic.getByRole('button', { name: 'Seguir', exact: true }).click();
      await magic.getByRole('button', { name: 'Nada más' }).click();
      await page.locator('.magic-offer').waitFor();
      await magic.waitFor({ state: 'detached' });
      await agent.use('project_undo');
      await answerQuestion('Cancelar');
      assert.equal((await agent.tool('magic_settings_edit', { connection: 'claude' })).ok, false);
      const settings = await agent.use('magic_settings_get');
      assert.equal(settings.selected, 'openai');
      assert.doesNotMatch(JSON.stringify(settings), /sk-/);
      for (const id of ['openai', 'claude']) {
        await answerQuestion('Cambiar conexión');
        assert.equal((await agent.use('magic_settings_edit', { connection: id })).selected, id);
        const made = await agent.use('sequence_magic_edit', { paths, idea: 'Un vídeo para Instagram' });
        assert.equal(made.sequences.length, 1);
        await agent.use('project_undo');
      }
      assert.deepEqual(await app.evaluate(() => globalThis.providers), ['openai', 'openai', 'claude'].flatMap((id) => [[id, false], [id, true]]));
      await menu('magicSettings');
      await magic.locator('.magic-way.is-chosen').getByText('Quitar la clave').click();
      await magic.getByLabel('Clave de API de Anthropic').waitFor();
      assert.equal((await agent.use('magic_settings_get')).selected, null);
      assert.equal((await agent.tool('sequence_magic_edit', { paths, idea: 'Un vídeo' })).ok, false);
      await page.keyboard.press('Escape');
      await magic.waitFor({ state: 'detached' });
    } finally {
      await agent.close();
    }
  });

  await step('cerrar Magic Edit a medias no deja nada', async () => {
    await page.getByRole('button', { name: 'Magic Edit', exact: true }).click();
    await page.locator('.magic-setup').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('dialog.magic').waitFor({ state: 'detached' });
    assert.equal((await state()).assets.length, 0);
  });

  assert.deepEqual(errors, [], 'la consola no tiene errores');
  assert.deepEqual(readdirSync(work).filter((f) => /\.(partial|tmp|closing)$/.test(f)), []);
  console.log('Todo en orden.');
} finally {
  await app?.close().catch(() => {});
  modelHost.close();
  rmSync(work, { recursive: true, force: true });
}
