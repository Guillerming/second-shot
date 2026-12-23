import { sequenceDuration } from '../core/project';
import { shortDuration } from '../core/time';
import { exportSequence, suggestedBitrate } from '../export/exporter';
import { baseName, native, sibling } from '../platform/native';
import type { AppContext } from './context';
import { h, icon, toast } from './dom';

const QUALITIES = [
  { label: 'Ligera', factor: 0.5 },
  { label: 'Equilibrada', factor: 1 },
  { label: 'Alta', factor: 2 },
] as const;

const megabits = (bits: number) => `${(bits / 1e6).toFixed(bits < 1e7 ? 1 : 0)} Mbps`;
const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(bytes < 1e8 ? 1 : 0)} MB`;

export function openExportDialog(app: AppContext): void {
  const { store, media, engine, projectFile } = app;
  const project = store.project;
  const { width, height, fps } = project.sequence;
  const duration = sequenceDuration(project);
  if (duration <= 0) {
    toast('No hay nada que exportar: la línea de tiempo está vacía.');
    return;
  }
  engine.pause();

  const base = suggestedBitrate(width, height, fps);
  const quality = h('select', { class: 'select' },
    ...QUALITIES.map((q, i) => h('option', { value: String(i), selected: i === 1 }, `${q.label} · ${megabits(base * q.factor)}`)));
  const estimate = h('p', { class: 'note' });
  const bitrate = () => base * QUALITIES[Number(quality.value)].factor;
  const updateEstimate = () => { estimate.textContent = `Tamaño aproximado: ${megabytes(((bitrate() + 192_000) * duration) / 8)}.`; };
  quality.addEventListener('change', updateEstimate);
  updateEstimate();

  const bar = h('progress', { class: 'export-bar', max: 1, value: 0, hidden: true });
  const status = h('p', { class: 'export-status', role: 'status' });
  const startButton = h('button', { class: 'btn btn-accent', type: 'button' }, icon('export'), 'Exportar MP4');
  const cancelButton = h('button', { class: 'btn', type: 'button' }, 'Cerrar');
  const offline = project.assets.filter((a) => !media.isOnline(a.id)).length;

  const dialog = h('dialog', { class: 'dialog' },
    h('h2', null, 'Exportar'),
    h('dl', { class: 'facts' },
      h('dt', null, 'Tamaño'), h('dd', null, `${width} × ${height}`),
      h('dt', null, 'Fotogramas'), h('dd', null, `${fps} por segundo`),
      h('dt', null, 'Duración'), h('dd', null, shortDuration(duration)),
      h('dt', null, 'Formato'), h('dd', null, 'MP4 · H.264 + AAC'),
    ),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Calidad'), quality),
    estimate,
    offline > 0 && h('p', { class: 'note note-warn' }, `Faltan ${offline} archivo(s): sus clips saldrán en negro.`),
    bar, status,
    h('div', { class: 'dialog-actions' }, cancelButton, startButton),
  );

  let abort: AbortController | null = null;
  const close = () => { abort?.abort(); dialog.close(); dialog.remove(); };
  cancelButton.addEventListener('click', close);
  dialog.addEventListener('cancel', close);

  startButton.addEventListener('click', async () => {
    const fileName = `${projectFile.name}.mp4`;
    const path = await native.saveDialog({
      title: 'Exportar vídeo',
      // Next to the project when it has a file; otherwise wherever the system last saved.
      defaultPath: projectFile.path ? sibling(projectFile.path, fileName) : fileName,
      filters: [{ name: 'Vídeo MP4', extensions: ['mp4'] }],
    });
    if (!path) return;
    abort = new AbortController();
    startButton.disabled = true;
    quality.disabled = true;
    cancelButton.textContent = 'Cancelar';
    bar.hidden = false;
    const startedAt = performance.now();
    try {
      await exportSequence(project, media, {
        bitrate: bitrate(),
        path,
        signal: abort.signal,
        onProgress: (fraction) => {
          bar.value = fraction;
          const elapsed = (performance.now() - startedAt) / 1000;
          const left = fraction > 0.02 ? (elapsed / fraction) * (1 - fraction) : null;
          status.textContent = `${Math.round(fraction * 100)} %${left === null ? '' : ` · quedan unos ${shortDuration(left)}`}`;
        },
      });
      const seconds = (performance.now() - startedAt) / 1000;
      const size = await native.fileSize(path);
      status.textContent = `«${baseName(path)}» listo en ${shortDuration(seconds)}${size === null ? '' : ` · ${megabytes(size)}`}.`;
      startButton.replaceWith(h('button', { class: 'btn btn-accent', type: 'button', onclick: () => void native.reveal(path) }, 'Mostrar en Finder'));
      dialog.dataset.done = 'true';
    } catch (error) {
      if ((error as DOMException).name === 'AbortError') return;
      console.error(error);
      status.textContent = `La exportación falló: ${(error as Error).message}`;
      status.classList.add('is-error');
      startButton.disabled = false;
      quality.disabled = false;
    } finally {
      abort = null;
      cancelButton.textContent = 'Cerrar';
    }
  });

  document.body.append(dialog);
  dialog.showModal();
}
