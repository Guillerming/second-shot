/** A file type filter for the system's open and save dialogs. */
export interface FileFilter {
  readonly name: string;
  /** Extensions without the dot. */
  readonly extensions: readonly string[];
}

/** What the desktop shell (electron/preload.cjs) gives the page: dialogs, disk and window chrome. */
export interface NativeApi {
  readonly debug: boolean;
  /** Where the untitled project is kept so nothing is lost before its first save. */
  readonly recoveryPath: string;

  pathForFile(file: File): string;
  openDialog(options: { title: string; filters: readonly FileFilter[]; multiple?: boolean }): Promise<string[]>;
  saveDialog(options: { title: string; defaultPath: string; filters: readonly FileFilter[] }): Promise<string | null>;
  /** Project the system asked to open at launch (double click on a file), if any. Answers once. */
  takePendingProject(): Promise<string | null>;
  /** Asks a question in a system dialog. Resolves to the index of the button pressed. */
  ask(options: { message: string; detail: string; buttons: readonly string[]; cancelIndex: number }): Promise<number>;
  getState(): Promise<{ lastProject?: string | null }>;
  setState(patch: { lastProject?: string | null }): Promise<void>;
  listSamples(): Promise<string[]>;
  reveal(path: string): Promise<void>;
  setDocument(title: string, path: string | null): void;
  blockSleep(on: boolean): void;
  onCommand(listener: (command: string, payload?: unknown) => void): void;

  fileSize(path: string): Promise<number | null>;
  read(path: string, start: number, end: number): Promise<Uint8Array>;
  release(path: string): Promise<void>;
  readText(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<void>;
  writeTextSync(path: string, text: string): void;
  openWriter(path: string): Promise<number>;
  write(id: number, bytes: Uint8Array, position: number): Promise<void>;
  closeWriter(id: number, commit: boolean): Promise<void>;
}

export const hasNative = (): boolean => 'native' in window;
export const native: NativeApi = (window as unknown as { native: NativeApi }).native;

const lastSeparator = (path: string) => Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
export const baseName = (path: string): string => path.slice(lastSeparator(path) + 1);
export const dirName = (path: string): string => path.slice(0, lastSeparator(path));
export const withoutExtension = (name: string): string => name.replace(/\.[^.]+$/, '');
/** A sibling of `path` with another file name, keeping the folder and its separator style. */
export const sibling = (path: string, name: string): string => path.slice(0, lastSeparator(path) + 1) + name;
