import type { Store } from '../core/store';
import type { ClipSource } from '../core/types';
import type { MediaLibrary } from '../media/library';
import type { LutLibrary } from '../media/luts';
import type { Engine } from '../playback/engine';
import type { ProjectFile } from '../platform/projectFile';
import type { Actions } from './actions';

export interface AppContext {
  readonly store: Store;
  readonly media: MediaLibrary;
  readonly luts: LutLibrary;
  readonly engine: Engine;
  readonly actions: Actions;
  readonly projectFile: ProjectFile;
}

/** What is being dragged from the library (drag events cannot read their payload until drop). */
export const dragState: { source: ClipSource | null } = { source: null };
