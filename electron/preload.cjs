// Bridge between the page and the machine. Runs with Node access, isolated from page scripts.
// Disk reads and writes happen right here, in the page's own process, so a video frame's
// bytes never take a round trip through the main process.
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');

const info = ipcRenderer.sendSync('app:info');
/** Open read handles by path, kept for the life of the window. @type {Map<string, Promise<fsp.FileHandle>>} */
const readers = new Map();
/** Files being written. @type {Map<number, { handle: fsp.FileHandle, target: string, partial: string }>} */
const writers = new Map();
let nextWriter = 1;

function reader(path) {
  let handle = readers.get(path);
  if (!handle) {
    handle = fsp.open(path, 'r');
    readers.set(path, handle);
    handle.catch(() => readers.delete(path));
  }
  return handle;
}

contextBridge.exposeInMainWorld('native', {
  debug: info.debug,
  version: info.version,
  recoveryPath: info.recoveryPath,

  pathForFile: (file) => webUtils.getPathForFile(file),
  openDialog: (options) => ipcRenderer.invoke('dialog:open', options),
  saveDialog: (options) => ipcRenderer.invoke('dialog:save', options),
  ask: (options) => ipcRenderer.invoke('dialog:ask', options),
  takePendingProject: () => ipcRenderer.invoke('project:takePending'),
  getState: () => ipcRenderer.invoke('state:get'),
  setState: (patch) => ipcRenderer.invoke('state:set', patch),
  listSamples: () => ipcRenderer.invoke('samples:list'),
  reveal: (path) => ipcRenderer.invoke('shell:reveal', path),
  setDocument: (title, path) => ipcRenderer.send('window:document', title, path),
  blockSleep: (on) => ipcRenderer.send('power:block', on),
  onCommand: (listener) => { ipcRenderer.on('command', (_event, command, payload) => listener(command, payload)); },

  agents: {
    /** Whether agents are let in, and what to tell one so it can connect. */
    info: () => ipcRenderer.invoke('agents:info'),
    /** Requests from agents, each with the id to answer it by. Saying so tells the main process the window is ready for them. */
    onRequest: (listener) => {
      ipcRenderer.on('agents:request', (_event, id, request) => listener(id, request));
      ipcRenderer.send('agents:ready');
    },
    respond: (id, outcome) => ipcRenderer.send('agents:response', id, outcome),
  },

  whisper: {
    list: () => ipcRenderer.invoke('whisper:list'),
    install: (id) => ipcRenderer.invoke('whisper:install', id),
    uninstall: (id) => ipcRenderer.invoke('whisper:uninstall', id),
    scratch: () => ipcRenderer.invoke('whisper:scratch'),
    discard: (pcmPath) => ipcRenderer.invoke('whisper:discard', pcmPath),
    transcribe: (request) => ipcRenderer.invoke('whisper:transcribe', request),
    cancel: (answer) => ipcRenderer.invoke('whisper:cancel', answer),
    /** One listener at a time: the dialog that is open. Null stops listening. */
    onProgress: (listener) => {
      ipcRenderer.removeAllListeners('whisper:progress');
      if (listener) ipcRenderer.on('whisper:progress', (_event, payload) => listener(payload));
    },
  },

  magic: {
    status: () => ipcRenderer.invoke('magic:status'),
    use: (way) => ipcRenderer.invoke('magic:use', way),
    setKey: (id, key) => ipcRenderer.invoke('magic:setKey', id, key),
    removeKey: (id) => ipcRenderer.invoke('magic:removeKey', id),
    ask: (request, id, question) => ipcRenderer.invoke('magic:ask', request, id, question),
    cancel: (id) => ipcRenderer.invoke('magic:cancel', id),
  },

  /** Asks the system for the microphone. Resolves to whether the app may listen. */
  allowMicrophone: () => ipcRenderer.invoke('microphone:allow'),

  updates: {
    status: () => ipcRenderer.invoke('updates:status'),
    setAuto: (on) => ipcRenderer.invoke('updates:setAuto', on),
    check: () => ipcRenderer.invoke('updates:check'),
    install: () => ipcRenderer.invoke('updates:install'),
    cancel: () => ipcRenderer.invoke('updates:cancel'),
    openReleases: () => ipcRenderer.invoke('updates:openReleases'),
    /** One listener at a time: the dialog that is open. Null stops listening. */
    onProgress: (listener) => {
      ipcRenderer.removeAllListeners('updates:progress');
      if (listener) ipcRenderer.on('updates:progress', (_event, payload) => listener(payload));
    },
  },

  /** Size in bytes, or null when the file is missing or unreadable. */
  fileSize: async (path) => {
    try {
      return (await fsp.stat(path)).size;
    } catch {
      return null;
    }
  },
  read: async (path, start, end) => {
    const bytes = new Uint8Array(end - start);
    const handle = await reader(path);
    // One call may return fewer bytes than asked for; zeros in their place would decode as garbage.
    for (let filled = 0; filled < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, start + filled);
      if (bytesRead === 0) throw new Error(`El archivo se acaba antes de lo esperado: ${path}`);
      filled += bytesRead;
    }
    return bytes;
  },
  release: async (path) => {
    const handle = readers.get(path);
    readers.delete(path);
    await (await handle)?.close();
  },

  readText: (path) => fsp.readFile(path, 'utf8'),
  /** Writes through a temporary file so a crash mid-write never leaves half a project. */
  writeText: async (path, text) => {
    await fsp.writeFile(`${path}.tmp`, text);
    await fsp.rename(`${path}.tmp`, path);
  },
  /** Same guarantee, without waiting: for the moment the window closes. */
  writeTextSync: (path, text) => {
    fs.writeFileSync(`${path}.closing`, text);
    fs.renameSync(`${path}.closing`, path);
  },

  /** Starts writing `path`. Bytes go to a `.partial` neighbour until the writer is committed. */
  openWriter: async (path) => {
    const partial = `${path}.partial`;
    const id = nextWriter++;
    writers.set(id, { handle: await fsp.open(partial, 'w'), target: path, partial });
    return id;
  },
  write: async (id, bytes, position) => {
    await writers.get(id).handle.write(bytes, 0, bytes.length, position);
  },
  /** Commit replaces the target file; otherwise the partial file is thrown away and the target is untouched. */
  closeWriter: async (id, commit) => {
    const writer = writers.get(id);
    if (!writer) return;
    writers.delete(id);
    await writer.handle.close();
    try {
      if (commit) await fsp.rename(writer.partial, writer.target);
    } finally {
      // Gone after a successful rename; otherwise this is what removes the leftover.
      await fsp.rm(writer.partial, { force: true });
    }
  },
});
