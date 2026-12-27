import { evaluate } from '../core/keyframes';
import { PROPS } from '../core/props';
import { clipKind, type ClipKind } from '../core/project';
import { timecode } from '../core/time';
import { sequenceDuration } from '../core/timeline';
import type { Clip } from '../core/types';
import type { AppContext } from './context';
import { h, icon, iconButton } from './dom';
import { createMaskOverlay } from './maskOverlay';

const WHEEL_GESTURE_MS = 400;
/** How the monitor lets a clip be handled: looked around in, moved over the frame, or not at all. */
type Handling = 'look' | 'move' | null;
const HANDLING: Partial<Record<ClipKind, Handling>> = {
  sphere: 'look', video: 'move', image: 'move', title: 'move', subtitle: 'move', sequence: 'move',
};
const HINTS: Record<'look' | 'move', string> = {
  look: 'Arrastra para mirar alrededor · rueda para el zoom · Alt + arrastrar para nivelar',
  move: 'Arrastra para mover · rueda para escalar',
};
const MASK_HINT = 'Máscara: arrastra la forma o sus puntos · en un trazado, clic fuera añade un punto, doble clic lo curva y Alt + clic lo quita · Esc para terminar';

/** The canvas the engine draws on. Created first because the engine needs it. */
export function createViewerCanvas(): HTMLCanvasElement {
  return h('canvas', { class: 'viewer-canvas', role: 'img', 'aria-label': 'Monitor de programa' });
}

export function createViewer(app: AppContext, canvas: HTMLCanvasElement): HTMLElement {
  const { store, engine, actions } = app;
  const hint = h('div', { class: 'viewer-hint' });
  const overlay = createMaskOverlay(app, canvas);
  const stage = h('div', { class: 'viewer-stage' }, canvas, hint);
  stage.append(overlay.element);
  /** The clip the monitor acts on and how, or nothing. */
  const handled = (): { clip: Clip; handling: 'look' | 'move' } | null => {
    const clip = actions.clipInViewer();
    const handling = clip && HANDLING[clipKind(store.project, clip)];
    return clip && handling ? { clip, handling } : null;
  };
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
        iconButton('end', 'Ir al final (Fin)', () => engine.seek(sequenceDuration(store.sequence))),
      ),
      total,
    ),
  );

  /** Fits the canvas inside the stage at the sequence's aspect ratio. */
  function layout(): void {
    const { width, height } = store.sequence;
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
    const sequence = store.sequence;
    time.textContent = timecode(engine.time, sequence.fps);
    total.textContent = timecode(sequenceDuration(sequence), sequence.fps);
    if (shownPlaying !== engine.playing) {
      shownPlaying = engine.playing;
      playButton.replaceChildren(icon(engine.playing ? 'pause' : 'play'));
    }
    const target = handled();
    const empty = sequence.clips.length === 0;
    canvas.classList.toggle('is-grabbable', !!target);
    hint.textContent = empty ? 'Añade un clip a la línea de tiempo para empezar'
      : store.ui.maskId ? MASK_HINT
      : target ? HINTS[target.handling] : '';
    hint.classList.toggle('is-idle', empty);
    overlay.render();
  }

  canvas.addEventListener('pointerdown', (event) => {
    const target = handled();
    if (!target || event.button !== 0) return;
    const { clip, handling } = target;
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add('is-grabbing');
    if (!store.ui.selection.includes(clip.id)) store.setUi({ selection: [clip.id], maskId: null });
    store.begin();

    const at = actions.clipTime(clip);
    const from = { x: event.clientX, y: event.clientY };
    const start = Object.fromEntries((['yaw', 'pitch', 'roll', 'x', 'y'] as const).map((p) => [p, evaluate(clip, p, at)]));
    const box = canvas.getBoundingClientRect();
    const degreesPerPixel = evaluate(clip, 'fov', at) / Math.max(box.width, box.height);

    const move = (e: PointerEvent) => {
      const dx = e.clientX - from.x;
      const dy = e.clientY - from.y;
      if (handling === 'move') {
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
    const target = handled();
    if (!target) return;
    const { clip, handling } = target;
    event.preventDefault();
    if (event.timeStamp - lastWheel > WHEEL_GESTURE_MS) store.begin();
    lastWheel = event.timeStamp;
    const prop = handling === 'move' ? 'scale' : 'fov';
    const direction = handling === 'move' ? -1 : 1;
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
