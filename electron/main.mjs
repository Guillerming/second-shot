import { app, BrowserWindow, dialog, ipcMain, Menu, powerSaveBlocker, shell } from 'electron';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const devUrl = process.env.SECOND_SHOT_DEV_URL;
const debug = Boolean(devUrl) || process.env.SECOND_SHOT_DEBUG === '1';
const PROJECT_EXTENSION = 'secondshot';

// Tests point this at a throwaway folder so they never touch the real settings.
if (process.env.SECOND_SHOT_USER_DATA) app.setPath('userData', process.env.SECOND_SHOT_USER_DATA);
app.setName('Second Shot');

const statePath = () => path.join(app.getPath('userData'), 'state.json');
/** @type {BrowserWindow | null} */
let window = null;
/** A project the system asked us to open (double click on a file) before the window existed. */
let pendingProject = process.argv.find((arg) => arg.endsWith(`.${PROJECT_EXTENSION}`)) ?? null;
let sleepBlocker = null;

function readState() {
  try {
    return JSON.parse(readFileSync(statePath(), 'utf8'));
  } catch {
    return {};
  }
}

function writeState(patch) {
  mkdirSync(path.dirname(statePath()), { recursive: true });
  writeFileSync(statePath(), JSON.stringify({ ...readState(), ...patch }, null, 2));
}

function createWindow() {
  window = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#171310',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: {
      preload: path.join(appRoot, 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload reads and writes media with Node's fs, which the sandbox would forbid.
      sandbox: false,
      // Exports must keep their pace while the window is hidden.
      backgroundThrottling: false,
    },
  });
  // The window only ever shows the app itself: no navigation, no popups.
  window.webContents.on('will-navigate', (event, url) => {
    // Reloading the app itself is fine (the dev server does it); going anywhere else is not.
    if (url !== window?.webContents.getURL()) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.on('closed', () => { window = null; });
  if (devUrl) void window.loadURL(devUrl);
  else void window.loadFile(path.join(appRoot, 'dist', 'index.html'));
}

const send = (command, payload) => window?.webContents.send('command', command, payload);
const item = (label, command, accelerator) => ({ id: command, label, accelerator, click: () => send(command) });

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    {
      label: 'Archivo',
      submenu: [
        item('Nuevo proyecto', 'new', 'CmdOrCtrl+N'),
        item('Abrir…', 'open', 'CmdOrCtrl+O'),
        { type: 'separator' },
        item('Guardar', 'save', 'CmdOrCtrl+S'),
        item('Guardar como…', 'saveAs', 'Shift+CmdOrCtrl+S'),
        { type: 'separator' },
        item('Importar medios…', 'import', 'CmdOrCtrl+I'),
        item('Exportar…', 'export', 'CmdOrCtrl+E'),
      ],
    },
    {
      label: 'Edición',
      submenu: [
        // The page decides where these land: the timeline's history, or the text field being typed in.
        item('Deshacer', 'undo', 'CmdOrCtrl+Z'),
        item('Rehacer', 'redo', 'Shift+CmdOrCtrl+Z'),
        { type: 'separator' },
        { role: 'cut', label: 'Cortar texto' },
        { role: 'copy', label: 'Copiar' },
        { role: 'paste', label: 'Pegar' },
        { role: 'selectAll', label: 'Seleccionar todo' },
      ],
    },
    {
      label: 'Ver',
      submenu: [
        { role: 'togglefullscreen', label: 'Pantalla completa' },
        ...(debug ? [{ role: 'reload' }, { role: 'toggleDevTools' }] : []),
      ],
    },
    { role: 'windowMenu' },
  ]));
}

function listSamples() {
  const folder = path.join(appRoot, 'public', 'samples');
  const manifest = path.join(folder, 'manifest.json');
  if (app.isPackaged || !existsSync(manifest)) return [];
  const present = new Set(readdirSync(folder));
  return JSON.parse(readFileSync(manifest, 'utf8')).filter((name) => present.has(name)).map((name) => path.join(folder, name));
}

ipcMain.on('app:info', (event) => {
  event.returnValue = {
    debug,
    recoveryPath: path.join(app.getPath('userData'), `autosave.${PROJECT_EXTENSION}`),
  };
});
// Handed over once: reloading the window must not reopen a file the user has since left.
ipcMain.handle('project:takePending', () => {
  const taken = pendingProject;
  pendingProject = null;
  return taken;
});
ipcMain.handle('dialog:open', async (_event, options) => {
  const result = await dialog.showOpenDialog(window, {
    title: options.title,
    filters: options.filters,
    properties: ['openFile', ...(options.multiple ? ['multiSelections'] : [])],
  });
  return result.canceled ? [] : result.filePaths;
});
ipcMain.handle('dialog:save', async (_event, options) => {
  const result = await dialog.showSaveDialog(window, { title: options.title, defaultPath: options.defaultPath, filters: options.filters });
  return result.canceled ? null : result.filePath;
});
ipcMain.handle('dialog:ask', async (_event, options) => {
  const result = await dialog.showMessageBox(window, {
    type: 'warning',
    message: options.message,
    detail: options.detail,
    buttons: options.buttons,
    defaultId: 0,
    cancelId: options.cancelIndex,
  });
  return result.response;
});
ipcMain.handle('state:get', () => readState());
ipcMain.handle('state:set', (_event, patch) => writeState(patch));
ipcMain.handle('samples:list', () => listSamples());
ipcMain.handle('shell:reveal', (_event, target) => shell.showItemInFolder(target));
ipcMain.on('window:document', (_event, title, filePath) => {
  if (!window) return;
  window.setTitle(title);
  window.setRepresentedFilename(filePath ?? '');
});
ipcMain.on('power:block', (_event, on) => {
  if (on && sleepBlocker === null) sleepBlocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!on && sleepBlocker !== null) {
    powerSaveBlocker.stop(sleepBlocker);
    sleepBlocker = null;
  }
});

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (window) send('openPath', filePath);
  else pendingProject = filePath;
});
app.on('window-all-closed', () => app.quit());
app.whenReady().then(() => {
  buildMenu();
  createWindow();
});
