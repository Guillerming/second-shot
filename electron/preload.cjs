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
