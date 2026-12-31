import { activeConnection, type ApiId, type Connection, type MagicSettings } from '../core/magic/connection';
import { bestInstalled } from '../media/speech';
import { native, type NativeOutcome, type WhisperModel } from '../platform/native';
import { h, icon } from './dom';

const SUGGESTED_MODEL = 'base';
const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

export interface Setup {
  readonly connection: Connection;
  /** The model that listens. Null when the user went on without one. */
  readonly modelId: string | null;
}

export interface SetupOptions {
  readonly signal: AbortSignal;
  /** Shows the form even when everything is ready, to change something. */
  readonly always: boolean;
}

/**
 * What Magic Edit needs before it starts: a connected provider and a model that listens.
 * With both ready it resolves at once, without showing anything.
 */
export async function prepare(stage: HTMLElement, { signal, always }: SetupOptions): Promise<Setup> {
  const [first, models] = await Promise.all([native.magic.status(), native.whisper.list()]);
  signal.throwIfAborted();
  const ready = bestInstalled(models);
  const connection = activeConnection(first);
  if (!always && connection && ready) return { modelId: ready.id, connection };
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => {
      native.whisper.onProgress(null);
      reject(signal.reason);
    }, { once: true });
    showForm(stage, first, models, signal, resolve);
  });
}

function showForm(stage: HTMLElement, first: MagicSettings, firstModels: readonly WhisperModel[], signal: AbortSignal, done: (setup: Setup) => void): void {
  let settings = first;
  let models = firstModels;
  let busy = false;
  const problem = h('p', { class: 'export-status is-error', role: 'alert' });
  const connection = h('section', { class: 'magic-need' });
  const hearing = h('section', { class: 'magic-need' });
  const start = h('button', { class: 'magic-pill magic-pill-strong magic-start', type: 'button', onclick: () => finish(bestInstalled(models)?.id ?? null) }, 'Empezar');

  const finish = (modelId: string | null) => {
    native.whisper.onProgress(null);
    const current = activeConnection(settings);
    if (current) done({ modelId, connection: current });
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

  function update(work: () => Promise<NativeOutcome<MagicSettings>>): void {
    void during(async () => {
      const result = await work();
      if (result.ok) settings = result.value;
      else problem.textContent = result.message ?? 'No he podido guardar el cambio.';
    });
  }

  function keyForm(id: ApiId): HTMLElement {
    const company = id === 'claude' ? 'Anthropic' : 'OpenAI';
    const key = h('input', { class: 'text', type: 'password', required: true, disabled: busy, autocomplete: 'off', spellcheck: false,
      placeholder: id === 'claude' ? 'sk-ant-…' : 'sk-…', 'aria-label': `Clave de API de ${company}` });
    return h('form', { class: 'magic-key', onsubmit: (event: Event) => {
      event.preventDefault();
      const value = key.value;
      key.value = '';
      update(() => native.magic.setKey(id, value));
    } }, key, h('button', { class: 'btn', type: 'submit', disabled: busy }, 'Guardar y activar'));
  }

  function way({ id, label, ready, saved }: Connection): HTMLElement {
    const chosen = settings.selected === id && ready;
    const row = h('div', { class: `magic-way ${chosen ? 'is-chosen' : ''}` },
      h('label', { class: 'magic-way-head' },
        h('input', { type: 'radio', name: 'connection', checked: chosen, disabled: busy || !ready,
          onchange: () => update(() => native.magic.use(id)) }),
        h('span', { class: 'model-name' }, label),
        h('span', { class: `chip ${ready ? 'chip-on' : ''}` }, chosen ? 'Activa' : ready ? 'Disponible' : 'Sin conectar')));
    if (id === 'claude' || id === 'openai') {
      const site = id === 'claude' ? 'platform.claude.com' : 'platform.openai.com';
      if (saved) {
        row.append(h('p', { class: 'note' }, ready ? 'Clave cifrada en este Mac.' : 'El llavero no está disponible.'),
          h('button', { class: 'btn btn-small', type: 'button', disabled: busy, onclick: () => update(() => native.magic.removeKey(id)) }, 'Quitar la clave'));
      } else {
        row.append(h('p', { class: 'note' }, `Crea tu clave en ${site}.`), keyForm(id));
      }
    } else if (!ready) {
      row.append(h('p', { class: 'note' }, 'Comprueba la instalación y la sesión en este Mac.'),
        h('button', { class: 'btn btn-small', type: 'button', disabled: busy,
          onclick: () => void during(async () => { settings = await native.magic.status(); }) }, 'Volver a comprobar'));
    }
    return row;
  }

  function renderConnection(): void {
    connection.replaceChildren(
      h('h3', null, 'Elige una conexión para Magic Edit'),
      h('p', { class: 'note' }, 'La misma conexión se usa cuando un agente pide un montaje. Las claves se cifran en este Mac. Cada proveedor factura su API por separado.'),
      ...settings.connections.map(way));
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
    if (installed) return;
    hearing.append(h('div', { class: 'magic-row' },
      suggested && h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => void download(suggested) }, icon('import'), `Descargar (${megabytes(suggested.bytes)})`),
      h('button', { class: 'btn btn-quiet', type: 'button', disabled: busy || !activeConnection(settings), onclick: () => finish(null) }, 'Seguir sin él, escribiendo')));
  }

  function render(): void {
    renderConnection();
    renderHearing();
    if (busy && !bestInstalled(models) && bar.value > 0) hearing.append(bar);
    start.hidden = !bestInstalled(models);
    start.disabled = busy || !activeConnection(settings);
  }

  render();
  stage.replaceChildren(h('div', { class: 'magic-setup' }, h('div', { class: 'magic-ball' }), h('h2', { class: 'magic-line' }, 'Ajustes de Magic Edit'), connection, hearing, problem, start));
}
