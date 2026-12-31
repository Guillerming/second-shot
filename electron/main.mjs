import { app, BrowserWindow, dialog, ipcMain, Menu, powerSaveBlocker, safeStorage, session, shell, systemPreferences, utilityProcess } from 'electron';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerMagic } from './magic/index.mjs';
import { createMcpBridge } from './mcp/server.mjs';
import { registerUpdates } from './update/index.mjs';
import { registerWhisper } from './whisper/index.mjs';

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
  window.on('closed', () => {
    window = null;
    dropAgentRequests();
  });
  // A page that is loading (again) has lost whatever requests it was working on.
  window.webContents.on('did-start-loading', dropAgentRequests);
  window.webContents.on('render-process-gone', dropAgentRequests);
  if (devUrl) void window.loadURL(devUrl);
  else void window.loadFile(path.join(appRoot, 'dist', 'index.html'));
}

const send = (command, payload) => window?.webContents.send('command', command, payload);
const item = (label, command, accelerator) => ({ id: command, label, accelerator, click: () => send(command) });

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: 'about', label: 'Acerca de Second Shot' },
        item('Buscar actualizaciones…', 'updates'),
        { type: 'separator' },
        { role: 'services', label: 'Servicios' },
        { type: 'separator' },
        { role: 'hide', label: 'Ocultar Second Shot' },
        { role: 'hideOthers', label: 'Ocultar otros' },
        { role: 'unhide', label: 'Mostrar todo' },
        { type: 'separator' },
        { role: 'quit', label: 'Salir de Second Shot' },
      ],
    },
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
        item('Magic Edit…', 'magic', 'Shift+CmdOrCtrl+M'),
        item('Ajustes de Magic Edit…', 'magicSettings'),
        { type: 'separator' },
        item('Conectar un agente (MCP)…', 'agents'),
        {
          id: 'agentsEnabled',
          type: 'checkbox',
          label: 'Permitir el control por agentes',
          checked: agentsEnabled(),
          click: (menuItem) => void setAgentsEnabled(menuItem.checked),
        },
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

// ---------- Agents (MCP) ----------
/** Requests handed to the window and not answered yet. */
const agentRequests = new Map();
let nextAgentRequest = 1;
/** Whether the page has said it is listening. */
let windowListens = false;

function dropAgentRequests() {
  windowListens = false;
  for (const resolve of agentRequests.values()) resolve({ ok: false, error: 'Second Shot was closed or reloaded before it answered.' });
  agentRequests.clear();
}

function askWindow(request) {
  if (!window || !windowListens) return Promise.resolve({ ok: false, error: 'Second Shot is still starting. Try again in a moment.' });
  return new Promise((resolve) => {
    const id = nextAgentRequest++;
    agentRequests.set(id, resolve);
    window.webContents.send('agents:request', id, request);
  });
}

const mcp = createMcpBridge({ userData: app.getPath('userData'), version: app.getVersion(), forward: askWindow });
// On unless the user turned it off: only programs of this user on this machine can get in.
const agentsEnabled = () => readState().agents !== false;
const proxyPath = () => (app.isPackaged
  ? path.join(process.resourcesPath, 'mcp', 'second-shot-mcp.mjs')
  : path.join(appRoot, 'bin', 'second-shot-mcp.mjs'));

async function setAgentsEnabled(on) {
  writeState({ agents: on });
  try {
    await (on ? mcp.start() : mcp.stop());
  } catch (error) {
    console.error(error);
  }
}

ipcMain.on('agents:ready', () => { windowListens = true; });
ipcMain.on('agents:response', (_event, id, outcome) => {
  agentRequests.get(id)?.(outcome);
  agentRequests.delete(id);
});
ipcMain.handle('agents:info', () => ({ enabled: mcp.running, proxyPath: proxyPath() }));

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
    version: app.getVersion(),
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

// Asked for the first time the user talks to the app, never before.
ipcMain.handle('microphone:allow', () => systemPreferences.askForMediaAccess('microphone'));
registerMagic({ app, ipcMain, safeStorage, debug, readState, writeState });
registerWhisper({ app, ipcMain, utilityProcess, debug, send: (channel, payload) => window?.webContents.send(channel, payload) });
registerUpdates({ app, ipcMain, shell, debug, readState, writeState, send: (channel, payload) => window?.webContents.send(channel, payload) });

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (window) send('openPath', filePath);
  else pendingProject = filePath;
});
app.on('window-all-closed', () => app.quit());
// The file that tells agents how to get in goes away with the app.
let leaving = false;
app.on('will-quit', (event) => {
  if (leaving || !mcp.running) return;
  event.preventDefault();
  leaving = true;
  void mcp.stop().finally(() => app.quit());
});
app.whenReady().then(async () => {
  // The system's «Acerca de» window: a development run would otherwise show Electron's own version.
  app.setAboutPanelOptions({ applicationName: 'Second Shot', applicationVersion: app.getVersion(), version: '', copyright: 'Guillerming' });
  // The page only shows the app itself, and even so it gets the microphone and nothing else that records.
  session.defaultSession.setPermissionRequestHandler((_contents, permission, grant, details) => {
    grant(permission === 'media' ? !details.mediaTypes?.includes('video') : ['clipboard-sanitized-write', 'fullscreen'].includes(permission));
  });
  buildMenu();
  if (agentsEnabled()) await mcp.start().catch((error) => console.error(error));
  createWindow();
});
