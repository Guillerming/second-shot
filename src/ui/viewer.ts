import { evaluate } from '../core/keyframes';
import { PROPS } from '../core/props';
import { findAsset, sequenceDuration } from '../core/project';
import { timecode } from '../core/time';
import type { AppContext } from './context';
import { h, icon, iconButton } from './dom';

const WHEEL_GESTURE_MS = 400;

/** The canvas the engine draws on. Created first because the engine needs it. */
export function createViewerCanvas(): HTMLCanvasElement {
  return h('canvas', { class: 'viewer-canvas', role: 'img', 'aria-label': 'Monitor de programa' });
}

export function createViewer(app: AppContext, canvas: HTMLCanvasElement): HTMLElement {
  const { store, engine, actions } = app;
  const hint = h('div', { class: 'viewer-hint' });
  const stage = h('div', { class: 'viewer-stage' }, canvas, hint);
  const time = h('output', { class: 'timecode timecode-now' });
  const total = h('output', { class: 'timecode timecode-total' });
  const playButton = iconButton('play', 'Reproducir o pausar (Espacio)', () => engine.toggle(), 'transport-play');
  const root = h('section', { class: 'viewer', 'aria-label': 'Monitor' },
    stage,
    h('div', { class: 'transport' },
      time,
      h('div', { class: 'transport-buttons' },
        iconButton('start', 'Ir al inicio (Inicio)', () => engine.seek(0)),
        iconButton('prev', 'Fotograma anterior (←)', () => engine.step(-1)),
        playButton,
        iconButton('next', 'Fotograma siguiente (→)', () => engine.step(1)),
        iconButton('end', 'Ir al final (Fin)', () => engine.seek(sequenceDuration(store.project))),
      ),
      total,
    ),
  );

  /** Fits the canvas inside the stage at the sequence's aspect ratio. */
  function layout(): void {
    const { width, height } = store.project.sequence;
    const box = stage.getBoundingClientRect();
    const scale = Math.min((box.width - 32) / width, (box.height - 32) / height);
    if (!(scale > 0)) return;
    const cssWidth = Math.floor(width * scale);
    const cssHeight = Math.floor(height * scale);
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    const pixelWidth = Math.min(width, Math.round(cssWidth * devicePixelRatio));
    const pixelHeight = Math.round((pixelWidth * height) / width);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      engine.invalidate();
    }
  }

  let shownPlaying = false;
  function refresh(): void {
    const { fps } = store.project.sequence;
    time.textContent = timecode(engine.time, fps);
    total.textContent = timecode(sequenceDuration(store.project), fps);
    if (shownPlaying !== engine.playing) {
      shownPlaying = engine.playing;
      playButton.replaceChildren(icon(engine.playing ? 'pause' : 'play'));
    }
    const clip = actions.clipInViewer();
    const asset = clip && findAsset(store.project, clip.assetId);
    canvas.classList.toggle('is-grabbable', !!clip);
    hint.textContent = store.project.clips.length === 0
      ? 'Añade un clip a la línea de tiempo para empezar'
      : !asset ? ''
      : asset.projection === 'flat' ? 'Arrastra para mover · rueda para escalar'
      : 'Arrastra para mirar alrededor · rueda para el zoom · Alt + arrastrar para nivelar';
    hint.classList.toggle('is-idle', store.project.clips.length === 0);
  }

  canvas.addEventListener('pointerdown', (event) => {
    const clip = actions.clipInViewer();
    const asset = clip && findAsset(store.project, clip.assetId);
    if (!clip || !asset || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add('is-grabbing');
    if (!store.ui.selection.includes(clip.id)) store.setUi({ selection: [clip.id] });
    store.begin();

    const at = actions.clipTime(clip);
    const from = { x: event.clientX, y: event.clientY };
    const start = Object.fromEntries((['yaw', 'pitch', 'roll', 'x', 'y'] as const).map((p) => [p, evaluate(clip, p, at)]));
    const box = canvas.getBoundingClientRect();
    const degreesPerPixel = evaluate(clip, 'fov', at) / Math.max(box.width, box.height);

    const move = (e: PointerEvent) => {
      const dx = e.clientX - from.x;
      const dy = e.clientY - from.y;
      if (asset.projection === 'flat') {
        actions.setProp(clip.id, 'x', start.x + (dx / box.width) * 100);
        actions.setProp(clip.id, 'y', start.y + (dy / box.height) * 100);
      } else if (e.altKey) {
        actions.setProp(clip.id, 'roll', start.roll + dx * 0.25);
      } else {
        actions.setProp(clip.id, 'yaw', start.yaw - dx * degreesPerPixel);
        actions.setProp(clip.id, 'pitch', start.pitch + dy * degreesPerPixel);
      }
    };
    const up = () => {
      canvas.classList.remove('is-grabbing');
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
  });

  let lastWheel = 0;
  canvas.addEventListener('wheel', (event) => {
    const clip = actions.clipInViewer();
    const asset = clip && findAsset(store.project, clip.assetId);
    if (!clip || !asset) return;
    event.preventDefault();
    if (event.timeStamp - lastWheel > WHEEL_GESTURE_MS) store.begin();
    lastWheel = event.timeStamp;
    const prop = asset.projection === 'flat' ? 'scale' : 'fov';
    const direction = asset.projection === 'flat' ? -1 : 1;
    const current = evaluate(clip, prop, actions.clipTime(clip));
    const next = current * Math.exp(direction * event.deltaY * 0.0015);
    actions.setProp(clip.id, prop, Math.round(next / PROPS[prop].step) * PROPS[prop].step);
  }, { passive: false });

  new ResizeObserver(layout).observe(stage);
  store.subscribe(() => { layout(); refresh(); });
  engine.onChange(refresh);
  refresh();
  return root;
}
