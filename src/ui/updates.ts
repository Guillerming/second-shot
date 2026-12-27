import { native, type NativeOutcome, type UpdateProgress } from '../platform/native';
import { h, toast } from './dom';

/** What a check found: the version published, whether it is newer, and the size of its download for this Mac. */
interface Found {
  readonly latest: string;
  readonly newer: boolean;
  readonly bytes: number | null;
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

/** The answer of the last check. The badge in the top bar and the dialog both show it. */
let found: Found | null = null;
const watchers = new Set<() => void>();

async function check(): Promise<NativeOutcome<Found>> {
  const outcome = await native.updates.check();
  if (outcome.ok) {
    found = outcome.value;
    for (const watcher of watchers) watcher();
  }
  return outcome;
}

/**
 * The version that is running, in the top bar. It is also the way in to updates: it opens
 * the dialog, and it turns into an invitation when a newer version is published.
 */
export function createVersionBadge(): HTMLElement {
  const badge = h('button', { class: 'version', type: 'button', onclick: () => void openUpdateDialog() });
  const paint = () => {
    const newer = found?.newer ? found.latest : null;
    badge.textContent = newer ? `Actualizar a ${newer}` : native.version;
    badge.classList.toggle('has-update', newer !== null);
    badge.title = newer
      ? `Tienes la versión ${native.version} y ya está publicada la ${newer}.`
      : `Versión ${native.version}. Pulsa para buscar actualizaciones.`;
  };
  watchers.add(paint);
  paint();
  void native.updates.status().then(async ({ auto, unattended }) => {
    if (!auto || !unattended) return;
    // Quiet when it fails: being offline at launch is not news.
    const outcome = await check();
    if (outcome.ok && outcome.value.newer) toast(`Hay una versión nueva de Second Shot: la ${outcome.value.latest}.`);
  });
  return badge;
}

/** Says which version is installed and which is published, and installs the newer one when asked. */
export async function openUpdateDialog(): Promise<void> {
  const { auto, blocked } = await native.updates.status();
  const published = h('dd', null, '…');
  const status = h('p', { class: 'export-status', role: 'status' }, 'Buscando…');
  const bar = h('progress', { class: 'export-bar', max: 1, value: 0, hidden: true });
  const reason = h('p', { class: 'note note-warn', hidden: true }, blocked ?? '');
  const how = h('p', { class: 'note', hidden: true }, 'Se descarga de GitHub, se comprueba que es el archivo publicado y Second Shot se reinicia ya con la versión nueva. Tu proyecto se guarda antes de reiniciar.');
  const autoBox = h('input', { type: 'checkbox', checked: auto, onchange: () => void native.updates.setAuto(autoBox.checked) });
  const notes = h('button', { class: 'btn', type: 'button', hidden: true, onclick: () => void native.updates.openReleases() }, 'Ver novedades');
  const closeButton = h('button', { class: 'btn', type: 'button' }, 'Cerrar');
  const install = h('button', { class: 'btn btn-accent', type: 'button', hidden: true });
  const dialog = h('dialog', { class: 'dialog' },
    h('h2', null, 'Actualizaciones'),
    h('dl', { class: 'facts' }, h('dt', null, 'Instalada'), h('dd', null, native.version), h('dt', null, 'Publicada'), published),
    status, bar, how, reason,
    h('label', { class: 'check' }, autoBox, 'Buscar actualizaciones al abrir la app'),
    h('div', { class: 'dialog-actions' }, notes, closeButton, install),
  );

  let installing = false;
  /** Past the point where the new app is already in place: there is nothing left to cancel. */
  let committed = false;
  const fail = (message: string) => {
    status.textContent = message;
    status.classList.add('is-error');
  };
  const close = (event?: Event) => {
    if (committed) {
      event?.preventDefault();
      return;
    }
    if (installing) void native.updates.cancel();
    native.updates.onProgress(null);
    dialog.close();
    dialog.remove();
  };
  closeButton.addEventListener('click', () => close());
  dialog.addEventListener('cancel', close);

  function show(result: Found): void {
    published.textContent = result.bytes === null ? result.latest : `${result.latest} · ${megabytes(result.bytes)}`;
    notes.hidden = false;
    if (!result.newer) {
      status.textContent = 'Tienes la última versión.';
      return;
    }
    status.textContent = `Hay una versión nueva: la ${result.latest}.`;
    if (result.bytes === null) {
      fail('Esa versión no trae descarga para este Mac.');
      return;
    }
    install.hidden = false;
    if (blocked) {
      // The app cannot replace itself here: the way out is the installer, by hand.
      reason.hidden = false;
      install.textContent = 'Abrir la página de descargas';
      install.onclick = () => void native.updates.openReleases();
      return;
    }
    how.hidden = false;
    install.textContent = `Descargar ${megabytes(result.bytes)} e instalar`;
    install.onclick = () => void run();
  }

  const onProgress = (progress: UpdateProgress) => {
    if (progress.kind === 'download') {
      bar.value = progress.done / progress.total;
      status.textContent = `Descargando: ${megabytes(progress.done)} de ${megabytes(progress.total)}`;
      return;
    }
    bar.removeAttribute('value');
    status.textContent = progress.stage === 'unpacking' ? 'Preparando la versión nueva…' : 'Reiniciando…';
    if (progress.stage === 'restarting') {
      committed = true;
      closeButton.disabled = true;
    }
  };

  async function run(): Promise<void> {
    installing = true;
    install.disabled = true;
    closeButton.textContent = 'Cancelar';
    bar.hidden = false;
    bar.value = 0;
    status.classList.remove('is-error');
    status.textContent = 'Preparando…';
    native.updates.onProgress(onProgress);
    // When it goes well the app restarts and this never comes back.
    const outcome = await native.updates.install();
    if (outcome.ok) return;
    installing = false;
    install.disabled = false;
    closeButton.textContent = 'Cerrar';
    bar.hidden = true;
    if (outcome.cancelled) status.textContent = 'Actualización cancelada. La app sigue como estaba.';
    else fail(outcome.message ?? 'La actualización falló.');
  }

  document.body.append(dialog);
  dialog.showModal();
  const outcome = await check();
  if (outcome.ok) show(outcome.value);
  else fail(outcome.message ?? 'No he podido consultar las versiones publicadas.');
}
