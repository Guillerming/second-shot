import { NO_CORRECTION, matchCorrection, measure, type ColorStats, type Correction } from '../core/color';
import { updateCamera } from '../core/project';
import { PROPS } from '../core/props';
import type { Asset, CameraProfile } from '../core/types';
import type { AppContext } from './context';
import { h, icon, toast } from './dom';

const FILES_PER_CAMERA = 4;
const FRAMES_PER_FILE = 4;
const SAMPLE_HEIGHT = 54;
/** Share of each lens circle that is picture and not the dark edge of the lens. */
const LENS_USABLE = 0.85;
const FIELDS = ['exposure', 'contrast', 'saturation', 'temperature', 'tint'] as const;

const correctionOf = (camera: CameraProfile): Correction =>
  Object.fromEntries(FIELDS.map((field) => [field, camera[field]])) as unknown as Correction;

/** The pixels of a frame worth measuring: all of them, or only the inside of each lens on two-lens footage. */
function usablePixels(frame: ImageData, asset: Asset): Uint8ClampedArray {
  if (asset.projection !== 'dualfisheye') return frame.data;
  const { width, height, data } = frame;
  const radius = (Math.min(width / 2, height) / 2) * LENS_USABLE;
  const kept: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const centre = x < width / 2 ? width / 4 : (width * 3) / 4;
      if (Math.hypot(x - centre, y - height / 2) > radius) continue;
      const at = (y * width + x) * 4;
      kept.push(data[at], data[at + 1], data[at + 2], data[at + 3]);
    }
  }
  return Uint8ClampedArray.from(kept);
}

function join(parts: readonly Uint8ClampedArray[]): Uint8ClampedArray {
  const all = new Uint8ClampedArray(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

const signed = (value: number, unit: string) => `${value > 0 ? '+' : ''}${value}${unit ? ` ${unit}` : ''}`;

/**
 * Looks at a few frames of every camera and proposes, for each one but the reference,
 * the correction that brings its picture close to the reference's. Nothing changes
 * until the proposal is accepted, and accepting it is a single undo step.
 */
export function openMatchDialog(app: AppContext): void {
  const { store, media, engine } = app;
  const { assets } = store.project;
  const filesOf = (camera: CameraProfile) =>
    assets.filter((a) => a.cameraId === camera.id && a.kind !== 'audio' && media.isOnline(a.id)).slice(0, FILES_PER_CAMERA);
  const cameras = store.project.cameras.filter((camera) => filesOf(camera).length > 0);
  if (cameras.length < 2) {
    toast('Hacen falta al menos dos cámaras con archivos de vídeo o imagen disponibles.');
    return;
  }
  engine.pause();

  const loose = assets.filter((a) => a.kind !== 'audio' && !a.cameraId).length;
  const reference = h('select', { class: 'select' }, ...cameras.map((camera) => h('option', { value: camera.id }, camera.name)));
  const status = h('p', { class: 'export-status', role: 'status' });
  const result = h('div', { class: 'match-result' });
  const analyse = h('button', { class: 'btn btn-accent', type: 'button' }, icon('wand'), 'Analizar');
  const cancel = h('button', { class: 'btn', type: 'button' }, 'Cerrar');
  const actions = h('div', { class: 'dialog-actions' }, cancel, analyse);
  const dialog = h('dialog', { class: 'dialog dialog-wide' },
    h('h2', null, 'Igualar el color entre cámaras'),
    h('p', { class: 'note' }, 'Mido brillo, contraste, saturación y balance de blancos de unos fotogramas de cada cámara y propongo la corrección que acerca las demás a la que elijas como referencia. Es una aproximación: deja las cámaras parecidas para que luego etalones todo de una vez.'),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Cámara de referencia'), reference),
    loose > 0 && h('p', { class: 'note' }, loose === 1 ? 'Hay 1 archivo sin cámara asignada: no se toca.' : `Hay ${loose} archivos sin cámara asignada: no se tocan.`),
    status, result, actions,
  );

  let closed = false;
  const close = () => {
    closed = true;
    dialog.close();
    dialog.remove();
  };
  cancel.addEventListener('click', close);
  dialog.addEventListener('cancel', close);

  async function pixelsOf(camera: CameraProfile): Promise<Uint8ClampedArray> {
    const parts: Uint8ClampedArray[] = [];
    for (const asset of filesOf(camera)) {
      const frames = await media.sampleFrames(asset, FRAMES_PER_FILE, SAMPLE_HEIGHT);
      parts.push(...frames.map((frame) => usablePixels(frame, asset)));
    }
    return join(parts);
  }

  function show(proposals: readonly { camera: CameraProfile; correction: Correction }[]): void {
    result.replaceChildren(h('table', { class: 'match-table' },
      h('thead', null, h('tr', null, h('th', null, 'Cámara'), ...FIELDS.map((field) => h('th', null, PROPS[field].label)))),
      h('tbody', null, ...proposals.map(({ camera, correction }) =>
        h('tr', null, h('th', null, camera.name), ...FIELDS.map((field) => h('td', null, signed(correction[field], PROPS[field].unit))))))));
    analyse.replaceWith(h('button', { class: 'btn btn-accent', type: 'button', onclick: () => {
      store.commit((project) => proposals.reduce((p, { camera, correction }) => updateCamera(p, camera.id, correction), project));
      close();
      toast('Corrección aplicada a las cámaras. Se deshace con ⌘Z.');
    } }, 'Aplicar a las cámaras'));
  }

  analyse.addEventListener('click', async () => {
    analyse.disabled = true;
    reference.disabled = true;
    try {
      const base = cameras.find((camera) => camera.id === reference.value) ?? cameras[0];
      status.textContent = `Midiendo ${base.name}…`;
      const basePixels = await pixelsOf(base);
      if (basePixels.length === 0) throw new Error(`no pude leer fotogramas de ${base.name}`);
      // The reference counts as it looks now, with whatever correction it already has.
      const target: ColorStats = measure(basePixels, correctionOf(base));
      const proposals: { camera: CameraProfile; correction: Correction }[] = [];
      for (const camera of cameras.filter((c) => c.id !== base.id)) {
        if (closed) return;
        status.textContent = `Midiendo ${camera.name}…`;
        const pixels = await pixelsOf(camera);
        proposals.push({ camera, correction: pixels.length > 0 ? matchCorrection(pixels, target) : NO_CORRECTION });
      }
      if (closed) return;
      status.textContent = `Propuesta para parecerse a ${base.name}. Sustituye la corrección actual de cada cámara.`;
      show(proposals);
    } catch (error) {
      console.error(error);
      status.textContent = `No pude analizar los clips: ${(error as Error).message}`;
      status.classList.add('is-error');
      analyse.disabled = false;
      reference.disabled = false;
    }
  });

  document.body.append(dialog);
  dialog.showModal();
}
