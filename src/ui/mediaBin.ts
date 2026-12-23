import { shortDuration } from '../core/time';
import type { Asset } from '../core/types';
import { dragState, type AppContext } from './context';
import { h, icon, iconButton } from './dom';

const PROJECTION_LABEL = { flat: 'Plano', equirect: '360', dualfisheye: '360 · 2 lentes' } as const;

export function createMediaBin(app: AppContext): HTMLElement {
  const { store, media, actions } = app;
  const list = h('div', { class: 'bin-list' });
  const relinkBar = h('div', { class: 'bin-relink', hidden: true });
  const root = h('section', { class: 'panel bin', 'aria-label': 'Medios' },
    h('header', { class: 'panel-head' },
      h('h2', null, 'Medios'),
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

  function card(asset: Asset): HTMLElement {
    const online = media.isOnline(asset.id);
    const thumb = media.thumbAt(asset.id, asset.duration * 0.3);
    const kindIcon = asset.kind === 'audio' ? 'music' : asset.projection === 'flat' ? 'film' : 'sphere';
    const meta = asset.kind === 'audio'
      ? shortDuration(asset.duration)
      : `${asset.width} × ${asset.height} · ${Math.round(asset.fps)} fps · ${shortDuration(asset.duration)}`;
    return h('article', {
      class: `asset asset-${asset.kind === 'audio' ? 'audio' : asset.projection} ${online ? '' : 'is-offline'}`,
      draggable: online,
      title: online ? `${asset.path}\nArrastra a la línea de tiempo o haz doble clic para añadirlo al final` : `No encuentro ${asset.path}`,
      ondragstart: (event: DragEvent) => {
        dragState.assetId = asset.id;
        event.dataTransfer?.setData('text/plain', asset.name);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
      },
      ondragend: () => { dragState.assetId = null; },
      ondblclick: () => online && actions.addToTimeline(asset.id),
    },
      h('div', { class: 'asset-thumb' }, thumb ? h('img', { src: thumb, alt: '', draggable: false }) : icon(kindIcon)),
      h('div', { class: 'asset-body' },
        h('div', { class: 'asset-name' }, asset.name),
        h('div', { class: 'asset-meta' }, online ? meta : 'No encuentro el archivo'),
        asset.kind === 'video' && h('span', { class: 'chip' }, PROJECTION_LABEL[asset.projection]),
      ),
      iconButton('trash', `Quitar ${asset.name} del proyecto`, () => actions.deleteAsset(asset), 'asset-remove'),
    );
  }

  function render(): void {
    const { assets } = store.project;
    const offline = assets.filter((a) => !media.isOnline(a.id)).length;
    relinkBar.hidden = offline === 0;
    relinkBar.replaceChildren(
      h('span', null, offline === 1 ? 'Falta 1 archivo' : `Faltan ${offline} archivos`),
      h('button', { class: 'btn btn-accent', type: 'button', onclick: () => void actions.locateMissing() }, icon('link'), 'Localizar'),
    );
    if (assets.length > 0) {
      list.replaceChildren(...assets.map(card));
      return;
    }
    list.replaceChildren(h('div', { class: 'bin-empty' },
      h('p', { class: 'bin-empty-title' }, 'Suelta aquí tus vídeos'),
      h('p', null, 'MP4, MOV del iPhone, 360 ya cosidos y .insv de Insta360. Se usan desde donde están, sin copiarlos.'),
      hasSamples && h('button', { class: 'btn', type: 'button', onclick: () => void actions.importSamples() }, 'Cargar clips de ejemplo'),
    ));
  }

  store.subscribe(render);
  media.onChange(render);
  render();
  return root;
}
