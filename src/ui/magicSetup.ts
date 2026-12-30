import { bestInstalled } from '../media/speech';
import { native, type ClaudeStatus, type WhisperModel } from '../platform/native';
import { h, icon } from './dom';

const SUGGESTED_MODEL = 'base';
const ACCOUNT_TEXT: Readonly<Record<ClaudeStatus['account'], string>> = {
  ready: 'Uso el Claude Code de este Mac, con tu cuenta.',
  'signed-out': 'Claude Code está en este Mac, pero sin sesión iniciada. Ábrelo en la Terminal, entra en tu cuenta y vuelve a comprobar.',
  missing: 'Claude Code no está instalado en este Mac.',
};

const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

export interface Setup {
  /** The model that listens. Null when the user went on without one. */
  readonly modelId: string | null;
}

export interface SetupOptions {
  readonly signal: AbortSignal;
  /** Shows the form even when everything is ready, to change something. */
  readonly always: boolean;
}

/**
 * What Magic Edit needs before it starts: a way to reach Claude and a model that listens.
 * With both ready it resolves at once, without showing anything.
 */
export async function prepare(stage: HTMLElement, { signal, always }: SetupOptions): Promise<Setup> {
  const [first, models] = await Promise.all([native.claude.status(), native.whisper.list()]);
  signal.throwIfAborted();
  const ready = bestInstalled(models);
  if (!always && first.using && ready) return { modelId: ready.id };
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => {
      native.whisper.onProgress(null);
      reject(signal.reason);
    }, { once: true });
    showForm(stage, first, models, signal, resolve);
  });
}

function showForm(stage: HTMLElement, first: ClaudeStatus, firstModels: readonly WhisperModel[], signal: AbortSignal, done: (setup: Setup) => void): void {
  let claude = first;
  let models = firstModels;
  let busy = false;
  const problem = h('p', { class: 'export-status is-error', role: 'alert' });
  const key = h('input', { class: 'text', type: 'password', placeholder: 'sk-ant-…', autocomplete: 'off', spellcheck: false, 'aria-label': 'Clave de API de Anthropic' });
  const connection = h('section', { class: 'magic-need' });
  const hearing = h('section', { class: 'magic-need' });
  const start = h('button', { class: 'magic-pill magic-pill-strong magic-start', type: 'button', onclick: () => finish(bestInstalled(models)?.id ?? null) }, 'Empezar');

  const finish = (modelId: string | null) => {
    native.whisper.onProgress(null);
    done({ modelId });
  };

  /** Runs something that takes a while, with the form locked. */
  async function during(work: () => Promise<void>): Promise<void> {
    busy = true;
    problem.textContent = '';
    render();
    try {
      await work();
    } catch (error) {
      console.error(error);
      problem.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      busy = false;
      if (!signal.aborted) render();
    }
  }

  const saveKey = () => during(async () => {
    const saved = await native.claude.setKey(key.value);
    if (!saved.ok) {
      problem.textContent = saved.message ?? 'No he podido guardar la clave.';
      return;
    }
    key.value = '';
    claude = saved.value;
  });

  const way = (id: 'account' | 'key', label: string, note: string, ready: boolean, ...extra: (Node | false)[]) =>
    h('div', { class: `magic-way ${claude.using === id ? 'is-chosen' : ''}` },
      h('label', { class: 'magic-way-head' },
        h('input', { type: 'radio', name: 'claude-way', checked: claude.using === id, disabled: busy || !ready, onchange: () => void during(async () => { claude = await native.claude.use(id); }) }),
        h('span', { class: 'model-name' }, label),
        h('span', { class: `chip ${ready ? 'chip-on' : ''}` }, ready ? 'Listo' : 'Sin conectar')),
      h('p', { class: 'note' }, note),
      ...extra);

  function renderConnection(): void {
    connection.replaceChildren(
      h('h3', null, 'Claude decide el montaje'),
      way('account', 'Claude Code', ACCOUNT_TEXT[claude.account], claude.account === 'ready',
        claude.account !== 'ready' && h('button', { class: 'btn btn-small', type: 'button', disabled: busy, onclick: () => void during(async () => { claude = await native.claude.status(); }) }, 'Volver a comprobar')),
      way('key', 'Clave de API', claude.key
        ? 'Guardada y cifrada en este Mac. Anthropic te cobra el uso a ti.'
        : 'Se crea en platform.claude.com. Anthropic te cobra el uso a ti. La clave se guarda cifrada en este Mac.', claude.key,
      claude.key
        ? h('button', { class: 'btn btn-small', type: 'button', disabled: busy, onclick: () => void during(async () => { claude = await native.claude.removeKey(); }) }, 'Quitar la clave')
        : h('form', { class: 'magic-key', onsubmit: (event: Event) => { event.preventDefault(); void saveKey(); } }, key, h('button', { class: 'btn', type: 'submit', disabled: busy }, 'Guardar'))),
    );
  }

  const bar = h('progress', { class: 'export-bar', max: 1, value: 0, 'aria-label': 'Descarga del modelo' });

  const download = (model: WhisperModel) => during(async () => {
    native.whisper.onProgress((progress) => { if (progress.kind === 'download') bar.value = progress.done / progress.total; });
    const cancel = () => void native.whisper.cancel();
    signal.addEventListener('abort', cancel, { once: true });
    hearing.append(bar);
    const installed = await native.whisper.install(model.id);
    signal.removeEventListener('abort', cancel);
    native.whisper.onProgress(null);
    if (!installed.ok && !installed.cancelled) problem.textContent = installed.message ?? 'No he podido descargar el modelo.';
    models = await native.whisper.list();
  });

  function renderHearing(): void {
    const installed = bestInstalled(models);
    const suggested = models.find((m) => m.id === SUGGESTED_MODEL) ?? models[0];
    hearing.replaceChildren(
      h('h3', null, 'Whisper te escucha'),
      h('p', { class: 'note' }, installed
        ? `Modelo «${installed.name}» instalado. Entiende tu voz y lo que se dice en los clips sin salir de este Mac.`
        : 'Entiende tu voz y lo que se dice en los clips sin salir de este Mac. Se descarga una sola vez y es gratis.'));
    if (installed || !suggested) return;
    hearing.append(h('div', { class: 'magic-row' },
      h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => void download(suggested) }, icon('import'), `Descargar (${megabytes(suggested.bytes)})`),
      h('button', { class: 'btn btn-quiet', type: 'button', disabled: busy || !claude.using, onclick: () => finish(null) }, 'Seguir sin él, escribiendo')));
  }

  function render(): void {
    renderConnection();
    renderHearing();
    if (busy && !bestInstalled(models) && bar.value > 0) hearing.append(bar);
    start.disabled = busy || !claude.using || !bestInstalled(models);
  }

  render();
  stage.replaceChildren(h('div', { class: 'magic-setup' }, h('div', { class: 'magic-ball' }), h('h2', { class: 'magic-line' }, first.using && bestInstalled(firstModels) ? 'Con qué trabajo' : 'Antes de empezar'), connection, hearing, problem, start));
}
