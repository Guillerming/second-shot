import { setValue } from '../core/keyframes';
import {
  addAsset, clipEnd, clipsAt, compatibleTracks, findAsset, findClip, findTrack, insertClip, removeAsset,
  removeClips, sourceTime, splitAt, updateAsset, updateClip,
} from '../core/project';
import type { Store } from '../core/store';
import type { Asset, Clip, PropName } from '../core/types';
import { AUDIO_EXTENSIONS, MediaError, VIDEO_EXTENSIONS, type MediaLibrary } from '../media/library';
import { baseName, native, sibling, type FileFilter } from '../platform/native';
import type { Engine } from '../playback/engine';
import { clamp, toast } from './dom';

const MEDIA_FILTERS: FileFilter[] = [
  { name: 'Vídeo y audio', extensions: [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS] },
];

export type Actions = ReturnType<typeof createActions>;

/** Commands shared by panels, the app menu and keyboard shortcuts. */
export function createActions(store: Store, media: MediaLibrary, engine: Engine) {
  const errorText = (error: unknown) => (error instanceof MediaError ? error.message : `No se pudo abrir el archivo: ${String(error)}`);

  /** Adds the files at `paths` to the project. A file that is already in it is left alone. */
  async function importPaths(paths: readonly string[]): Promise<void> {
    const generation = media.generation;
    for (const path of paths) {
      // Another project was opened meanwhile: the rest of the batch is not for it.
      if (media.generation !== generation) return;
      if (store.project.assets.some((a) => a.path === path)) continue;
      try {
        const asset = await media.open(path);
        store.commit((p) => addAsset(p, asset));
      } catch (error) {
        if (!(error instanceof MediaError)) console.error(error);
        toast(errorText(error), 'error');
      }
    }
  }

  async function pickFiles(): Promise<void> {
    await importPaths(await native.openDialog({ title: 'Importar medios', filters: MEDIA_FILTERS, multiple: true }));
  }

  async function importDrop(data: DataTransfer): Promise<void> {
    await importPaths([...data.files].map((file) => native.pathForFile(file)).filter(Boolean));
  }

  /** Paths of the example clips, or [] when they were never generated (or in the installed app). */
  const listSamples = (): Promise<string[]> => native.listSamples();

  async function importSamples(): Promise<void> {
    await importPaths(await listSamples());
  }

  const offlineAssets = () => store.project.assets.filter((a) => !media.isOnline(a.id));

  /** Connects an asset to the file at `path`. Returns false when the file is not there or cannot be read. */
  async function connect(asset: Asset, path: string): Promise<boolean> {
    if ((await native.fileSize(path)) === null) return false;
    try {
      await media.open(path, asset);
    } catch (error) {
      // A MediaError is an expected outcome here: the asset simply stays marked as missing.
      if (!(error instanceof MediaError)) console.error(error);
      return false;
    }
    // Which file an asset points at is not an edit: it must not become an undo step.
    if (path !== asset.path) store.mutate((p) => updateAsset(p, asset.id, { path, name: baseName(path) }));
    return true;
  }

  /** Opens the files of the current project from the paths it remembers. */
  async function reconnect(): Promise<void> {
    const generation = media.generation;
    for (const asset of offlineAssets()) {
      if (media.generation !== generation) return;
      await connect(asset, asset.path);
    }
  }

  /**
   * Asks where each missing file went. Once one is found, the others are looked up
   * in that same folder first, so a moved folder takes a single question.
   */
  async function locateMissing(): Promise<void> {
    await reconnect();
    const folders: string[] = [];
    const generation = media.generation;
    for (const asset of offlineAssets()) {
      if (media.generation !== generation) return;
      let found = false;
      for (const folder of folders) found ||= await connect(asset, sibling(folder, asset.name));
      if (found) continue;
      const [picked] = await native.openDialog({ title: `¿Dónde está «${asset.name}»?`, filters: MEDIA_FILTERS });
      if (!picked || media.generation !== generation) return;
      if (await connect(asset, picked)) folders.push(picked);
      else toast(`No pude abrir «${baseName(picked)}».`, 'error');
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
    importPaths, pickFiles, importDrop, importSamples, listSamples, reconnect, locateMissing, deleteAsset, addToTimeline,
    splitAtPlayhead, deleteSelection, selectedClip, clipInViewer, clipTime, setProp,
  };
}
