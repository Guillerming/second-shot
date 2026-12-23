import { createProject } from '../core/project';
import type { Store } from '../core/store';
import type { Project } from '../core/types';
import { baseName, native, withoutExtension, type FileFilter } from './native';

export const PROJECT_EXTENSION = 'secondshot';
const PROJECT_FILTER: FileFilter[] = [{ name: 'Proyecto de Second Shot', extensions: [PROJECT_EXTENSION] }];
const AUTOSAVE_DELAY_MS = 800;
const UNSAVED_BUTTONS = ['Guardar…', 'Cancelar', 'No guardar'];

export class ProjectFileError extends Error {}

/** Checks the shape of a parsed project file. Throws a readable error when it is not one. */
export function parseProject(text: string): Project {
  let data: Partial<Project>;
  try {
    data = JSON.parse(text) as Partial<Project>;
  } catch {
    throw new ProjectFileError('El archivo no es un proyecto de Second Shot.');
  }
  if (data.version !== 1 || !Array.isArray(data.clips) || !Array.isArray(data.tracks) || !Array.isArray(data.assets) || !data.sequence) {
    throw new ProjectFileError('El archivo no es un proyecto de Second Shot o es de una versión que no conozco.');
  }
  return data as Project;
}

/**
 * The project as a file on disk. Every change is written a moment later: to the project's
 * own file once it has one, and to a recovery file in the app's data folder before that.
 * The recovery file only ever holds the untitled project, so nothing replaces that project
 * without asking first.
 */
export class ProjectFile {
  /** Null while the project has never been saved. */
  path: string | null = null;

  private written: Project;
  private timer = 0;
  /** Writes run one after another: two at once would fight over the same temporary file. */
  private queue: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>();
  private renamed = new Set<() => void>();

  constructor(private readonly store: Store, private readonly onError: (message: string) => void) {
    this.written = store.project;
    store.subscribe(() => {
      if (store.project === this.written) return;
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.flush(), AUTOSAVE_DELAY_MS);
    });
    // Closing the window must not lose the last second of work.
    window.addEventListener('beforeunload', () => this.flushSync());
  }

  /** What to call the project: its file name once saved, the name it was created with before that. */
  get name(): string {
    return this.path ? withoutExtension(baseName(this.path)) : this.store.project.name;
  }

  /** Fires when the project is replaced by another one (new, open). */
  onReplace(listener: () => void): void { this.listeners.add(listener); }

  /** Fires when the project gets a file of its own or moves to another one. */
  onRename(listener: () => void): void { this.renamed.add(listener); }

  /** At launch: back to where the last session ended, then the file the system asked for, if any. */
  async restore(): Promise<void> {
    const pending = await native.takePendingProject();
    const { lastProject } = await native.getState();
    if (!lastProject) await this.loadRecovery();
    else if ((await native.fileSize(lastProject)) === null) this.onError(`No encuentro el último proyecto, «${baseName(lastProject)}».`);
    else await this.load(lastProject);
    if (pending && pending !== this.path) await this.open(pending);
  }

  async open(path?: string): Promise<void> {
    const target = path ?? (await native.openDialog({ title: 'Abrir proyecto', filters: PROJECT_FILTER }))[0];
    if (!target || !(await this.settle())) return;
    await this.load(target);
  }

  async create(): Promise<void> {
    if (!(await this.settle())) return;
    this.replace(createProject(), null);
    await native.setState({ lastProject: null });
    await this.flush(true);
  }

  /** Saves to the project's file, asking where the first time. */
  async save(): Promise<void> {
    if (this.path) await this.flush(true);
    else await this.saveAs();
  }

  /** Returns whether the project ended up saved in a file (false: cancelled, or the write failed). */
  async saveAs(path?: string): Promise<boolean> {
    const target = path ?? await native.saveDialog({
      title: 'Guardar proyecto',
      defaultPath: `${this.name}.${PROJECT_EXTENSION}`,
      filters: PROJECT_FILTER,
    });
    // The new file becomes the project's home only once it really holds the project.
    if (!target || !(await this.writeTo(target))) return false;
    this.path = target;
    await native.setState({ lastProject: target });
    for (const listener of this.renamed) listener();
    return true;
  }

  /**
   * Makes it safe to let go of the current project. A saved one gets its last changes
   * written; an untitled one with content is the user's call. False means: stay put.
   */
  private async settle(): Promise<boolean> {
    if (this.path) return this.flush();
    const { assets, clips } = this.store.project;
    if (assets.length === 0 && clips.length === 0) return true;
    const answer = await native.ask({
      message: 'Este proyecto todavía no está guardado.',
      detail: 'Si no lo guardas ahora, se pierde.',
      buttons: UNSAVED_BUTTONS,
      cancelIndex: UNSAVED_BUTTONS.indexOf('Cancelar'),
    });
    if (UNSAVED_BUTTONS[answer] === 'Guardar…') return this.saveAs();
    return UNSAVED_BUTTONS[answer] === 'No guardar';
  }

  /** Reads the project at `path` and makes it the current one. False (with a message) when it cannot. */
  private async load(path: string): Promise<boolean> {
    try {
      this.replace(parseProject(await native.readText(path)), path);
    } catch (error) {
      // A file that is not a project is the user's slip, not a fault worth logging.
      if (!(error instanceof ProjectFileError)) console.error(error);
      this.onError(error instanceof ProjectFileError ? error.message : `No pude abrir «${baseName(path)}».`);
      return false;
    }
    await native.setState({ lastProject: path });
    return true;
  }

  /** Brings back the untitled project of the last session, if there was one. */
  private async loadRecovery(): Promise<void> {
    if ((await native.fileSize(native.recoveryPath)) === null) return;
    try {
      this.replace(parseProject(await native.readText(native.recoveryPath)), null);
    } catch (error) {
      console.error(error);
    }
  }

  private replace(project: Project, path: string | null): void {
    clearTimeout(this.timer);
    this.path = path;
    this.written = project;
    this.store.load(project);
    for (const listener of this.listeners) listener();
  }

  /** Writes pending changes now (`force`: even when there are none). Resolves to whether disk is up to date. */
  private flush(force = false): Promise<boolean> {
    clearTimeout(this.timer);
    if (this.store.project === this.written && !force) return Promise.resolve(true);
    return this.writeTo(this.path ?? native.recoveryPath);
  }

  private writeTo(path: string): Promise<boolean> {
    const project = this.store.project;
    const result = this.queue.then(async () => {
      try {
        await native.writeText(path, JSON.stringify(project, null, 2));
        this.written = project;
        return true;
      } catch (error) {
        console.error(error);
        this.onError('No pude guardar el proyecto en disco.');
        return false;
      }
    });
    this.queue = result;
    return result;
  }

  private flushSync(): void {
    if (this.store.project === this.written) return;
    try {
      native.writeTextSync(this.path ?? native.recoveryPath, JSON.stringify(this.store.project, null, 2));
      this.written = this.store.project;
    } catch (error) {
      console.error(error);
    }
  }
}
