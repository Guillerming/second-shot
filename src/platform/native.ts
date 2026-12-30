/** A file type filter for the system's open and save dialogs. */
export interface FileFilter {
  readonly name: string;
  /** Extensions without the dot. */
  readonly extensions: readonly string[];
}

/** A Whisper model the app can install, as listed in electron/whisper/models.json. */
export interface WhisperModel {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  /** Size of the download. */
  readonly bytes: number;
  readonly repo: string;
  readonly revision: string;
  readonly installed: boolean;
}

/** A stretch of speech as the model heard it, in seconds from the start of the audio. */
export interface SpeechSegment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export type WhisperProgress =
  | { readonly kind: 'download' | 'transcribe'; readonly done: number; readonly total: number }
  | { readonly kind: 'stage'; readonly stage: 'loading' | 'listening' };

/** How a request to the desktop shell ended: with a value, cancelled by the user, or with a message to show. */
export type NativeOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly cancelled?: true; readonly message?: string };
export type WhisperOutcome<T> = NativeOutcome<T>;

export type UpdateProgress =
  | { readonly kind: 'download'; readonly done: number; readonly total: number }
  | { readonly kind: 'stage'; readonly stage: 'unpacking' | 'restarting' };

/** New versions of the app, published as releases on GitHub (see electron/update). */
export interface UpdatesApi {
  /**
   * `auto`: whether the user wants a check each time the app opens. `unattended`: whether this run makes it
   * (a development run does not). `blocked`: why the app cannot replace itself where it is, or null when it can.
   */
  status(): Promise<{ auto: boolean; unattended: boolean; blocked: string | null }>;
  setAuto(on: boolean): Promise<void>;
  /** Asks which version is published. `bytes` is the size of the download for this Mac, or null when the release has none. */
  check(): Promise<NativeOutcome<{ latest: string; newer: boolean; bytes: number | null }>>;
  /** Downloads the version last seen by `check`, verifies it, swaps it in and restarts the app. */
  install(): Promise<NativeOutcome<void>>;
  cancel(): Promise<void>;
  /** Opens the page of the latest release in the browser. */
  openReleases(): Promise<void>;
  onProgress(listener: ((progress: UpdateProgress) => void) | null): void;
}

export interface WhisperApi {
  list(): Promise<WhisperModel[]>;
  install(id: string): Promise<WhisperOutcome<void>>;
  uninstall(id: string): Promise<WhisperOutcome<void>>;
  /** A temporary file to write the audio to: 16 kHz, one channel, 32-bit floats. Deleted after transcribing. */
  scratch(): Promise<string>;
  /** Deletes a scratch file that will not be transcribed. */
  discard(pcmPath: string): Promise<void>;
  /** `language` is a two-letter code, or null to detect it. The answer says which one was used (null for a model that only knows English). */
  /** `answer`: it is the user talking to the app, which runs alongside whatever else is being transcribed and reports no progress. */
  transcribe(request: { id: string; pcmPath: string; language: string | null; answer?: boolean }): Promise<WhisperOutcome<{ segments: SpeechSegment[]; language: string | null }>>;
  /** Stops the download or the transcription under way; with `answer`, the one of what the user said. */
  cancel(answer?: boolean): Promise<void>;
  onProgress(listener: ((progress: WhisperProgress) => void) | null): void;
}

/** The two ways to reach Claude: the Claude Code installed on this Mac, with its account, or a key of the API. */
export type ClaudeWay = 'account' | 'key';

export interface ClaudeStatus {
  readonly account: 'ready' | 'signed-out' | 'missing';
  readonly key: boolean;
  /** The way that will be used. Null when neither is ready. */
  readonly using: ClaudeWay | null;
}

export type ClaudePart = { readonly type: 'text'; readonly text: string } | { readonly type: 'image'; readonly jpeg: Uint8Array };

export interface ClaudeQuestion {
  /** `fast` to understand what the user says, `best` to decide the edit. */
  readonly model: 'fast' | 'best';
  readonly system: string;
  readonly content: readonly ClaudePart[];
  /** JSON Schema of the answer. */
  readonly schema: object;
}

/** Claude, asked from the main process (see electron/claude). The API key goes in and never comes back. */
export interface ClaudeApi {
  status(): Promise<ClaudeStatus>;
  use(way: ClaudeWay): Promise<ClaudeStatus>;
  /** Checks a key with Anthropic and keeps it, encrypted. */
  setKey(key: string): Promise<NativeOutcome<ClaudeStatus>>;
  removeKey(): Promise<ClaudeStatus>;
  /** `id` is any name for the request, to cancel it by. */
  ask(id: string, question: ClaudeQuestion): Promise<NativeOutcome<unknown>>;
  cancel(id: string): Promise<void>;
}

/** How agents reach the app (see electron/mcp/server.mjs). */
export interface AgentsApi {
  info(): Promise<{ enabled: boolean; proxyPath: string }>;
  onRequest(listener: (id: number, request: unknown) => void): void;
  respond(id: number, outcome: unknown): void;
}

/** What the desktop shell (electron/preload.cjs) gives the page: dialogs, disk and window chrome. */
export interface NativeApi {
  readonly debug: boolean;
  /** The version of the app that is running, such as `0.1.0`. */
  readonly version: string;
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
  readonly whisper: WhisperApi;
  readonly updates: UpdatesApi;
  readonly claude: ClaudeApi;
  allowMicrophone(): Promise<boolean>;
  readonly agents: AgentsApi;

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
