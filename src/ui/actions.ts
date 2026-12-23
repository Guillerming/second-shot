import { setValue } from '../core/keyframes';
import {
  addAsset, clipEnd, clipsAt, compatibleTracks, findAsset, findClip, findTrack, insertClip, removeAsset,
  removeClips, sourceTime, splitAt, updateClip,
} from '../core/project';
import type { Store } from '../core/store';
import type { Asset, Clip, PropName } from '../core/types';
import { MEDIA_EXTENSIONS, MediaError, type MediaLibrary } from '../media/library';
import { loadHandle, saveHandle } from '../media/persistence';
import type { Engine } from '../playback/engine';
import { clamp, toast } from './dom';

export interface ImportItem {
  readonly file: File;
  readonly handle?: FileSystemFileHandle;
}

export const SAMPLES_PATH = '/samples/';

export type Actions = ReturnType<typeof createActions>;

/** Commands shared by panels and keyboard shortcuts. */
export function createActions(store: Store, media: MediaLibrary, engine: Engine) {
  const errorText = (error: unknown) => (error instanceof MediaError ? error.message : `No se pudo abrir el archivo: ${String(error)}`);

  async function importItems(items: readonly ImportItem[]): Promise<void> {
    for (const { file, handle } of items) {
      try {
        const asset = await media.open(file);
        store.commit((p) => addAsset(p, asset));
        if (handle) await saveHandle(asset.id, handle);
      } catch (error) {
        console.error(error);
        toast(errorText(error), 'error');
      }
    }
  }

  async function pickFiles(): Promise<void> {
    if (window.showOpenFilePicker) {
      try {
        const handles = await window.showOpenFilePicker({
          multiple: true,
          types: [{ description: 'Vídeo y audio', accept: { 'video/*': MEDIA_EXTENSIONS.slice(0, 6), 'audio/*': MEDIA_EXTENSIONS.slice(6) } }],
        });
        await importItems(await Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle }))));
      } catch (error) {
        if ((error as DOMException).name !== 'AbortError') toast(errorText(error), 'error');
      }
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = MEDIA_EXTENSIONS.join(',');
    input.onchange = () => void importItems([...(input.files ?? [])].map((file) => ({ file })));
    input.click();
  }

  async function importDrop(data: DataTransfer): Promise<void> {
    const entries = [...data.items].filter((i) => i.kind === 'file');
    const items = await Promise.all(entries.map(async (entry): Promise<ImportItem | null> => {
      const file = entry.getAsFile();
      const handle = await entry.getAsFileSystemHandle?.().catch(() => null);
      return file ? { file, handle: handle?.kind === 'file' ? (handle as FileSystemFileHandle) : undefined } : null;
    }));
    await importItems(items.filter((i): i is ImportItem => i !== null));
  }

  async function fetchSample(name: string): Promise<File> {
    const response = await fetch(SAMPLES_PATH + encodeURIComponent(name));
    if (!response.ok) throw new MediaError(`No encuentro el clip de ejemplo «${name}».`);
    return new File([await response.blob()], name);
  }

  /** Lists the example clips, or [] when they were never generated. */
  async function listSamples(): Promise<string[]> {
    try {
      const response = await fetch(`${SAMPLES_PATH}manifest.json`);
      return response.ok ? ((await response.json()) as string[]) : [];
    } catch {
      return [];
    }
  }

  async function importSamples(): Promise<void> {
    const names = await listSamples();
    await importItems(await Promise.all(names.map(async (name) => ({ file: await fetchSample(name) }))));
  }

  /**
   * Reopens the files of a saved project. Without a user gesture the browser only
   * lets us reuse permissions it already granted; `interactive` may ask for them.
   */
  async function relink(interactive: boolean): Promise<void> {
    const samples = await listSamples();
    for (const asset of store.project.assets.filter((a) => !media.isOnline(a.id))) {
      try {
        const handle = await loadHandle(asset.id);
        if (handle) {
          const state = interactive ? await handle.requestPermission({ mode: 'read' }) : await handle.queryPermission({ mode: 'read' });
          if (state === 'granted') await media.open(await handle.getFile(), asset);
        } else if (samples.includes(asset.name)) {
          await media.open(await fetchSample(asset.name), asset);
        }
      } catch (error) {
        console.error(error);
        if (interactive) toast(`No pude reconectar «${asset.name}».`, 'error');
      }
    }
  }

  /** Removes an asset and its clips. Its file stays open so undo brings everything back intact. */
  function deleteAsset(asset: Asset): void {
    store.commit((p) => removeAsset(p, asset.id));
  }

  /** Adds an asset to a track. Defaults: lowest compatible track, right after its last clip. */
  function addToTimeline(assetId: string, trackId?: string, time?: number): void {
    const project = store.project;
    const asset = findAsset(project, assetId);
    if (!asset) return;
    const tracks = compatibleTracks(project, asset);
    const track = (trackId && tracks.find((t) => t.id === trackId)) || (asset.kind === 'video' ? tracks[tracks.length - 1] : tracks[0]);
    if (!track) return;
    const trackEnd = project.clips.filter((c) => c.trackId === track.id).reduce((end, c) => Math.max(end, clipEnd(c)), 0);
    const result = insertClip(project, asset, track.id, time ?? trackEnd);
    store.commit(() => result.project);
    store.setUi({ selection: [result.clip.id] });
  }

  function splitAtPlayhead(): void {
    store.commit((p) => splitAt(p, engine.time, store.ui.selection));
  }

  function deleteSelection(ripple: boolean): void {
    const ids = store.ui.selection;
    if (ids.length === 0) return;
    store.commit((p) => removeClips(p, ids, ripple));
    store.setUi({ selection: [] });
  }

  const selectedClip = (): Clip | undefined => findClip(store.project, store.ui.selection[0] ?? '');

  /** The video clip the viewer should edit: the selected one if it is on screen, else the topmost visible. */
  function clipInViewer(): Clip | undefined {
    const project = store.project;
    const visible = clipsAt(project, engine.time).filter((c) => findTrack(project, c.trackId)?.kind === 'video');
    const selected = visible.find((c) => store.ui.selection.includes(c.id));
    if (selected) return selected;
    return project.tracks.flatMap((t) => visible.filter((c) => c.trackId === t.id))[0];
  }

  /** Source time of a clip under the playhead, held at its edges when the playhead is outside. */
  const clipTime = (clip: Clip): number => sourceTime(clip, clamp(engine.time, clip.start, clipEnd(clip)));

  /** Writes a property at the playhead (a keyframe if animated). Part of the current drag, if any. */
  function setProp(clipId: string, prop: PropName, value: number): void {
    store.mutate((p) => updateClip(p, clipId, (c) => setValue(c, prop, clipTime(c), value)));
  }

  return {
    importItems, pickFiles, importDrop, importSamples, listSamples, relink, deleteAsset, addToTimeline,
    splitAtPlayhead, deleteSelection, selectedClip, clipInViewer, clipTime, setProp,
  };
}
