import { SEQUENCE_PRESETS, clipBox, clipKind, clipLabel, findAsset, hasSound, removeLut, takesSpeed, updateAsset, type ClipKind } from '../core/project';
import { COLOR_GROUPS, DEFAULT_PROPS, DEFAULT_SUBTITLE_STYLE, PROPS, type PropGroup } from '../core/props';
import { shortDuration, speedLabel } from '../core/time';
import { MAX_SPEED, MIN_SPEED, findTrack, setClipSpeed, sourceSpan, updateTrack } from '../core/timeline';
import {
  BLEND_MODES, PROP_NAMES, type Asset, type BlendMode, type Clip, type Lens, type Projection, type PropName, type TextStyle,
} from '../core/types';
import type { AppContext } from './context';
import { clamp, h, icon, iconButton, type IconName } from './dom';
import { createControls, type Refreshers } from './inspectorControls';
import { camerasGroup, cameraSection, filterField, masksSection, styleEditor } from './inspectorParts';
import { createPropRow } from './inspectorProp';
import { openMatchDialog } from './matchDialog';
import { histogramView, levelsControl } from './scopes';

const GROUP_TITLE: Record<PropGroup, string> = {
  view: 'Encuadre 360', transform: 'Transformación', light: 'Luz', levels: 'Niveles', color: 'Color', tone: 'Coloración y filtro',
};
const VIEW_ONLY: readonly PropName[] = ['yaw', 'pitch', 'roll', 'fov'];
const BOX_ONLY: readonly PropName[] = ['x', 'y', 'scale', 'rotation'];
const TINY_PLANET = { yaw: 0, pitch: -90, roll: 0, fov: 300 } as const;
const KIND_ICON: Record<ClipKind, IconName> = {
  video: 'film', sphere: 'sphere', image: 'image', audio: 'music', title: 'text', subtitle: 'subtitle',
  adjustment: 'adjust', sequence: 'sequence', missing: 'link',
};
const BLEND_LABEL: Record<BlendMode, string> = {
  normal: 'Normal', multiply: 'Multiplicar', screen: 'Trama', overlay: 'Superponer', softlight: 'Luz suave',
  add: 'Sumar', darken: 'Oscurecer', lighten: 'Aclarar', difference: 'Diferencia',
};
const PROJECTIONS: readonly (readonly [Projection, string])[] = [
  ['flat', 'Plano'], ['equirect', '360 ya cosido (equirrectangular)'], ['dualfisheye', '360 de dos lentes (ojo de pez)'],
];
const LENSES: readonly (readonly [Lens, string])[] = [['rect', 'Normal'], ['stereo', 'Gran angular']];
const SPEED_PRESETS = [0.25, 0.5, 1, 2, 4, 8] as const;
/** How often the histograms are measured again, in milliseconds. */
const SCOPE_INTERVAL = 120;

type Section = HTMLElement | null;
type TabId = 'text' | 'clip' | 'masks' | 'color' | 'sound' | 'sequence';

/** A page of the inspector. Only the one in front is built. */
interface Tab {
  readonly id: TabId;
  readonly label: string;
  readonly build: () => Section[];
}

/** Which properties a kind of clip has, besides opacity. */
function propsFor(kind: ClipKind): PropName[] {
  if (kind === 'audio' || kind === 'missing') return [];
  const color = PROP_NAMES.filter((p) => COLOR_GROUPS.includes(PROPS[p].group));
  if (kind === 'adjustment') return ['opacity', ...color];
  const placement = kind === 'sphere' ? VIEW_ONLY : BOX_ONLY;
  return [...placement, 'opacity', ...color];
}

export function createInspector(app: AppContext): HTMLElement {
  const { store, engine, actions } = app;
  const title = h('div', { class: 'inspector-title' });
  const tabBar = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Apartados del inspector' });
  const body = h('div', { class: 'inspector-body', role: 'tabpanel' });
  const root = h('section', { class: 'panel inspector', 'aria-label': 'Inspector' },
    h('header', { class: 'panel-head' }, h('h2', null, 'Inspector')), title, tabBar, body);

  let structure = '';
  let refreshers: Refreshers = [];
  /** Run on a timer while the inspector shows: what has to be measured again even when nothing changed in the project. */
  let tickers: (() => void)[] = [];
  let c = createControls(store, refreshers);
  let propRow = createPropRow(app, refreshers);
  /** The page the user last asked for. Shown whenever the selection has it. */
  let wanted: TabId = 'clip';
  /** The page and the clip the panel was last built for: a rebuild of the same ones keeps its place. */
  let page = '';

  function sourceSection(asset: Asset): HTMLElement {
    const now = () => store.project.assets.find((a) => a.id === asset.id);
    const patch = (change: Partial<Asset>) => store.mutate((p) => updateAsset(p, asset.id, change));
    const dual = asset.projection === 'dualfisheye';
    return h('fieldset', { class: 'group' },
      h('legend', null, 'Fuente'),
      c.field('Tipo de imagen', c.select(() => now()?.projection, (projection) => patch({ projection }),
        asset.kind === 'image' ? PROJECTIONS.slice(0, 2) : PROJECTIONS)),
      dual && c.field('Ángulo de cada lente', c.number(() => now()?.lensFov, (lensFov) => patch({ lensFov }), { min: 150, max: 240, step: 0.5 })),
      dual && c.check(() => now()?.lensSwap, (lensSwap) => patch({ lensSwap }), 'Intercambiar lentes'),
      dual && h('p', { class: 'note' }, 'Experimental: une las dos lentes sin estabilizar. Ajusta el ángulo hasta que la costura encaje.'),
    );
  }

  /** The text of a title or subtitle, and how it looks. A subtitle takes its look from its track. */
  function textSections(clip: Clip): HTMLElement[] {
    const source = () => {
      const now = actions.selectedClip()?.source;
      return now?.type === 'text' ? now : undefined;
    };
    const content = c.text(() => source()?.content, (value) => actions.dragClip(clip.id, (cl) =>
      (cl.source.type === 'text' ? { ...cl, source: { ...cl.source, content: value } } : cl)), { rows: 3, label: 'Texto' });
    const track = findTrack(store.sequence, clip.trackId);
    const ownStyle = clip.source.type === 'text' && clip.source.style !== null;
    const style = ownStyle
      ? styleEditor(c, () => source()?.style ?? undefined, (patch) => actions.dragClip(clip.id, (cl) =>
        (cl.source.type === 'text' && cl.source.style ? { ...cl, source: { ...cl.source, style: { ...cl.source.style, ...patch } } } : cl)))
      : styleEditor(c, () => findTrack(store.sequence, clip.trackId)?.textStyle ?? DEFAULT_SUBTITLE_STYLE, (patch) =>
        store.mutate(store.onSequence((s) => updateTrack(s, clip.trackId, { textStyle: { ...(findTrack(s, clip.trackId)?.textStyle ?? DEFAULT_SUBTITLE_STYLE), ...patch } as TextStyle }))));
    return [
      h('fieldset', { class: 'group' }, h('legend', null, 'Texto'), content),
      h('fieldset', { class: 'group' },
        h('legend', null, ownStyle ? 'Aspecto' : `Aspecto de la pista ${track?.name ?? ''}`),
        ...style,
        !ownStyle && h('p', { class: 'note' }, 'Todos los subtítulos de la pista comparten este aspecto.')),
    ];
  }

  function propGroup(clip: Clip, group: PropGroup, props: readonly PropName[], kind: ClipKind): HTMLElement | null {
    if (props.length === 0) return null;
    const change = (update: (clip: Clip) => Clip) => actions.changeClip(clip.id, update);
    const reset = () => change((cl) => ({
      ...cl,
      ...(group === 'tone' ? { filter: null } : {}),
      props: { ...cl.props, ...Object.fromEntries(props.map((p) => [p, DEFAULT_PROPS[p]])) },
      keyframes: Object.fromEntries(Object.entries(cl.keyframes).filter(([p]) => !props.includes(p as PropName))),
    }));
    const rows = props
      // The strength of the filter only matters once there is one.
      .filter((p) => p !== 'filterAmount' || clip.filter !== null)
      .map((p) => propRow(clip.id, p, p === 'opacity' && kind === 'adjustment' ? 'Intensidad' : undefined));
    const showsPicture = kind !== 'adjustment';
    const levels = group === 'levels' ? levelsControl(app, clip.id, refreshers) : null;
    if (levels) tickers.push(() => levels.view.update());
    return h('fieldset', { class: 'group' },
      h('legend', null, group === 'transform' && kind === 'adjustment' ? 'Ajuste' : GROUP_TITLE[group]),
      levels?.element,
      group === 'view' && c.field('Lente', c.select(() => actions.selectedClip()?.lens, (lens) => actions.dragClip(clip.id, (cl) => ({ ...cl, lens })), LENSES)),
      ...rows,
      group === 'transform' && showsPicture && c.field('Fusión', c.select(() => actions.selectedClip()?.blend,
        (blend) => actions.dragClip(clip.id, (cl) => ({ ...cl, blend })), BLEND_MODES.map((mode) => [mode, BLEND_LABEL[mode]] as const))),
      group === 'tone' && filterField(app, c, clip),
      h('div', { class: 'group-actions' },
        group === 'view' && h('button', { class: 'btn btn-quiet btn-small', type: 'button',
          onclick: () => change((cl) => ({ ...cl, lens: 'stereo', keyframes: Object.fromEntries(Object.entries(cl.keyframes).filter(([p]) => !(p in TINY_PLANET))), props: { ...cl.props, ...TINY_PLANET } })) }, 'Planeta'),
        h('button', { class: 'btn btn-quiet btn-small', type: 'button', onclick: reset }, 'Restablecer'),
      ),
    );
  }

  /** How long a clip lasts and how fast it runs, and how it comes in and goes out. */
  function timeSection(clip: Clip, kind: ClipKind): HTMLElement {
    const now = () => actions.selectedClip();
    const speeds = takesSpeed(store.project, clip);
    const setSpeed = (speed: number) => store.onSequence((s) => setClipSpeed(s, clip.id, speed));
    // A fade takes at most half of the clip, however long the clip is by then.
    const fade = (key: 'fadeIn' | 'fadeOut') => c.number(() => now()?.[key],
      (value) => actions.dragClip(clip.id, (cl) => ({ ...cl, [key]: clamp(value, 0, cl.duration / 2) })), { min: 0, max: Number.MAX_SAFE_INTEGER, step: 0.1 });
    const presets = SPEED_PRESETS.map((speed) => {
      const button = h('button', { class: 'btn btn-quiet btn-small speed-preset', type: 'button', onclick: () => store.commit(setSpeed(speed)) }, speedLabel(speed));
      refreshers.push(() => button.setAttribute('aria-pressed', String(now()?.speed === speed)));
      return button;
    });
    const lasts = h('p', { class: 'note' });
    refreshers.push(() => {
      const cl = now();
      if (!cl) return;
      lasts.textContent = cl.speed === 1
        ? `Dura ${shortDuration(cl.duration)}.`
        : `Dura ${shortDuration(cl.duration)} y recorre ${shortDuration(sourceSpan(cl))} del original.`;
    });
    return h('fieldset', { class: 'group' },
      h('legend', null, 'Tiempo'),
      speeds && c.field('Velocidad (%)', c.number(() => { const cl = now(); return cl ? cl.speed * 100 : undefined; },
        (percent) => store.mutate(setSpeed(percent / 100)), { min: MIN_SPEED * 100, max: MAX_SPEED * 100, step: 5, label: 'Velocidad' })),
      speeds && h('div', { class: 'speed-presets', role: 'group', 'aria-label': 'Velocidades habituales' }, ...presets),
      lasts,
      speeds && hasSound(store.project, clip) && h('p', { class: 'note' }, 'El sonido va a la misma velocidad que la imagen: más rápido suena más agudo y más lento, más grave.'),
      c.field('Fundido de entrada (s)', fade('fadeIn')),
      c.field('Fundido de salida (s)', fade('fadeOut')),
      kind === 'sequence' && clip.source.type === 'sequence' && h('div', { class: 'group-actions' },
        h('button', { class: 'btn btn-small', type: 'button', onclick: () => clip.source.type === 'sequence' && actions.openSequence(clip.source.sequenceId) },
          icon('sequence'), 'Abrir la secuencia')),
    );
  }

  function soundSection(clip: Clip): HTMLElement {
    const change = (update: (clip: Clip) => Clip) => actions.changeClip(clip.id, update);
    const volume = h('input', { class: 'slider is-changed', type: 'range', min: 0, max: 2, step: 0.01, value: String(clip.volume), 'aria-label': 'Volumen',
      oninput: () => { volumeText.textContent = `${Math.round(Number(volume.value) * 100)} %`; fill(); },
      onchange: () => change((cl) => ({ ...cl, volume: Number(volume.value) })) });
    const fill = () => volume.style.setProperty('--to', `${Number(volume.value) * 50}%`);
    const volumeText = h('output', { class: 'prop-unit' }, `${Math.round(clip.volume * 100)} %`);
    fill();
    return h('fieldset', { class: 'group' },
      h('legend', null, 'Sonido'),
      h('div', { class: 'prop prop-plain' },
        iconButton(clip.muted ? 'muted' : 'sound', clip.muted ? 'Activar audio' : 'Silenciar', () => change((cl) => ({ ...cl, muted: !cl.muted })), clip.muted ? 'is-on' : ''),
        h('span', { class: 'prop-label is-static' }, 'Volumen'), volumeText, volume),
      h('p', { class: 'note' }, 'Los fundidos de entrada y salida están en la pestaña Clip: afectan a la imagen y al sonido.'),
    );
  }

  /** The histogram of the picture as it leaves the monitor, with everything applied. */
  function resultScope(): HTMLElement {
    const view = histogramView(() => engine.probe(), 'Histograma de la imagen final', 'Sin imagen que medir.');
    tickers.push(() => view.update());
    return h('fieldset', { class: 'group group-pinned' }, h('legend', null, 'Imagen final'), view.element);
  }

  function clipTabs(clip: Clip): Tab[] {
    const project = store.project;
    const kind = clipKind(project, clip);
    const asset = clip.source.type === 'asset' ? findAsset(project, clip.source.assetId) : undefined;
    const props = propsFor(kind);
    const group = (name: PropGroup) => propGroup(clip, name, props.filter((p) => PROPS[p].group === name), kind);
    const hasPicture = kind !== 'audio' && kind !== 'missing';
    const pictureAsset = asset && asset.kind !== 'audio' ? asset : undefined;
    const tabs: (Tab | false)[] = [
      clip.source.type === 'text' && { id: 'text', label: 'Texto', build: () => textSections(clip) },
      { id: 'clip', label: 'Clip', build: () => [pictureAsset ? sourceSection(pictureAsset) : null, group('view'), group('transform'), timeSection(clip, kind)] },
      hasPicture && { id: 'masks', label: 'Máscaras', build: () => [masksSection(app, c, clip, clipBox(project, store.sequence, clip, clip.props) !== null)] },
      hasPicture && { id: 'color', label: 'Color', build: () => [
        resultScope(), group('light'), group('levels'), group('color'), group('tone'),
        pictureAsset ? cameraSection(app, c, pictureAsset, project) : null,
      ] },
      hasSound(project, clip) && { id: 'sound', label: 'Sonido', build: () => [soundSection(clip)] },
    ];
    return tabs.filter((tab): tab is Tab => tab !== false);
  }

  function sequenceTabs(): Tab[] {
    const { luts } = store.project;
    const sequence = store.sequence;
    const now = () => store.sequence;
    const set = (patch: Partial<Pick<typeof sequence, 'name' | 'width' | 'height' | 'fps'>>) =>
      store.mutate(store.onSequence((s) => ({ ...s, ...patch })));
    const even = (v: number) => clamp(Math.round(v / 2) * 2, 16, 7680);
    const preset = h('select', { class: 'select', onchange: () => {
      const chosen = SEQUENCE_PRESETS[Number(preset.value)];
      if (chosen) actions.changeSequence(sequence.id, { width: chosen.width, height: chosen.height });
    } },
      ...SEQUENCE_PRESETS.map((p, i) => h('option', { value: String(i) }, p.label)), h('option', { value: '-1' }, 'A medida'));
    refreshers.push(() => {
      preset.value = String(SEQUENCE_PRESETS.findIndex((p) => p.width === now().width && p.height === now().height));
    });
    const settings = (): Section[] => [
      h('fieldset', { class: 'group' },
        h('legend', null, 'Proyecto'),
        c.field('Nombre', c.text(() => store.project.name, (value) => store.mutate((p) => ({ ...p, name: value.trim() || 'Sin título' })))),
      ),
      h('fieldset', { class: 'group' },
        h('legend', null, 'Secuencia'),
        c.field('Nombre', c.text(() => now().name, (value) => set({ name: value.trim() || 'Secuencia' }))),
        c.field('Tamaño', preset),
        c.field('Ancho (px)', c.number(() => now().width, (v) => set({ width: even(v) }), { min: 16, max: 7680, step: 2 })),
        c.field('Alto (px)', c.number(() => now().height, (v) => set({ height: even(v) }), { min: 16, max: 7680, step: 2 })),
        c.field('Fotogramas/s', c.number(() => now().fps, (v) => set({ fps: v }), { min: 1, max: 120, step: 1 })),
      ),
      h('p', { class: 'note' }, 'Selecciona un clip para reencuadrarlo, animarlo, enmascararlo o corregir su color.'),
    ];
    const look = (): Section[] => [
      resultScope(),
      camerasGroup(app, c, () => openMatchDialog(app)),
      luts.length > 0 ? h('fieldset', { class: 'group' },
        h('legend', null, 'Tablas de color (LUT)'),
        ...luts.map((lut) => h('div', { class: 'list-row', title: lut.path },
          h('span', { class: 'list-row-name' }, lut.name),
          iconButton('trash', `Quitar ${lut.name} del proyecto`, () => store.commit((p) => removeLut(p, lut.id))))),
      ) : null,
    ];
    return [{ id: 'sequence', label: 'Secuencia', build: settings }, { id: 'color', label: 'Color', build: look }];
  }

  /** Everything that decides which controls exist. Values shown inside them refresh on their own. */
  function structureOf(clip: Clip | undefined): string {
    const { project } = store;
    const shared = [project.cameras.map((cam) => [cam.id, cam.name]), project.luts, project.assets.filter((a) => a.kind === 'image').map((a) => a.id)];
    if (!clip) return JSON.stringify(['sequence', store.sequence.id, shared, project.assets.map((a) => a.cameraId)]);
    const asset = clip.source.type === 'asset' ? findAsset(project, clip.source.assetId) : undefined;
    return JSON.stringify([
      clip.id, clipKind(project, clip), asset, clip.muted, clip.volume, clip.filter !== null, takesSpeed(project, clip),
      clip.source.type === 'text' ? clip.source.style === null : clip.source,
      clip.masks.map((m) => [m.id, m.name, m.shape.type, m.shape.type === 'path' && m.shape.points.length < 3]),
      store.ui.maskId, shared,
    ]);
  }

  function tabButton(tab: Tab, active: boolean): HTMLElement {
    return h('button', {
      class: `tab ${active ? 'is-active' : ''}`, type: 'button', role: 'tab', 'aria-selected': String(active), tabindex: active ? 0 : -1,
      onclick: () => { wanted = tab.id; render(); },
      onkeydown: (event: KeyboardEvent) => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        const tabs = [...tabBar.querySelectorAll<HTMLElement>('.tab')];
        const next = tabs[tabs.indexOf(event.currentTarget as HTMLElement) + step];
        if (!step || !next) return;
        event.preventDefault();
        next.click();
        tabBar.querySelector<HTMLElement>('.tab.is-active')?.focus();
      },
    }, tab.label);
  }

  function render(): void {
    const clip = actions.selectedClip();
    const next = `${wanted}|${structureOf(clip)}`;
    if (next !== structure) {
      structure = next;
      refreshers = [];
      tickers = [];
      c = createControls(store, refreshers);
      propRow = createPropRow(app, refreshers);
      const tabs = clip ? clipTabs(clip) : sequenceTabs();
      const active = tabs.find((tab) => tab.id === wanted) ?? tabs[0];
      const name = h('span');
      title.replaceChildren(icon(clip ? KIND_ICON[clipKind(store.project, clip)] : 'sequence'), name);
      // A title is named after what it says, so the name follows the typing.
      refreshers.push(() => {
        const shown = actions.selectedClip();
        name.textContent = shown ? clipLabel(store.project, shown) : store.sequence.name;
      });
      tabBar.replaceChildren(...tabs.map((tab) => tabButton(tab, tab === active)));
      body.replaceChildren(...active.build().filter((section): section is HTMLElement => section !== null));
      const samePage = page === `${active.id}|${clip?.id ?? ''}`;
      page = `${active.id}|${clip?.id ?? ''}`;
      if (!samePage) body.scrollTop = 0;
      tickers.forEach((tick) => tick());
    }
    refreshers.forEach((refresh) => refresh());
  }

  setInterval(() => {
    if (root.isConnected && !document.hidden) tickers.forEach((tick) => tick());
  }, SCOPE_INTERVAL);

  store.subscribe(render);
  engine.onChange(render);
  render();
  return root;
}
