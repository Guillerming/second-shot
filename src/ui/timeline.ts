import { allKeyframeTimes } from '../core/keyframes';
import { clipKind, clipLabel, findSequence, sourceLength, trackKindFor, type ClipKind } from '../core/project';
import { snapTo, snapToFrame, speedLabel } from '../core/time';
import {
  addTrack, clipEnd, findClip, moveClip, removeTrack, sequenceDuration, sourceSpan, timelineTime, trimClip, updateTrack,
} from '../core/timeline';
import type { Clip, Track, TrackKind } from '../core/types';
import { sibling } from '../platform/native';
import { dragState, type AppContext } from './context';
import { clamp, h, icon, iconButton, menuButton, type IconName } from './dom';
import { openTranscribeDialog } from './transcribeDialog';

const MIN_ZOOM = 4;
const MAX_ZOOM = 600;
const SNAP_PIXELS = 8;
const TAIL_SECONDS = 20;
const TICK_STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
const MIN_TICK_PIXELS = 84;
const DOUBLE_CLICK_MS = 400;

const CLIP_ICON: Partial<Record<ClipKind, IconName>> = {
  sphere: 'sphere', image: 'image', title: 'text', adjustment: 'adjust', sequence: 'sequence',
};
const TRACK_ADD: readonly { kind: TrackKind; label: string; title: string }[] = [
  { kind: 'video', label: '+ V', title: 'Añadir pista de vídeo' },
  { kind: 'audio', label: '+ A', title: 'Añadir pista de audio' },
  { kind: 'subtitle', label: '+ S', title: 'Añadir pista de subtítulos' },
];

export function createTimeline(app: AppContext): HTMLElement {
  const { store, media, engine, actions, projectFile } = app;
  const tabs = h('div', { class: 'tl-tabs', role: 'tablist', 'aria-label': 'Secuencias abiertas' });
  const ruler = h('div', { class: 'tl-ruler' });
  const rows = h('div', { class: 'tl-rows' });
  const playhead = h('div', { class: 'tl-playhead' });
  const content = h('div', { class: 'tl-content' }, ruler, rows, playhead);
  const scroller = h('div', { class: 'tl-scroll' }, content);
  const headers = h('div', { class: 'tl-headers' });
  const zoom = h('input', {
    type: 'range', class: 'tl-zoom', min: Math.log(MIN_ZOOM), max: Math.log(MAX_ZOOM), step: 0.01, 'aria-label': 'Zoom de la línea de tiempo',
    oninput: () => setZoom(Math.exp(Number(zoom.value))),
  });
  const root = h('section', { class: 'timeline', 'aria-label': 'Línea de tiempo' },
    h('div', { class: 'tl-toolbar' },
      tabs,
      menuButton('Añadir', 'plus', () => [
        { label: 'Título', onSelect: () => actions.addTitle() },
        { label: 'Subtítulo', onSelect: () => actions.addSubtitle() },
        { label: 'Capa de ajuste', onSelect: () => actions.addAdjustment() },
        null,
        { label: 'Secuencia nueva', onSelect: () => actions.newSequence() },
        { label: 'Anidar la selección', onSelect: () => actions.nestSelection(), disabled: store.ui.selection.length === 0, hint: 'en una secuencia' },
      ]),
      menuButton('Subtítulos', 'subtitle', () => [
        { label: 'Importar .srt…', onSelect: () => void actions.importSrt() },
        { label: 'Exportar .srt…', onSelect: () => void actions.exportSrt(srtPath()) },
        null,
        { label: 'Transcribir el audio…', onSelect: () => openTranscribeDialog(app), hint: 'Whisper' },
      ]),
      h('span', { class: 'tl-divider' }),
      iconButton('cut', 'Cortar en el cursor (S)', () => actions.splitAtPlayhead()),
      iconButton('trash', 'Eliminar (Supr)', () => actions.deleteSelection(false)),
      iconButton('ripple', 'Eliminar y cerrar el hueco (Mayús + Supr)', () => actions.deleteSelection(true)),
      h('span', { class: 'tl-spacer' }),
      iconButton('minus', 'Alejar (−)', () => setZoom(store.ui.pxPerSec / 1.4)),
      zoom,
      iconButton('plus', 'Acercar (+)', () => setZoom(store.ui.pxPerSec * 1.4)),
    ),
    h('div', { class: 'tl-body' }, headers, scroller),
  );

  const pps = () => store.ui.pxPerSec;
  /** Where an exported .srt goes by default: next to the project, named after the sequence. */
  const srtPath = () => {
    const name = `${projectFile.name} - ${store.sequence.name}.srt`;
    return projectFile.path ? sibling(projectFile.path, name) : name;
  };

  const timeAt = (clientX: number) => Math.max(0, (clientX - content.getBoundingClientRect().left) / pps());

  /** Zooms around the playhead so it stays where the eye is. */
  function setZoom(value: number): void {
    const before = engine.time * pps() - scroller.scrollLeft;
    store.setUi({ pxPerSec: clamp(value, MIN_ZOOM, MAX_ZOOM) });
    scroller.scrollLeft = engine.time * pps() - before;
  }

  function clipElement(clip: Clip): HTMLElement {
    const project = store.project;
    const kind = clipKind(project, clip);
    const assetId = clip.source.type === 'asset' ? clip.source.assetId : null;
    const online = kind !== 'missing' && (!assetId || media.isOnline(assetId));
    const thumb = assetId && (kind === 'video' || kind === 'sphere' || kind === 'image') ? media.thumbAt(assetId, clip.in) : null;
    const iconName = CLIP_ICON[kind];
    const diamonds = allKeyframeTimes(clip)
      .filter((t) => t >= clip.in && t <= clip.in + sourceSpan(clip))
      .map((t) => h('i', { class: 'clip-key', style: `left:${(timelineTime(clip, t) - clip.start) * pps()}px` }));
    return h('div', {
      class: `clip clip-${kind} ${store.ui.selection.includes(clip.id) ? 'is-selected' : ''} ${online ? '' : 'is-offline'}`,
      dataset: { clip: clip.id },
      style: `left:${clip.start * pps()}px;width:${clip.duration * pps()}px`,
      title: kind === 'sequence' ? 'Doble clic para abrir la secuencia' : null,
    },
      thumb && h('img', { class: 'clip-thumb', src: thumb, alt: '', draggable: false }),
      h('span', { class: 'clip-name' }, iconName && icon(iconName), clip.masks.length > 0 && icon('mask'), clipLabel(project, clip),
        clip.speed !== 1 && h('b', { class: 'clip-speed' }, speedLabel(clip.speed))),
      ...diamonds,
      h('i', { class: 'clip-handle clip-handle-start', dataset: { edge: 'start' } }),
      h('i', { class: 'clip-handle clip-handle-end', dataset: { edge: 'end' } }),
    );
  }

  function trackHeader(track: Track): HTMLElement {
    const isAudio = track.kind === 'audio';
    const off = isAudio ? 'muted' : 'eyeOff';
    const on = isAudio ? 'sound' : 'eye';
    const label = isAudio ? (track.muted ? 'Activar pista' : 'Silenciar pista') : (track.muted ? 'Mostrar pista' : 'Ocultar pista');
    const used = store.sequence.clips.some((c) => c.trackId === track.id);
    return h('div', { class: `tl-header tl-header-${track.kind} ${track.muted ? 'is-muted' : ''}` },
      h('span', { class: 'tl-header-name' }, track.name),
      iconButton('close', used ? `Eliminar la pista ${track.name} y sus clips` : `Eliminar la pista ${track.name}`,
        () => actions.edit((s) => removeTrack(s, track.id)), 'tl-header-remove'),
      iconButton(track.muted ? off : on, label, () => actions.edit((s) => updateTrack(s, track.id, { muted: !track.muted }))),
    );
  }

  function renderTabs(): void {
    const open = store.ui.tabs.flatMap((id) => findSequence(store.project, id) ?? []);
    tabs.replaceChildren(...open.map((sequence) => {
      const active = sequence.id === store.sequence.id;
      return h('div', { class: `tl-tab ${active ? 'is-active' : ''}` },
        h('button', { class: 'tl-tab-name', type: 'button', role: 'tab', 'aria-selected': String(active), onclick: () => store.openSequence(sequence.id) },
          icon('sequence'), sequence.name),
        open.length > 1 && iconButton('close', `Cerrar la pestaña de ${sequence.name}`, () => store.closeTab(sequence.id), 'tl-tab-close'),
      );
    }));
  }

  function renderRuler(width: number): void {
    const step = TICK_STEPS.find((s) => s * pps() >= MIN_TICK_PIXELS) ?? 600;
    const ticks: HTMLElement[] = [];
    for (let t = 0; t * pps() < width; t += step) {
      const minutes = Math.floor(t / 60);
      const seconds = t - minutes * 60;
      const label = `${minutes}:${seconds < 10 ? '0' : ''}${Number.isInteger(step) ? seconds : seconds.toFixed(2).replace(/0$/, '')}`;
      ticks.push(h('span', { class: 'tl-tick', style: `left:${t * pps()}px` }, label));
    }
    ruler.replaceChildren(...ticks);
  }

  function render(): void {
    const sequence = store.sequence;
    const width = Math.max(scroller.clientWidth, (sequenceDuration(sequence) + TAIL_SECONDS) * pps());
    content.style.width = `${width}px`;
    zoom.value = String(Math.log(pps()));
    renderTabs();
    renderRuler(width);
    rows.replaceChildren(...sequence.tracks.map((track) =>
      h('div', { class: `tl-track tl-track-${track.kind} ${track.muted ? 'is-muted' : ''}`, dataset: { track: track.id, kind: track.kind } },
        ...sequence.clips.filter((c) => c.trackId === track.id).map(clipElement))));
    headers.replaceChildren(
      h('div', { class: 'tl-header-top' },
        ...TRACK_ADD.map(({ kind, label, title }) =>
          h('button', { class: 'btn btn-quiet btn-small', type: 'button', title, onclick: () => actions.edit((s) => addTrack(s, kind)) }, label)),
      ),
      ...sequence.tracks.map(trackHeader),
    );
    placePlayhead();
  }

  function placePlayhead(): void {
    const x = engine.time * pps();
    playhead.style.transform = `translateX(${x}px)`;
    if (!engine.playing) return;
    const { scrollLeft, clientWidth } = scroller;
    if (x > scrollLeft + clientWidth - 40 || x < scrollLeft) scroller.scrollLeft = x - 80;
  }

  /** Times worth snapping to: the playhead, the origin and every other clip's edges. */
  function snapPoints(ignoreId: string): number[] {
    const edges = store.sequence.clips.filter((c) => c.id !== ignoreId).flatMap((c) => [c.start, clipEnd(c)]);
    return [0, engine.time, ...edges];
  }

  function trackUnder(clientY: number, fallback: string): string {
    const row = [...rows.children].find((el) => {
      const box = el.getBoundingClientRect();
      return clientY >= box.top && clientY < box.bottom;
    }) as HTMLElement | undefined;
    return row?.dataset.track ?? fallback;
  }

  function drag(onMove: (event: PointerEvent) => void): void {
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  }

  let lastPress = { clipId: '', at: 0 };
  content.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    const clipNode = target.closest<HTMLElement>('.clip');
    const clip = clipNode && findClip(store.sequence, clipNode.dataset.clip ?? '');
    const tolerance = SNAP_PIXELS / pps();
    const { fps } = store.sequence;
    event.preventDefault();
    // preventDefault keeps focus where it was; release it so shortcuts stop going to a field.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();

    if (!clip) {
      if (!target.closest('.tl-ruler') && store.ui.selection.length > 0) store.setUi({ selection: [], maskId: null });
      const scrub = (e: PointerEvent) => engine.seek(snapToFrame(timeAt(e.clientX), fps));
      scrub(event);
      drag(scrub);
      return;
    }

    // The rows are drawn again on every selection, so the browser's own double click never
    // lands twice on the same element: it is told apart here, by clip and by time.
    const again = lastPress.clipId === clip.id && event.timeStamp - lastPress.at < DOUBLE_CLICK_MS;
    lastPress = { clipId: clip.id, at: event.timeStamp };
    if (again && clip.source.type === 'sequence') {
      actions.openSequence(clip.source.sequenceId);
      return;
    }

    const selection = event.shiftKey
      ? (store.ui.selection.includes(clip.id) ? store.ui.selection.filter((id) => id !== clip.id) : [...store.ui.selection, clip.id])
      : store.ui.selection.includes(clip.id) ? store.ui.selection : [clip.id];
    store.setUi({ selection, ...(selection[0] === store.ui.selection[0] ? {} : { maskId: null }) });
    store.begin();
    const points = snapPoints(clip.id);
    const edge = target.dataset.edge as 'start' | 'end' | undefined;

    if (edge) {
      const length = sourceLength(store.project, clip);
      drag((e) => store.mutate(store.onSequence((s) =>
        trimClip(s, clip.id, edge, snapTo(snapToFrame(timeAt(e.clientX), fps), points, tolerance), length))));
      return;
    }
    const grab = timeAt(event.clientX) - clip.start;
    drag((e) => {
      const wanted = snapToFrame(timeAt(e.clientX) - grab, fps);
      const byStart = snapTo(wanted, points, tolerance);
      const byEnd = snapTo(wanted + clip.duration, points, tolerance) - clip.duration;
      const start = byStart !== wanted ? byStart : byEnd;
      store.mutate(store.onSequence((s) => moveClip(s, clip.id, trackUnder(e.clientY, clip.trackId), start)));
    });
  });

  content.addEventListener('dragover', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.tl-track');
    const { source } = dragState;
    if (!row || !source || row.dataset.kind !== trackKindFor(store.project, source)) return;
    event.preventDefault();
  });
  content.addEventListener('drop', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.tl-track');
    if (!row || !dragState.source) return;
    event.preventDefault();
    actions.addToTimeline(dragState.source, row.dataset.track, snapToFrame(timeAt(event.clientX), store.sequence.fps));
  });
  scroller.addEventListener('wheel', (event) => {
    if (!event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    setZoom(pps() * Math.exp(-event.deltaY * 0.01));
  }, { passive: false });

  new ResizeObserver(render).observe(scroller);
  store.subscribe(render);
  media.onChange(render);
  engine.onChange(placePlayhead);
  render();
  return root;
}
