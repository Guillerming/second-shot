import { createProject } from './project';
import type { Project } from './types';

export interface UiState {
  readonly selection: readonly string[];
  readonly pxPerSec: number;
}

const HISTORY_LIMIT = 200;

/** Holds the project with undo history, plus the UI state that is not undoable. */
export class Store {
  project: Project = createProject();
  ui: UiState = { selection: [], pxPerSec: 60 };

  private undoStack: Project[] = [];
  private redoStack: Project[] = [];
  private gestureOpen = false;
  private listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Applies a change as one undo step. */
  commit(change: (project: Project) => Project): void {
    this.gestureOpen = false;
    this.apply(change, true);
  }

  /** Starts a drag: every `mutate` until the next `begin` or `commit` collapses into one undo step. */
  begin(): void {
    this.gestureOpen = true;
  }

  mutate(change: (project: Project) => Project): void {
    if (this.apply(change, this.gestureOpen)) this.gestureOpen = false;
  }

  setUi(patch: Partial<UiState>): void {
    this.ui = { ...this.ui, ...patch };
    this.emit();
  }

  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }

  undo(): void {
    const previous = this.undoStack.pop();
    if (!previous) return;
    this.redoStack.push(this.project);
    this.restore(previous);
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.project);
    this.restore(next);
  }

  /** Replaces the whole project and clears history (opening a saved project). */
  load(project: Project): void {
    this.undoStack = [];
    this.redoStack = [];
    this.restore(project);
  }

  /** Returns whether the project actually changed. */
  private apply(change: (project: Project) => Project, record: boolean): boolean {
    const next = change(this.project);
    if (next === this.project) return false;
    if (record) {
      this.undoStack = [...this.undoStack.slice(-HISTORY_LIMIT + 1), this.project];
      this.redoStack = [];
    }
    this.project = next;
    this.emit();
    return true;
  }

  private restore(project: Project): void {
    this.project = project;
    const ids = new Set(project.clips.map((c) => c.id));
    this.ui = { ...this.ui, selection: this.ui.selection.filter((id) => ids.has(id)) };
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
