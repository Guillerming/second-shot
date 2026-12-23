import { sequenceDuration } from '../core/project';
import { Store } from '../core/store';
import { MediaLibrary } from '../media/library';
import { dirName, native } from '../platform/native';
import { ProjectFile } from '../platform/projectFile';
import { Engine } from '../playback/engine';
import { createActions } from './actions';
import type { AppContext } from './context';
import { h, icon, iconButton, toast } from './dom';
import { openExportDialog } from './exportDialog';
import { createInspector } from './inspector';
import { createMediaBin } from './mediaBin';
import { createTimeline } from './timeline';
import { createViewer, createViewerCanvas } from './viewer';

export async function mountApp(host: HTMLElement): Promise<AppContext> {
  const store = new Store();
  const media = new MediaLibrary();
  const projectFile = new ProjectFile(store, (message) => toast(message, 'error'));

  const canvas = createViewerCanvas();
  const engine = new Engine(canvas, store, media);
  const actions = createActions(store, media, engine);
  const app: AppContext = { store, media, engine, actions, projectFile };

  const undo = iconButton('undo', 'Deshacer (⌘Z)', () => store.undo());
  const redo = iconButton('redo', 'Rehacer (⇧⌘Z)', () => store.redo());
  const title = h('span', { class: 'project-name' });
  const location = h('span', { class: 'project-location' });
  host.append(
    h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), h('span', { class: 'brand-name' }, 'Second Shot')),
      h('div', { class: 'project' }, title, location),
      h('div', { class: 'topbar-actions' },
        undo, redo,
        h('button', { class: 'btn btn-accent', type: 'button', onclick: () => openExportDialog(app) }, icon('export'), 'Exportar'),
      ),
    ),
    h('main', { class: 'workspace' }, createMediaBin(app), createViewer(app, canvas), createInspector(app)),
    createTimeline(app),
  );

  const sync = () => {
    const { name } = projectFile;
    title.textContent = name;
    location.textContent = projectFile.path ? dirName(projectFile.path).replace(/^\/Users\/[^/]+/, '~') : 'Sin guardar todavía · ⌘S';
    location.title = projectFile.path ?? 'Tu trabajo se conserva aunque cierres, pero aún no es un archivo tuyo.';
    native.setDocument(name, projectFile.path);
    undo.disabled = !store.canUndo;
    redo.disabled = !store.canRedo;
  };
  store.subscribe(sync);
  projectFile.onRename(sync);

  // Another project took the place of the current one: drop its media and open the new files.
  projectFile.onReplace(() => {
    engine.reset();
    media.closeAll();
    store.setUi({ selection: [] });
    sync();
    void actions.reconnect();
  });

  bindShortcuts(app);
  bindCommands(app);
  await projectFile.restore();
  sync();
  return app;
}

/** Commands sent by the app menu (and by the system, when a project file is double clicked). */
function bindCommands(app: AppContext): void {
  const { store, actions, projectFile } = app;
  const typing = () => document.activeElement?.matches('input:not([type=range]), textarea') ?? false;
  const commands: Record<string, (payload?: unknown) => void> = {
    new: () => void projectFile.create(),
    open: () => void projectFile.open(),
    openPath: (path) => void projectFile.open(String(path)),
    save: () => void projectFile.save(),
    saveAs: () => void projectFile.saveAs(),
    import: () => void actions.pickFiles(),
    export: () => openExportDialog(app),
    // While typing, undo belongs to the text field.
    undo: () => (typing() ? document.execCommand('undo') : store.undo()),
    redo: () => (typing() ? document.execCommand('redo') : store.redo()),
  };
  native.onCommand((command, payload) => {
    if (document.querySelector('dialog[open]') && command !== 'undo' && command !== 'redo') return;
    commands[command]?.(payload);
  });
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
