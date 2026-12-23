import type { Project } from '../core/types';

const DB_NAME = 'second-shot';
const STORE = 'kv';
const PROJECT_KEY = 'project';
const handleKey = (assetId: string) => `handle:${assetId}`;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = action(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export const saveProject = (project: Project): Promise<unknown> => run('readwrite', (s) => s.put(project, PROJECT_KEY));

export async function loadProject(): Promise<Project | null> {
  const saved = await run<Project | undefined>('readonly', (s) => s.get(PROJECT_KEY));
  return saved && saved.version === 1 && Array.isArray(saved.clips) ? saved : null;
}

/** Remembers where an asset's file lives so the project can reopen it later. */
export const saveHandle = (assetId: string, handle: FileSystemFileHandle): Promise<unknown> =>
  run('readwrite', (s) => s.put(handle, handleKey(assetId)));

export const loadHandle = (assetId: string): Promise<FileSystemFileHandle | undefined> =>
  run('readonly', (s) => s.get(handleKey(assetId)));

export const deleteHandle = (assetId: string): Promise<unknown> => run('readwrite', (s) => s.delete(handleKey(assetId)));
