import { allKeyframeTimes } from '../core/keyframes';
import {
  addTrack, clipEnd, findAsset, findClip, moveClip, sequenceDuration, trimClip, updateTrack,
} from '../core/project';
import { snapTo, snapToFrame } from '../core/time';
import type { Clip, Track } from '../core/types';
import { dragState, type AppContext } from './context';
import { clamp, h, icon, iconButton } from './dom';

const MIN_ZOOM = 4;
const MAX_ZOOM = 600;
const SNAP_PIXELS = 8;
const TAIL_SECONDS = 20;
const TICK_STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
const MIN_TICK_PIXELS = 84;

export function createTimeline(app: AppContext): HTMLElement {
  const { store, media, engine, actions } = app;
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
  const timeAt = (clientX: number) => Math.max(0, (clientX - content.getBoundingClientRect().left) / pps());

  /** Zooms around the playhead so it stays where the eye is. */
  function setZoom(value: number): void {
    const before = engine.time * pps() - scroller.scrollLeft;
    store.setUi({ pxPerSec: clamp(value, MIN_ZOOM, MAX_ZOOM) });
    scroller.scrollLeft = engine.time * pps() - before;
  }

  function clipElement(clip: Clip): HTMLElement {
    const asset = findAsset(store.project, clip.assetId);
    const online = !!asset && media.isOnline(asset.id);
    const type = !asset || asset.kind === 'audio' ? 'audio' : asset.projection === 'flat' ? 'flat' : '360';
    const thumb = asset?.kind === 'video' ? media.thumbAt(asset.id, clip.in) : null;
    const diamonds = allKeyframeTimes(clip)
      .filter((t) => t >= clip.in && t <= clip.in + clip.duration)
      .map((t) => h('i', { class: 'clip-key', style: `left:${(t - clip.in) * pps()}px` }));
    return h('div', {
      class: `clip clip-${type} ${store.ui.selection.includes(clip.id) ? 'is-selected' : ''} ${online ? '' : 'is-offline'}`,
      dataset: { clip: clip.id },
      style: `left:${clip.start * pps()}px;width:${clip.duration * pps()}px`,
    },
      thumb && h('img', { class: 'clip-thumb', src: thumb, alt: '', draggable: false }),
      h('span', { class: 'clip-name' }, type === '360' && icon('sphere'), asset?.name ?? 'Medio eliminado'),
      ...diamonds,
      h('i', { class: 'clip-handle clip-handle-start', dataset: { edge: 'start' } }),
      h('i', { class: 'clip-handle clip-handle-end', dataset: { edge: 'end' } }),
    );
  }

  function trackHeader(track: Track): HTMLElement {
    const isVideo = track.kind === 'video';
    const off = isVideo ? 'eyeOff' : 'muted';
    const on = isVideo ? 'eye' : 'sound';
    const label = isVideo ? (track.muted ? 'Mostrar pista' : 'Ocultar pista') : (track.muted ? 'Activar pista' : 'Silenciar pista');
    return h('div', { class: `tl-header tl-header-${track.kind} ${track.muted ? 'is-muted' : ''}` },
      h('span', { class: 'tl-header-name' }, track.name),
      iconButton(track.muted ? off : on, label, () => store.commit((p) => updateTrack(p, track.id, { muted: !track.muted }))),
    );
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
    const project = store.project;
    const width = Math.max(scroller.clientWidth, (sequenceDuration(project) + TAIL_SECONDS) * pps());
    content.style.width = `${width}px`;
    zoom.value = String(Math.log(pps()));
    renderRuler(width);
    rows.replaceChildren(...project.tracks.map((track) =>
      h('div', { class: `tl-track tl-track-${track.kind} ${track.muted ? 'is-muted' : ''}`, dataset: { track: track.id, kind: track.kind } },
        ...project.clips.filter((c) => c.trackId === track.id).map(clipElement))));
    headers.replaceChildren(
      h('div', { class: 'tl-header-top' },
        h('button', { class: 'btn btn-quiet btn-small', type: 'button', title: 'Añadir pista de vídeo', onclick: () => store.commit((p) => addTrack(p, 'video')) }, '+ V'),
        h('button', { class: 'btn btn-quiet btn-small', type: 'button', title: 'Añadir pista de audio', onclick: () => store.commit((p) => addTrack(p, 'audio')) }, '+ A'),
      ),
      ...project.tracks.map(trackHeader),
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
    const edges = store.project.clips.filter((c) => c.id !== ignoreId).flatMap((c) => [c.start, clipEnd(c)]);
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

  content.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    const clipNode = target.closest<HTMLElement>('.clip');
    const clip = clipNode && findClip(store.project, clipNode.dataset.clip ?? '');
    const tolerance = SNAP_PIXELS / pps();
    const { fps } = store.project.sequence;
    event.preventDefault();
    // preventDefault keeps focus where it was; release it so shortcuts stop going to a field.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();

    if (!clip) {
      if (!target.closest('.tl-ruler') && store.ui.selection.length > 0) store.setUi({ selection: [] });
      const scrub = (e: PointerEvent) => engine.seek(snapToFrame(timeAt(e.clientX), fps));
      scrub(event);
      drag(scrub);
      return;
    }

    const selection = event.shiftKey
      ? (store.ui.selection.includes(clip.id) ? store.ui.selection.filter((id) => id !== clip.id) : [...store.ui.selection, clip.id])
      : store.ui.selection.includes(clip.id) ? store.ui.selection : [clip.id];
    store.setUi({ selection });
    store.begin();
    const points = snapPoints(clip.id);
    const edge = target.dataset.edge as 'start' | 'end' | undefined;

    if (edge) {
      drag((e) => store.mutate((p) => trimClip(p, clip.id, edge, snapTo(snapToFrame(timeAt(e.clientX), fps), points, tolerance))));
      return;
    }
    const grab = timeAt(event.clientX) - clip.start;
    drag((e) => {
      const wanted = snapToFrame(timeAt(e.clientX) - grab, fps);
      const byStart = snapTo(wanted, points, tolerance);
      const byEnd = snapTo(wanted + clip.duration, points, tolerance) - clip.duration;
      const start = byStart !== wanted ? byStart : byEnd;
      store.mutate((p) => moveClip(p, clip.id, trackUnder(e.clientY, clip.trackId), start));
    });
  });

  content.addEventListener('dragover', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.tl-track');
    const asset = findAsset(store.project, dragState.assetId ?? '');
    if (!row || !asset || row.dataset.kind !== asset.kind) return;
    event.preventDefault();
  });
  content.addEventListener('drop', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.tl-track');
    if (!row || !dragState.assetId) return;
    event.preventDefault();
    actions.addToTimeline(dragState.assetId, row.dataset.track, snapToFrame(timeAt(event.clientX), store.project.sequence.fps));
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
