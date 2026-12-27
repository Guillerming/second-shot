import { shortDuration } from '../core/time';
import { sequenceDuration } from '../core/timeline';
import type { Asset, Sequence } from '../core/types';
import { dragState, type AppContext } from './context';
import { h, icon, iconButton, type IconName } from './dom';

const PROJECTION_LABEL = { flat: 'Plano', equirect: '360', dualfisheye: '360 · 2 lentes' } as const;

function assetIcon(asset: Asset): IconName {
  if (asset.kind === 'audio') return 'music';
  if (asset.projection !== 'flat') return 'sphere';
  return asset.kind === 'image' ? 'image' : 'film';
}

function assetMeta(asset: Asset): string {
  if (asset.kind === 'audio') return shortDuration(asset.duration);
  const size = `${asset.width} × ${asset.height}`;
  return asset.kind === 'image' ? `${size} · imagen` : `${size} · ${Math.round(asset.fps)} fps · ${shortDuration(asset.duration)}`;
}

export function createMediaBin(app: AppContext): HTMLElement {
  const { store, media, actions } = app;
  const list = h('div', { class: 'bin-list' });
  const relinkBar = h('div', { class: 'bin-relink', hidden: true });
  const root = h('section', { class: 'panel bin', 'aria-label': 'Biblioteca' },
    h('header', { class: 'panel-head' },
      h('h2', null, 'Biblioteca'),
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => void actions.pickFiles() }, icon('import'), 'Importar'),
    ),
    relinkBar,
    list,
  );

  let hasSamples = false;
  void actions.listSamples().then((names) => { hasSamples = names.length > 0; render(); });

  root.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    root.classList.add('is-dropping');
  });
  root.addEventListener('dragleave', () => root.classList.remove('is-dropping'));
  root.addEventListener('drop', (event) => {
    root.classList.remove('is-dropping');
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    void actions.importDrop(event.dataTransfer);
  });

  function assetCard(asset: Asset): HTMLElement {
    const online = media.isOnline(asset.id);
    const thumb = media.thumbAt(asset.id, asset.duration * 0.3);
    return h('article', {
      class: `asset asset-${asset.kind === 'audio' ? 'audio' : asset.projection} ${online ? '' : 'is-offline'}`,
      draggable: online,
      title: online ? `${asset.path}\nArrastra a la línea de tiempo o haz doble clic para añadirlo al final` : `No encuentro ${asset.path}`,
      ondragstart: (event: DragEvent) => {
        dragState.source = { type: 'asset', assetId: asset.id };
        event.dataTransfer?.setData('text/plain', asset.name);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
      },
      ondragend: () => { dragState.source = null; },
      ondblclick: () => online && actions.addToTimeline({ type: 'asset', assetId: asset.id }),
    },
      h('div', { class: 'asset-thumb' }, thumb ? h('img', { src: thumb, alt: '', draggable: false }) : icon(assetIcon(asset))),
      h('div', { class: 'asset-body' },
        h('div', { class: 'asset-name' }, asset.name),
        h('div', { class: 'asset-meta' }, online ? assetMeta(asset) : 'No encuentro el archivo'),
        asset.kind !== 'audio' && asset.projection !== 'flat' && h('span', { class: 'chip' }, PROJECTION_LABEL[asset.projection]),
      ),
      iconButton('trash', `Quitar ${asset.name} del proyecto`, () => actions.deleteAsset(asset), 'asset-remove'),
    );
  }

  /** A sequence is a library item too: open it in a tab, or drag it into another sequence to nest it. */
  function sequenceCard(sequence: Sequence): HTMLElement {
    const open = sequence.id === store.sequence.id;
    return h('article', {
      class: `asset asset-sequence ${open ? 'is-open' : ''}`,
      draggable: !open,
      title: open ? 'Es la secuencia abierta en la línea de tiempo' : 'Doble clic para abrirla. Arrástrala a la línea de tiempo para usarla dentro de la secuencia abierta.',
      ondragstart: (event: DragEvent) => {
        dragState.source = { type: 'sequence', sequenceId: sequence.id };
        event.dataTransfer?.setData('text/plain', sequence.name);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
      },
      ondragend: () => { dragState.source = null; },
      ondblclick: () => actions.openSequence(sequence.id),
    },
      h('div', { class: 'asset-thumb' }, icon('sequence')),
      h('div', { class: 'asset-body' },
        h('div', { class: 'asset-name' }, sequence.name),
        h('div', { class: 'asset-meta' }, `${sequence.width} × ${sequence.height} · ${shortDuration(sequenceDuration(sequence))}`),
        open && h('span', { class: 'chip' }, 'Abierta'),
      ),
      store.project.sequences.length > 1
        && iconButton('trash', `Eliminar la secuencia ${sequence.name}`, () => actions.deleteSequence(sequence.id), 'asset-remove'),
    );
  }

  function render(): void {
    const { assets, sequences } = store.project;
    const offline = assets.filter((a) => !media.isOnline(a.id)).length;
    relinkBar.hidden = offline === 0;
    relinkBar.replaceChildren(
      h('span', null, offline === 1 ? 'Falta 1 archivo' : `Faltan ${offline} archivos`),
      h('button', { class: 'btn btn-accent', type: 'button', onclick: () => void actions.locateMissing() }, icon('link'), 'Localizar'),
    );
    const sequenceList = [
      h('div', { class: 'bin-section' },
        h('h3', null, 'Secuencias'),
        iconButton('plus', 'Secuencia nueva', () => actions.newSequence())),
      ...sequences.map(sequenceCard),
    ];
    const empty = h('div', { class: 'bin-empty' },
      h('p', { class: 'bin-empty-title' }, 'Suelta aquí tus archivos'),
      h('p', null, 'Vídeo (MP4, MOV, 360 ya cosidos, .insv de Insta360), audio e imágenes. Se usan desde donde están, sin copiarlos.'),
      hasSamples && h('button', { class: 'btn', type: 'button', onclick: () => void actions.importSamples() }, 'Cargar clips de ejemplo'),
    );
    list.replaceChildren(
      ...(assets.length > 0 ? [h('div', { class: 'bin-section' }, h('h3', null, 'Medios')), ...assets.map(assetCard)] : [empty]),
      ...sequenceList,
    );
  }

  store.subscribe(render);
  media.onChange(render);
  render();
  return root;
}
