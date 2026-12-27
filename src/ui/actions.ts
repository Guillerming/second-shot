import { LutError } from '../core/color';
import { setValue } from '../core/keyframes';
import {
  addAsset, addCamera, addLut, addSequence, canNest, createCamera, createSequence, findSequence, nestClips, placeSource,
  removeAsset, removeSequence, updateAsset, updateSequence,
} from '../core/project';
import { DEFAULT_TITLE_STYLE } from '../core/props';
import { formatSrt, parseSrt } from '../core/srt';
import type { Store } from '../core/store';
import { addCues, cuesOf } from '../core/subtitles';
import { clipEnd, clipsAt, findClip, findTrack, newId, removeClips, sourceTime, splitAt, updateClip } from '../core/timeline';
import type { Asset, Clip, ClipSource, PropName, Sequence } from '../core/types';
import { AUDIO_EXTENSIONS, IMAGE_EXTENSIONS, MediaError, VIDEO_EXTENSIONS, type MediaLibrary } from '../media/library';
import type { LutLibrary } from '../media/luts';
import { baseName, native, sibling, withoutExtension, type FileFilter } from '../platform/native';
import type { Engine } from '../playback/engine';
import { clamp, toast } from './dom';

const MEDIA_FILTERS: FileFilter[] = [
  { name: 'Vídeo, audio e imágenes', extensions: [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS, ...IMAGE_EXTENSIONS] },
];
const SRT_FILTERS: FileFilter[] = [{ name: 'Subtítulos SubRip', extensions: ['srt'] }];
const LUT_FILTERS: FileFilter[] = [{ name: 'Tabla de color', extensions: ['cube'] }];

export type Actions = ReturnType<typeof createActions>;

/** Commands shared by panels, the app menu and keyboard shortcuts. */
export function createActions(store: Store, media: MediaLibrary, engine: Engine, luts: LutLibrary) {
  const errorText = (error: unknown) => (error instanceof MediaError ? error.message : `No se pudo abrir el archivo: ${String(error)}`);
  /** Applies a change to the open sequence as one undo step. */
  const edit = (change: (sequence: Sequence) => Sequence) => store.commit(store.onSequence(change));

  /** Adds the files at `paths` to the project. A file that is already in it is left alone. */
  async function importPaths(paths: readonly string[]): Promise<Asset[]> {
    const generation = media.generation;
    const added: Asset[] = [];
    for (const path of paths) {
      // Another project was opened meanwhile: the rest of the batch is not for it.
      if (media.generation !== generation) return added;
      if (store.project.assets.some((a) => a.path === path)) continue;
      try {
        const opened = await media.open(path);
        const cameraName = media.cameraOf(opened.id);
        store.commit((p) => {
          // Files that name their camera share its colour profile, made the first time one shows up.
          if (!cameraName) return addAsset(p, opened);
          const camera = p.cameras.find((c) => c.name === cameraName) ?? createCamera(cameraName);
          const withCamera = p.cameras.includes(camera) ? p : addCamera(p, camera);
          return addAsset(withCamera, { ...opened, cameraId: camera.id });
        });
        added.push(opened);
      } catch (error) {
        if (!(error instanceof MediaError)) console.error(error);
        toast(errorText(error), 'error');
      }
    }
    return added;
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

  /** Puts something on the open sequence (see placeSource for where it lands) and selects it. */
  function addToTimeline(source: ClipSource, trackId?: string, time?: number): Clip | null {
    if (source.type === 'sequence' && !canNest(store.project, store.sequence.id, source.sequenceId)) {
      toast('Una secuencia no puede ir dentro de sí misma.', 'error');
      return null;
    }
    const result = placeSource(store.project, store.sequence, source, { trackId, time, playhead: engine.time });
    if (!result) return null;
    edit(() => result.sequence);
    store.setUi({ selection: [result.clip.id], maskId: null });
    return result.clip;
  }

  const addTitle = () => addToTimeline({ type: 'text', content: 'Título', style: DEFAULT_TITLE_STYLE });
  const addSubtitle = () => addToTimeline({ type: 'text', content: 'Subtítulo', style: null });
  const addAdjustment = () => addToTimeline({ type: 'adjustment' });

  function newSequence(): void {
    const { width, height, fps } = store.sequence;
    const sequence = createSequence(`Secuencia ${store.project.sequences.length + 1}`, { width, height, fps });
    store.commit((p) => addSequence(p, sequence));
    store.openSequence(sequence.id);
  }

  function deleteSequence(id: string): void {
    if (store.project.sequences.length <= 1) {
      toast('Un proyecto necesita al menos una secuencia.');
      return;
    }
    store.commit((p) => removeSequence(p, id));
  }

  /** Moves the selected clips into a sequence of their own and leaves one clip in their place. */
  function nestSelection(): void {
    const ids = store.ui.selection;
    if (ids.length === 0) {
      toast('Selecciona los clips que quieres agrupar en una secuencia.');
      return;
    }
    const nested = nestClips(store.project, store.sequence.id, ids, `Anidada ${store.project.sequences.length}`);
    if (!nested) return;
    store.commit(() => nested.project);
    store.setUi({ selection: [nested.clip.id], maskId: null });
  }

  /** Reads an .srt file into a new subtitle track of the open sequence. */
  async function importSrt(): Promise<void> {
    const [path] = await native.openDialog({ title: 'Importar subtítulos', filters: SRT_FILTERS });
    if (!path) return;
    try {
      const cues = parseSrt(await native.readText(path));
      if (cues.length === 0) {
        toast(`«${baseName(path)}» no tiene subtítulos que pueda leer.`, 'error');
        return;
      }
      edit((s) => addCues(s, cues).sequence);
      toast(`${cues.length} subtítulos importados en una pista nueva.`);
    } catch (error) {
      console.error(error);
      toast(`No pude leer «${baseName(path)}».`, 'error');
    }
  }

  /** Writes the subtitles of the open sequence to an .srt file. */
  async function exportSrt(defaultPath: string): Promise<void> {
    const cues = cuesOf(store.sequence);
    if (cues.length === 0) {
      toast('Esta secuencia no tiene subtítulos.');
      return;
    }
    const path = await native.saveDialog({ title: 'Exportar subtítulos', defaultPath, filters: SRT_FILTERS });
    if (!path) return;
    try {
      await native.writeText(path, formatSrt(cues));
      toast(`${cues.length} subtítulos guardados en «${baseName(path)}».`);
    } catch (error) {
      console.error(error);
      toast(`No pude escribir «${baseName(path)}».`, 'error');
    }
  }

  /** Adds a .cube file to the project. Resolves to its id, or null if none was picked or it is not valid. */
  async function addLutFile(pickedPath?: string): Promise<string | null> {
    const path = pickedPath ?? (await native.openDialog({ title: 'Cargar tabla de color', filters: LUT_FILTERS }))[0];
    if (!path) return null;
    const known = store.project.luts.find((l) => l.path === path);
    if (known) return known.id;
    try {
      await luts.read(path);
    } catch (error) {
      if (!(error instanceof LutError)) console.error(error);
      toast(`No pude usar «${baseName(path)}»: ${error instanceof LutError ? error.message : 'no se puede leer.'}`, 'error');
      return null;
    }
    const lut = { id: newId(), name: withoutExtension(baseName(path)), path };
    store.commit((p) => addLut(p, lut));
    return lut.id;
  }

  function splitAtPlayhead(): void {
    edit((s) => splitAt(s, engine.time, store.ui.selection));
  }

  function deleteSelection(ripple: boolean): void {
    const ids = store.ui.selection;
    if (ids.length === 0) return;
    edit((s) => removeClips(s, ids, ripple));
    store.setUi({ selection: [], maskId: null });
  }

  const selectedClip = (): Clip | undefined => findClip(store.sequence, store.ui.selection[0] ?? '');

  /** The clip the monitor should edit: the selected one if it is on screen, else the topmost visible. */
  function clipInViewer(): Clip | undefined {
    const sequence = store.sequence;
    const visible = clipsAt(sequence, engine.time).filter((c) => {
      const track = findTrack(sequence, c.trackId);
      return track && track.kind !== 'audio' && !track.muted;
    });
    const selected = visible.find((c) => store.ui.selection.includes(c.id));
    if (selected) return selected;
    return sequence.tracks.flatMap((t) => visible.filter((c) => c.trackId === t.id))[0];
  }

  /** Source time of a clip under the playhead, held at its edges when the playhead is outside. */
  const clipTime = (clip: Clip): number => sourceTime(clip, clamp(engine.time, clip.start, clipEnd(clip)));

  /** Writes a property at the playhead (a keyframe if animated). Part of the current drag, if any. */
  function setProp(clipId: string, prop: PropName, value: number): void {
    store.mutate(store.onSequence((s) => updateClip(s, clipId, (c) => setValue(c, prop, clipTime(c), value))));
  }

  /** Changes a clip of the open sequence as one undo step. */
  function changeClip(clipId: string, update: (clip: Clip) => Clip): void {
    edit((s) => updateClip(s, clipId, update));
  }

  /** Changes a clip as part of the drag in progress (see Store.begin). */
  function dragClip(clipId: string, update: (clip: Clip) => Clip): void {
    store.mutate(store.onSequence((s) => updateClip(s, clipId, update)));
  }

  const openSequence = (id: string): void => {
    if (findSequence(store.project, id)) store.openSequence(id);
  };

  /** Renames or resizes a sequence as one undo step. */
  function changeSequence(id: string, patch: Partial<Pick<Sequence, 'name' | 'width' | 'height' | 'fps'>>): void {
    store.commit((p) => updateSequence(p, id, (s) => ({ ...s, ...patch })));
  }

  return {
    edit, importPaths, pickFiles, importDrop, importSamples, listSamples, reconnect, locateMissing, deleteAsset, addToTimeline,
    addTitle, addSubtitle, addAdjustment, newSequence, deleteSequence, nestSelection, openSequence, changeSequence,
    importSrt, exportSrt, addLutFile, splitAtPlayhead, deleteSelection, selectedClip, clipInViewer, clipTime, setProp,
    changeClip, dragClip,
  };
}
