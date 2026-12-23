import { sequenceDuration } from '../core/project';
import { Store } from '../core/store';
import { MediaLibrary } from '../media/library';
import { loadProject, saveProject } from '../media/persistence';
import { Engine } from '../playback/engine';
import { createActions } from './actions';
import type { AppContext } from './context';
import { h, icon, iconButton, toast } from './dom';
import { openExportDialog } from './exportDialog';
import { createInspector } from './inspector';
import { createMediaBin } from './mediaBin';
import { createTimeline } from './timeline';
import { createViewer, createViewerCanvas } from './viewer';

const AUTOSAVE_DELAY_MS = 600;

export async function mountApp(host: HTMLElement): Promise<AppContext> {
  const store = new Store();
  const media = new MediaLibrary();
  const saved = await loadProject().catch((error) => { console.error(error); return null; });
  if (saved) store.load(saved);

  const canvas = createViewerCanvas();
  const engine = new Engine(canvas, store, media);
  const actions = createActions(store, media, engine);
  const app: AppContext = { store, media, engine, actions };

  const undo = iconButton('undo', 'Deshacer (⌘Z)', () => store.undo());
  const redo = iconButton('redo', 'Rehacer (⇧⌘Z)', () => store.redo());
  const title = h('span', { class: 'project-name' });
  host.append(
    h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), h('span', { class: 'brand-name' }, 'Second Shot')),
      title,
      h('div', { class: 'topbar-actions' },
        undo, redo,
        h('button', { class: 'btn btn-accent', type: 'button', onclick: () => openExportDialog(app) }, icon('export'), 'Exportar'),
      ),
    ),
    h('main', { class: 'workspace' }, createMediaBin(app), createViewer(app, canvas), createInspector(app)),
    createTimeline(app),
  );

  let saveTimer = 0;
  let lastSaved = store.project;
  const sync = () => {
    title.textContent = store.project.name;
    document.title = `${store.project.name} · Second Shot`;
    undo.disabled = !store.canUndo;
    redo.disabled = !store.canRedo;
    if (store.project === lastSaved) return;
    lastSaved = store.project;
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveProject(store.project).catch((error) => {
        console.error(error);
        toast('No pude guardar el proyecto en este navegador.', 'error');
      });
    }, AUTOSAVE_DELAY_MS);
  };
  store.subscribe(sync);
  sync();

  bindShortcuts(app);
  void actions.relink(false);
  return app;
}

function bindShortcuts({ store, engine, actions }: AppContext): void {
  window.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('input:not([type=range]), select, textarea, dialog')) return;
    const mod = event.metaKey || event.ctrlKey;
    const handlers: Record<string, () => void> = {
      ' ': () => engine.toggle(),
      ArrowLeft: () => engine.step(event.shiftKey ? -10 : -1),
      ArrowRight: () => engine.step(event.shiftKey ? 10 : 1),
      Home: () => engine.seek(0),
      End: () => engine.seek(sequenceDuration(store.project)),
      s: () => actions.splitAtPlayhead(),
      Delete: () => actions.deleteSelection(event.shiftKey),
      Backspace: () => actions.deleteSelection(event.shiftKey),
      Escape: () => store.setUi({ selection: [] }),
      '+': () => store.setUi({ pxPerSec: Math.min(600, store.ui.pxPerSec * 1.4) }),
      '-': () => store.setUi({ pxPerSec: Math.max(4, store.ui.pxPerSec / 1.4) }),
    };
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const handler = mod
      ? ({ z: () => (event.shiftKey ? store.redo() : store.undo()), y: () => store.redo(), k: () => actions.splitAtPlayhead() } as Record<string, () => void>)[key]
      : handlers[key];
    if (!handler) return;
    event.preventDefault();
    handler();
  });
}
