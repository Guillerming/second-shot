import { updateSequence } from '../core/project';
import { addCues } from '../core/subtitles';
import { shortDuration } from '../core/time';
import { sequenceDuration } from '../core/timeline';
import { collectVoices } from '../media/audio';
import { bestInstalled, transcribeSequence } from '../media/speech';
import { native, type WhisperModel, type WhisperOutcome, type WhisperProgress } from '../platform/native';
import type { AppContext } from './context';
import { h, icon, toast } from './dom';

const DEFAULT_MODEL = 'base';
const LANGUAGES: readonly (readonly [string, string])[] = [
  ['', 'Detectar el idioma'], ['es', 'Español'], ['en', 'Inglés'], ['pt', 'Portugués'], ['ca', 'Catalán'], ['gl', 'Gallego'],
  ['eu', 'Euskera'], ['fr', 'Francés'], ['it', 'Italiano'], ['de', 'Alemán'],
];

const LANGUAGE_NAMES = new Intl.DisplayNames('es', { type: 'language' });

const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

/**
 * Speech to subtitles with Whisper, an add-on that is downloaded the first time it is
 * asked for. The dialog says what each model weighs before anything is fetched; from then
 * on it works offline, on this machine, and the audio never leaves it.
 */
export function openTranscribeDialog(app: AppContext): void {
  const { store, media, engine } = app;
  const project = store.project;
  const sequence = store.sequence;
  const duration = sequenceDuration(sequence);
  if (collectVoices(project, sequence, (id) => media.isOnline(id)).length === 0) {
    toast('Esta secuencia no tiene audio que transcribir.');
    return;
  }
  engine.pause();

  let models: WhisperModel[] = [];
  /** Empty until the list arrives; then the best model already installed, or the suggested one. */
  let chosen = '';
  let running: AbortController | null = null;
  let startedAt = 0;

  const list = h('div', { class: 'model-list', role: 'radiogroup', 'aria-label': 'Modelo' });
  const language = h('select', { class: 'select' }, ...LANGUAGES.map(([value, label]) => h('option', { value }, label)));
  const bar = h('progress', { class: 'export-bar', max: 1, value: 0, hidden: true });
  const status = h('p', { class: 'export-status', role: 'status' });
  const start = h('button', { class: 'btn btn-accent', type: 'button' });
  const cancel = h('button', { class: 'btn', type: 'button' }, 'Cerrar');
  const dialog = h('dialog', { class: 'dialog dialog-wide' },
    h('h2', null, 'Transcribir el audio'),
    h('p', { class: 'note' }, `Whisper escucha el audio de «${sequence.name}» (${shortDuration(duration)}) y lo convierte en subtítulos, en una pista nueva. Es un complemento opcional: el modelo se descarga una sola vez, es gratis y se ejecuta en tu Mac. El audio no sale del equipo.`),
    list,
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Idioma del audio'), language),
    bar, status,
    h('div', { class: 'dialog-actions' }, cancel, start),
  );

  const current = () => models.find((m) => m.id === chosen);

  function render(): void {
    const busy = running !== null;
    list.replaceChildren(...models.map((model) => {
      const radio = h('input', { type: 'radio', name: 'whisper-model', value: model.id, checked: model.id === chosen, disabled: busy,
        onchange: () => { chosen = model.id; render(); } });
      return h('label', { class: `model-row ${model.id === chosen ? 'is-chosen' : ''}` },
        radio,
        h('span', { class: 'model-name' }, model.name),
        h('span', { class: 'model-size' }, megabytes(model.bytes)),
        h('span', { class: `chip ${model.installed ? 'chip-on' : ''}` }, model.installed ? 'Instalado' : 'Sin descargar'),
        h('span', { class: 'model-note' }, model.note),
        model.installed && !busy && h('button', { class: 'btn btn-quiet btn-small model-remove', type: 'button', onclick: (event: Event) => {
          event.preventDefault();
          void remove(model);
        } }, icon('trash'), 'Quitar'),
      );
    }));
    const model = current();
    start.replaceChildren(icon(model?.installed ? 'mic' : 'import'), model?.installed ? 'Transcribir' : `Descargar ${model ? megabytes(model.bytes) : ''} y transcribir`);
    start.disabled = busy || !model;
    language.disabled = busy;
    cancel.textContent = busy ? 'Cancelar' : 'Cerrar';
  }

  async function refresh(): Promise<void> {
    models = await native.whisper.list();
    if (!current()) chosen = (bestInstalled(models) ?? models.find((m) => m.id === DEFAULT_MODEL) ?? models[0])?.id ?? '';
    render();
  }

  async function remove(model: WhisperModel): Promise<void> {
    const result = await native.whisper.uninstall(model.id);
    if (!result.ok) fail(result);
    await refresh();
  }

  function fail(result: WhisperOutcome<unknown>): void {
    if (result.ok) return;
    status.textContent = result.cancelled ? 'Cancelado.' : (result.message ?? 'Algo falló.');
    status.classList.toggle('is-error', !result.cancelled);
  }

  function onProgress(progress: WhisperProgress): void {
    if (progress.kind === 'stage') {
      bar.removeAttribute('value');
      status.textContent = progress.stage === 'loading' ? 'Cargando el modelo…' : 'Escuchando…';
      if (progress.stage === 'listening') startedAt = performance.now();
      return;
    }
    const fraction = progress.total > 0 ? progress.done / progress.total : 0;
    bar.value = fraction;
    if (progress.kind === 'download') {
      status.textContent = `Descargando el modelo: ${megabytes(progress.done)} de ${megabytes(progress.total)}`;
      return;
    }
    const elapsed = (performance.now() - startedAt) / 1000;
    const left = fraction > 0.03 ? (elapsed / fraction) * (1 - fraction) : null;
    status.textContent = `Transcribiendo: ${Math.round(fraction * 100)} %${left === null ? '' : ` · quedan unos ${shortDuration(left)}`}`;
  }

  /** Runs the whole thing. Resolves to true when the subtitles were added. */
  async function transcribe(signal: AbortSignal): Promise<boolean> {
    const model = current();
    if (!model) return false;
    if (!model.installed) {
      status.textContent = 'Descargando el modelo…';
      const installed = await native.whisper.install(model.id);
      await refresh();
      if (!installed.ok) {
        fail(installed);
        return false;
      }
    }
    const heard = await transcribeSequence(project, sequence, media, {
      modelId: model.id,
      language: language.value || null,
      signal,
      onMixing: () => {
        bar.removeAttribute('value');
        status.textContent = 'Preparando el audio…';
      },
    });
    if (!heard.ok) {
      fail(heard);
      return false;
    }
    const { cues, language: spoken } = heard.value;
    if (cues.length === 0) {
      status.textContent = 'No he oído nada que transcribir.';
      return false;
    }
    // The sequence the dialog was opened on, even if another one is on the timeline by now.
    store.commit((p) => updateSequence(p, sequence.id, (s) => addCues(s, cues).sequence));
    // Said only when the model chose the language itself: that is the choice worth checking.
    const detected = !language.value && spoken ? ` Idioma detectado: ${LANGUAGE_NAMES.of(spoken) ?? spoken}.` : '';
    toast(`${cues.length} subtítulos en una pista nueva.${detected} Repásalos: una transcripción automática siempre trae algún error.`);
    return true;
  }

  const stop = (controller: AbortController) => {
    controller.abort();
    // Covers the download of the model; a transcription stops with its signal.
    void native.whisper.cancel();
  };
  const close = () => {
    // Only what this dialog started: an agent may be transcribing on its own.
    if (running) stop(running);
    native.whisper.onProgress(null);
    dialog.close();
    dialog.remove();
  };
  cancel.addEventListener('click', () => {
    if (!running) {
      close();
      return;
    }
    stop(running);
  });
  dialog.addEventListener('cancel', close);

  start.addEventListener('click', async () => {
    running = new AbortController();
    status.classList.remove('is-error');
    bar.hidden = false;
    bar.value = 0;
    native.whisper.onProgress(onProgress);
    native.blockSleep(true);
    render();
    let done = false;
    try {
      done = await transcribe(running.signal);
    } catch (error) {
      if ((error as DOMException).name !== 'AbortError') {
        console.error(error);
        status.textContent = `No pude transcribir: ${(error as Error).message}`;
        status.classList.add('is-error');
      }
    } finally {
      native.blockSleep(false);
      running = null;
      bar.hidden = true;
      if (dialog.isConnected) render();
    }
    if (done) close();
  });

  document.body.append(dialog);
  dialog.showModal();
  render();
  void refresh();
}
