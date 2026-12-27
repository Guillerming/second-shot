import { FILTERS, bakeLut, parseCube, type LutData } from '../core/color';
import type { Project } from '../core/types';
import { native } from '../platform/native';

type Loaded = LutData | 'loading' | 'failed';

/** Colour tables by id: the looks that ship with the app, baked on first use, and the .cube files of the project. */
export class LutLibrary {
  private baked = new Map<string, LutData>();
  private files = new Map<string, Loaded>();
  private pending = new Map<string, Promise<void>>();
  private listeners = new Set<() => void>();

  onChange(listener: () => void): void { this.listeners.add(listener); }

  /** The table for a filter or LUT id, or null while its file loads (or when it cannot be read). */
  get(project: Project, id: string | null): LutData | null {
    if (!id) return null;
    const filter = FILTERS.find((f) => f.id === id);
    if (filter) {
      if (!this.baked.has(id)) this.baked.set(id, bakeLut(filter.apply));
      return this.baked.get(id)!;
    }
    const lut = project.luts.find((l) => l.id === id);
    if (!lut) return null;
    const loaded = this.files.get(lut.path);
    if (loaded === undefined) void this.load(lut.path);
    return typeof loaded === 'object' ? loaded : null;
  }

  /** Whether the file of a project LUT could not be read. */
  failed(path: string): boolean { return this.files.get(path) === 'failed'; }

  /** Resolves once every table the project uses has been read (the export waits for this). */
  async ready(project: Project): Promise<void> {
    await Promise.all(project.luts.map((lut) => this.load(lut.path)));
  }

  /** Reads and checks a .cube file. Throws what is wrong with it. */
  async read(path: string): Promise<LutData> {
    const data = parseCube(await native.readText(path));
    this.files.set(path, data);
    return data;
  }

  private load(path: string): Promise<void> {
    if (typeof this.files.get(path) === 'object') return Promise.resolve();
    const running = this.pending.get(path);
    if (running) return running;
    this.files.set(path, 'loading');
    const promise = this.read(path)
      .then(() => undefined, (error) => {
        this.files.set(path, 'failed');
        console.error(`No pude leer la tabla de color ${path}`, error);
      })
      .finally(() => {
        this.pending.delete(path);
        for (const listener of this.listeners) listener();
      });
    this.pending.set(path, promise);
    return promise;
  }
}
