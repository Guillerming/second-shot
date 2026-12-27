import { createProject, findSequence, updateSequence } from './project';
import type { Project, Sequence } from './types';

export interface UiState {
  /** Ids of the selected clips of the open sequence. */
  readonly selection: readonly string[];
  readonly pxPerSec: number;
  /** The sequence on the timeline and in the monitor. */
  readonly sequenceId: string;
  /** Sequences with a tab on the timeline, in order. */
  readonly tabs: readonly string[];
  /** The mask being edited in the monitor, if any. */
  readonly maskId: string | null;
}

const HISTORY_LIMIT = 200;

/** Holds the project with undo history, plus the UI state that is not undoable. */
export class Store {
  project: Project = createProject();
  ui: UiState = { selection: [], pxPerSec: 60, sequenceId: this.project.sequences[0].id, tabs: [this.project.sequences[0].id], maskId: null };

  private undoStack: Project[] = [];
  private redoStack: Project[] = [];
  private gestureOpen = false;
  private listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The open sequence. */
  get sequence(): Sequence {
    return findSequence(this.project, this.ui.sequenceId) ?? this.project.sequences[0];
  }

  /** Turns a change to the open sequence into a change to the project, for `commit` and `mutate`. */
  onSequence(change: (sequence: Sequence) => Sequence): (project: Project) => Project {
    const id = this.sequence.id;
    return (project) => updateSequence(project, id, change);
  }

  /** Opens a sequence on the timeline, adding its tab if it had none. */
  openSequence(id: string): void {
    if (!findSequence(this.project, id)) return;
    const tabs = this.ui.tabs.includes(id) ? this.ui.tabs : [...this.ui.tabs, id];
    this.setUi({ sequenceId: id, tabs, selection: [], maskId: null });
  }

  /** Closes a tab. The last one stays: there is always a sequence on the timeline. */
  closeTab(id: string): void {
    const tabs = this.ui.tabs.filter((tab) => tab !== id);
    if (tabs.length === 0) return;
    const sequenceId = this.ui.sequenceId === id ? tabs[Math.max(0, this.ui.tabs.indexOf(id) - 1)] : this.ui.sequenceId;
    this.setUi({ tabs, sequenceId, ...(sequenceId === this.ui.sequenceId ? {} : { selection: [], maskId: null }) });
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
    this.settleUi();
    this.emit();
    return true;
  }

  private restore(project: Project): void {
    this.project = project;
    this.settleUi();
    this.emit();
  }

  /** Drops from the UI state whatever the project no longer has: closed sequences, deleted clips and masks. */
  private settleUi(): void {
    const known = new Set(this.project.sequences.map((s) => s.id));
    const kept = this.ui.tabs.filter((id) => known.has(id));
    const tabs = kept.length > 0 ? kept : [this.project.sequences[0].id];
    const sequenceId = tabs.includes(this.ui.sequenceId) ? this.ui.sequenceId : tabs[0];
    const clips = findSequence(this.project, sequenceId)?.clips ?? [];
    const selection = this.ui.selection.filter((id) => clips.some((c) => c.id === id));
    const maskId = clips.some((c) => selection.includes(c.id) && c.masks.some((m) => m.id === this.ui.maskId)) ? this.ui.maskId : null;
    const same = tabs.length === this.ui.tabs.length && sequenceId === this.ui.sequenceId
      && selection.length === this.ui.selection.length && maskId === this.ui.maskId;
    if (!same) this.ui = { ...this.ui, tabs, sequenceId, selection, maskId };
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
