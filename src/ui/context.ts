import type { Store } from '../core/store';
import type { MediaLibrary } from '../media/library';
import type { Engine } from '../playback/engine';
import type { Actions } from './actions';

export interface AppContext {
  readonly store: Store;
  readonly media: MediaLibrary;
  readonly engine: Engine;
  readonly actions: Actions;
}

/** Asset being dragged from the media bin (drag events cannot read their payload until drop). */
export const dragState: { assetId: string | null } = { assetId: null };
