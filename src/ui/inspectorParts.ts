import { FILTERS } from '../core/color';
import {
  addMask, createMask, ellipseShape, imageShape, pathShape, rectShape, removeMask, updateMask,
} from '../core/masks';
import { addCamera, createCamera, removeCamera, updateAsset, updateCamera } from '../core/project';
import { PROPS } from '../core/props';
import type { Asset, CameraProfile, Clip, Mask, MaskMode, Project, TextStyle } from '../core/types';
import type { AppContext } from './context';
import { h, icon, iconButton, menuButton } from './dom';
import type { Controls } from './inspectorControls';

/** Typefaces that come with macOS, offered as suggestions: any installed one can be typed in. */
const FONTS = [
  'IBM Plex Sans Variable', 'Helvetica Neue', 'Avenir Next', 'Futura', 'Gill Sans', 'Optima', 'Georgia', 'Baskerville', 'Didot',
  'Times New Roman', 'American Typewriter', 'Rockwell', 'Copperplate', 'Impact', 'Arial Black', 'Menlo', 'Courier New', 'Marker Felt',
];
const WEIGHTS = [['300', 'Fina'], ['400', 'Normal'], ['500', 'Media'], ['600', 'Seminegrita'], ['700', 'Negrita'], ['800', 'Extra negrita']] as const;
const ALIGNS = [['left', 'Izquierda'], ['center', 'Centro'], ['right', 'Derecha']] as const;
const MASK_MODES: readonly (readonly [MaskMode, string])[] = [['add', 'Suma'], ['subtract', 'Resta'], ['intersect', 'Intersección']];
const NO_FILTER = '';
const LOAD_LUT = '+';
const NO_CAMERA = '';
const NEW_CAMERA = '+';

let fontList: HTMLElement | null = null;
function fontListId(): string {
  fontList ??= document.body.appendChild(h('datalist', { id: 'font-names' }, ...FONTS.map((value) => h('option', { value }))));
  return fontList.id;
}

/** The controls for how a title or the subtitles of a track look. */
export function styleEditor(c: Controls, get: () => TextStyle | undefined, set: (patch: Partial<TextStyle>) => void): HTMLElement[] {
  const num = (key: 'size' | 'lineHeight' | 'tracking' | 'wrap' | 'strokeWidth' | 'shadow' | 'boxOpacity' | 'boxPadding' | 'boxRadius', min: number, max: number, step: number) =>
    c.number(() => get()?.[key], (value) => set({ [key]: value }), { min, max, step });
  const pair = (...controls: HTMLElement[]) => h('div', { class: 'field-pair' }, ...controls);
  return [
    c.field('Tipo de letra', c.text(() => get()?.font, (font) => set({ font: font.trim() || 'system-ui' }), { list: fontListId() })),
    pair(
      c.field('Tamaño (px)', num('size', 8, 800, 1)),
      c.field('Grosor', c.select(() => String(get()?.weight ?? 400) as typeof WEIGHTS[number][0], (weight) => set({ weight: Number(weight) }), WEIGHTS)),
    ),
    pair(
      c.field('Color', c.color(() => get()?.color, (value) => set({ color: value }), 'Color del texto')),
      c.field('Alineación', c.select(() => get()?.align, (align) => set({ align }), ALIGNS)),
    ),
    c.check(() => get()?.italic, (italic) => set({ italic }), 'Cursiva'),
    pair(
      c.field('Interlineado', num('lineHeight', 0.7, 3, 0.05)),
      c.field('Espaciado (px)', num('tracking', -20, 100, 0.5)),
    ),
    c.field('Ancho máximo (%)', num('wrap', 0, 100, 1)),
    pair(
      c.field('Contorno', c.color(() => get()?.strokeColor, (value) => set({ strokeColor: value }), 'Color del contorno')),
      c.field('Grosor (px)', num('strokeWidth', 0, 60, 0.5)),
    ),
    c.field('Sombra (%)', num('shadow', 0, 100, 1)),
    pair(
      c.field('Caja de fondo', c.color(() => get()?.boxColor, (value) => set({ boxColor: value }), 'Color de la caja')),
      c.field('Opacidad (%)', num('boxOpacity', 0, 100, 1)),
    ),
    pair(
      c.field('Margen (px)', num('boxPadding', 0, 200, 1)),
      c.field('Redondeo (px)', num('boxRadius', 0, 200, 1)),
    ),
  ];
}

/** The mask stack of a clip: add, order of combination, softness, and which one is being drawn on the monitor. */
export function masksSection(app: AppContext, c: Controls, clip: Clip, canFollow: boolean): HTMLElement {
  const { store, actions } = app;
  const current = () => actions.selectedClip();
  const maskNow = (id: string): Mask | undefined => current()?.masks.find((m) => m.id === id);
  const live = (id: string, change: (mask: Mask) => Mask) => actions.dragClip(clip.id, (cl) => updateMask(cl, id, change));
  const add = (mask: Mask) => {
    actions.changeClip(clip.id, (cl) => addMask(cl, mask));
    store.setUi({ maskId: mask.id });
  };
  const images = store.project.assets.filter((a) => a.kind === 'image');

  const row = (mask: Mask): HTMLElement => {
    const edited = store.ui.maskId === mask.id;
    const shape = mask.shape;
    return h('div', { class: `mask-row ${edited ? 'is-editing' : ''}` },
      h('div', { class: 'mask-row-head' },
        iconButton('pencil', edited ? 'Dejar de editarla en el monitor' : 'Editarla en el monitor',
          () => store.setUi({ maskId: edited ? null : mask.id }), edited ? 'is-on' : ''),
        h('span', { class: 'mask-name' }, mask.name),
        c.select(() => maskNow(mask.id)?.mode, (mode) => live(mask.id, (m) => ({ ...m, mode })), MASK_MODES, 'Cómo se combina'),
        iconButton('trash', `Quitar la máscara ${mask.name}`, () => actions.changeClip(clip.id, (cl) => removeMask(cl, mask.id))),
      ),
      h('div', { class: 'field-pair' },
        c.field('Desvanecer (%)', c.number(() => maskNow(mask.id)?.feather, (feather) => live(mask.id, (m) => ({ ...m, feather })), { min: 0, max: 50, step: 0.5 })),
        c.field('Opacidad (%)', c.number(() => maskNow(mask.id)?.opacity, (opacity) => live(mask.id, (m) => ({ ...m, opacity })), { min: 0, max: 100, step: 1 })),
      ),
      shape.type === 'rect' && c.field('Redondeo (%)', c.number(
        () => { const s = maskNow(mask.id)?.shape; return s?.type === 'rect' ? s.radius * 100 : undefined; },
        (radius) => live(mask.id, (m) => (m.shape.type === 'rect' ? { ...m, shape: { ...m.shape, radius: radius / 100 } } : m)),
        { min: 0, max: 100, step: 1 })),
      c.check(() => maskNow(mask.id)?.invert, (invert) => live(mask.id, (m) => ({ ...m, invert })), 'Invertir'),
      shape.type === 'path' && shape.points.length < 3
        && h('p', { class: 'note' }, 'Haz clic en el monitor para ir poniendo los puntos del trazado.'),
    );
  };

  return h('fieldset', { class: 'group' },
    h('legend', null, 'Máscaras'),
    ...clip.masks.map(row),
    canFollow && clip.masks.length > 0
      && c.check(() => current()?.masksFollow, (masksFollow) => actions.dragClip(clip.id, (cl) => ({ ...cl, masksFollow })), 'Se mueven con el clip'),
    h('div', { class: 'group-actions' },
      menuButton('Añadir máscara', 'mask', () => [
        { label: 'Rectángulo', onSelect: () => add(createMask(rectShape())) },
        { label: 'Elipse', onSelect: () => add(createMask(ellipseShape())) },
        { label: 'Trazado a mano', onSelect: () => add(createMask(pathShape([]))), hint: 'punto a punto' },
        null,
        ...(images.length > 0
          ? images.map((image) => ({ label: `Imagen: ${image.name}`, onSelect: () => add({ ...createMask(imageShape(image.id)), name: image.name }) }))
          : [{ label: 'Imagen en blanco y negro', onSelect: () => {}, disabled: true, hint: 'importa una antes' }]),
      ]),
    ),
    clip.masks.length === 0 && h('p', { class: 'note' }, 'Una máscara deja ver solo una parte del clip. En las de imagen, lo blanco se ve y lo negro se oculta.'),
  );
}

/** The filter of a clip or adjustment layer: a built-in look or a .cube table of the project. */
export function filterField(app: AppContext, c: Controls, clip: Clip): HTMLElement {
  const { store, actions } = app;
  const options: (readonly [string, string])[] = [
    [NO_FILTER, 'Sin filtro'],
    ...FILTERS.map((f) => [f.id, f.name] as const),
    ...store.project.luts.map((l) => [l.id, `LUT: ${l.name}`] as const),
    [LOAD_LUT, 'Cargar un archivo .cube…'],
  ];
  const select = c.select(() => actions.selectedClip()?.filter ?? NO_FILTER, (value) => {
    if (value !== LOAD_LUT) {
      actions.dragClip(clip.id, (cl) => ({ ...cl, filter: value || null }));
      return;
    }
    void actions.addLutFile().then((id) => {
      if (id) actions.changeClip(clip.id, (cl) => ({ ...cl, filter: id }));
      else select.value = actions.selectedClip()?.filter ?? NO_FILTER;
    });
  }, options, 'Filtro');
  return c.field('Filtro', select);
}

const CAMERA_FIELDS = ['exposure', 'contrast', 'saturation', 'temperature', 'tint'] as const;

/** The correction a camera applies to all of its files. */
export function cameraEditor(app: AppContext, c: Controls, cameraId: string): HTMLElement[] {
  const { store } = app;
  const now = (): CameraProfile | undefined => store.project.cameras.find((cam) => cam.id === cameraId);
  const set = (patch: Partial<CameraProfile>) => store.mutate((p) => updateCamera(p, cameraId, patch));
  const luts: (readonly [string, string])[] = [['', 'Ninguna'], ...store.project.luts.map((l) => [l.id, l.name] as const)];
  return [
    c.field('Nombre', c.text(() => now()?.name, (name) => set({ name }))),
    ...CAMERA_FIELDS.map((key) => {
      const meta = PROPS[key];
      return c.field(meta.unit ? `${meta.label} (${meta.unit})` : meta.label,
        c.number(() => now()?.[key], (value) => set({ [key]: value }), { min: meta.min, max: meta.max, step: meta.step }));
    }),
    c.field('Tabla de entrada (LUT)', c.select(() => now()?.lut ?? '', (lut) => set({ lut: lut || null }), luts)),
  ];
}

/** Which camera a file belongs to, with the correction of that camera right under it. */
export function cameraSection(app: AppContext, c: Controls, asset: Asset, project: Project): HTMLElement {
  const { store } = app;
  const options: (readonly [string, string])[] = [
    [NO_CAMERA, 'Sin cámara'],
    ...project.cameras.map((cam) => [cam.id, cam.name] as const),
    [NEW_CAMERA, 'Cámara nueva…'],
  ];
  const assetNow = () => store.project.assets.find((a) => a.id === asset.id);
  const select = c.select(() => assetNow()?.cameraId ?? NO_CAMERA, (value) => {
    if (value !== NEW_CAMERA) {
      store.mutate((p) => updateAsset(p, asset.id, { cameraId: value || null }));
      return;
    }
    const camera = createCamera(`Cámara ${project.cameras.length + 1}`);
    store.mutate((p) => updateAsset(addCamera(p, camera), asset.id, { cameraId: camera.id }));
  }, options, 'Cámara');
  return h('fieldset', { class: 'group' },
    h('legend', null, 'Cámara'),
    c.field('Grabado con', select),
    ...(asset.cameraId ? cameraEditor(app, c, asset.cameraId) : []),
    h('p', { class: 'note' }, asset.cameraId
      ? 'Esta corrección se aplica a todos los clips de esta cámara, antes que la de cada clip.'
      : 'Agrupa los archivos por cámara para corregir su color de una vez.'),
  );
}

/** The cameras of the project, each with its correction, for when nothing is selected. */
export function camerasGroup(app: AppContext, c: Controls, onMatch: () => void): HTMLElement {
  const { store } = app;
  const { cameras, assets } = store.project;
  return h('fieldset', { class: 'group' },
    h('legend', null, 'Cámaras'),
    ...cameras.map((camera) => {
      const files = assets.filter((a) => a.cameraId === camera.id).length;
      return h('details', { class: 'fold' },
        h('summary', null, h('span', null, camera.name), h('span', { class: 'fold-meta' }, files === 1 ? '1 archivo' : `${files} archivos`)),
        ...cameraEditor(app, c, camera.id),
        h('div', { class: 'group-actions' },
          h('button', { class: 'btn btn-quiet btn-small', type: 'button', onclick: () => store.commit((p) => removeCamera(p, camera.id)) }, icon('trash'), 'Quitar cámara')),
      );
    }),
    cameras.length === 0 && h('p', { class: 'note' }, 'Aún no hay cámaras. Se crean solas al importar archivos que dicen con qué se grabaron, o desde el inspector de un clip.'),
    h('div', { class: 'group-actions' },
      h('button', { class: 'btn btn-small', type: 'button', disabled: cameras.length < 2, onclick: onMatch,
        title: cameras.length < 2 ? 'Hacen falta al menos dos cámaras' : 'Analiza los clips y propone una corrección por cámara' }, icon('wand'), 'Igualar el color entre cámaras…')),
  );
}
