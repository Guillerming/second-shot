import { isSphere, MAX_FILES } from '../core/magic/footage';
import { shortDuration } from '../core/time';
import type { Asset } from '../core/types';
import { letGo, openFiles } from '../magic/run';
import { baseName, native } from '../platform/native';
import { MEDIA_FILTERS } from './actions';
import type { AppContext } from './context';
import { h, icon, iconButton } from './dom';

const THUMB_HEIGHT = 132;

interface Tile { readonly path: string; readonly element: HTMLElement; asset: Asset | null }

/** The files of the video, as pictures. Each one is opened as soon as it is chosen. */
export interface FilePicker {
  readonly element: HTMLElement;
  /** Closes the ones that were opened and did not make it into the project. */
  dispose(): void;
}

export function createFilePicker(app: AppContext, onReady: (assets: Asset[]) => void): FilePicker {
  let tiles: readonly Tile[] = [];
  let closed = false;
  const library = app.store.project.assets.filter((a) => app.media.isOnline(a.id)).map((a) => a.path);
  const problem = h('p', { class: 'magic-problem', role: 'alert' });
  const strip = h('div', { class: 'magic-tiles' });
  const pickLabel = h('span');
  const pick = h('button', { class: 'magic-add', type: 'button', onclick: async () => add(await native.openDialog({ title: 'Archivos del vídeo', filters: MEDIA_FILTERS, multiple: true })) },
    icon('plus'), pickLabel);
  const fromLibrary = h('button', { class: 'magic-pill', type: 'button', onclick: () => void add(library) }, icon('film'), 'Los de la biblioteca');
  const go = h('button', { class: 'magic-pill magic-pill-strong', type: 'button', onclick: () => {
    const assets = opened();
    if (assets.some((a) => a.kind !== 'audio')) onReady(assets);
    else problem.textContent = 'Hace falta al menos un vídeo o una imagen.';
  } }, 'Seguir');
  const element = h('div', { class: 'magic-drop' }, strip, problem, h('div', { class: 'magic-row' }, library.length > 0 && fromLibrary, go));
  element.addEventListener('dragover', (event) => {
    event.preventDefault();
    element.classList.add('is-over');
  });
  element.addEventListener('dragleave', () => element.classList.remove('is-over'));
  element.addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    element.classList.remove('is-over');
    void add([...(event.dataTransfer?.files ?? [])].map((file) => native.pathForFile(file)).filter(Boolean));
  });

  const opened = () => tiles.flatMap((t) => (t.asset ? [t.asset] : []));

  function render(): void {
    strip.replaceChildren(...tiles.map((t) => t.element), pick);
    pickLabel.textContent = tiles.length > 0 ? 'Añadir más…' : 'Elegir archivos…';
    go.disabled = tiles.length === 0 || tiles.some((t) => !t.asset);
  }

  function remove(tile: Tile): void {
    tiles = tiles.filter((t) => t !== tile);
    if (tile.asset) letGo(app, [tile.asset]);
    render();
  }

  function createTile(path: string): Tile {
    const element = h('div', { class: 'magic-tile is-loading', title: baseName(path) }, h('span', { class: 'magic-tile-name' }, baseName(path)));
    const tile: Tile = { path, element, asset: null };
    element.append(iconButton('close', `Quitar ${baseName(path)}`, () => remove(tile)));
    return tile;
  }

  async function picture(tile: Tile, asset: Asset): Promise<void> {
    const length = asset.duration > 0 && h('span', { class: 'magic-tile-time' }, isSphere(asset) && '360 · ', shortDuration(asset.duration));
    if (length) tile.element.append(length);
    const [frame] = asset.kind === 'audio' ? [] : await app.media.sampleFrames(asset, 1, THUMB_HEIGHT);
    if (frame) {
      const canvas = h('canvas', { width: frame.width, height: frame.height });
      canvas.getContext('2d')!.putImageData(frame, 0, 0);
      tile.element.prepend(canvas);
    } else tile.element.prepend(icon(asset.kind === 'audio' ? 'music' : 'film'));
    tile.element.classList.remove('is-loading');
  }

  async function add(paths: readonly string[]): Promise<void> {
    const fresh = [...new Set(paths)].filter((path) => !tiles.some((t) => t.path === path));
    const room = MAX_FILES - tiles.length;
    problem.textContent = fresh.length > room ? `Puedo trabajar con ${MAX_FILES} archivos como mucho: me quedo con los primeros.` : '';
    const added = fresh.slice(0, room).map(createTile);
    tiles = [...tiles, ...added];
    render();
    for (const tile of added) {
      const { assets: [asset], problems } = await openFiles(app, [tile.path]);
      if (closed || !tiles.includes(tile)) {
        if (asset) letGo(app, [asset]);
        continue;
      }
      if (!asset) {
        problem.textContent = problems.join(' ');
        remove(tile);
        continue;
      }
      tile.asset = asset;
      void picture(tile, asset).catch((error) => console.warn('Magic Edit:', error));
      render();
    }
  }

  render();
  return {
    element,
    dispose: () => {
      closed = true;
      letGo(app, opened());
    },
  };
}
