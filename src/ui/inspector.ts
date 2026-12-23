import { evaluate, isAnimated, keyframeAt, neighborKeyframe, toggleAnimation, toggleKeyframe } from '../core/keyframes';
import { DEFAULT_PROPS, PROPS, type PropGroup } from '../core/props';
import { SEQUENCE_PRESETS, findAsset, updateAsset, updateClip } from '../core/project';
import { PROP_NAMES, type Asset, type Clip, type Lens, type Projection, type PropName } from '../core/types';
import type { AppContext } from './context';
import { clamp, h, icon, iconButton } from './dom';

const GROUP_TITLE: Record<PropGroup, string> = { view: 'Encuadre 360', transform: 'Transformación', color: 'Color' };
const VIEW_ONLY: readonly PropName[] = ['yaw', 'pitch', 'roll', 'fov'];
const FLAT_ONLY: readonly PropName[] = ['x', 'y', 'scale', 'rotation'];
const TINY_PLANET = { yaw: 0, pitch: -90, roll: 0, fov: 300 } as const;

export function createInspector(app: AppContext): HTMLElement {
  const { store, engine, actions } = app;
  const body = h('div', { class: 'inspector-body' });
  const root = h('section', { class: 'panel inspector', 'aria-label': 'Inspector' },
    h('header', { class: 'panel-head' }, h('h2', null, 'Inspector')), body);

  let structure = '';
  let refreshers: (() => void)[] = [];

  const numberInput = (value: number, attrs: Record<string, unknown>, onChange: (value: number) => void) =>
    h('input', { class: 'num', type: 'number', value: String(value), ...attrs, onchange: (e: Event) => {
      const next = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(next)) onChange(next);
    } });

  const field = (label: string, control: HTMLElement) => h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), control);

  /** One animatable property: stopwatch, draggable label, number, keyframe navigation. */
  function propRow(clipId: string, prop: PropName): HTMLElement {
    const meta = PROPS[prop];
    const current = () => actions.selectedClip();
    const change = (update: (clip: Clip) => Clip) => store.commit((p) => updateClip(p, clipId, update));
    const jump = (direction: -1 | 1) => {
      const clip = current();
      const time = clip && neighborKeyframe(clip, prop, actions.clipTime(clip), direction);
      if (clip && time !== null && time !== undefined) engine.seek(clip.start + (time - clip.in));
    };

    const input = numberInput(0, { min: meta.min, max: meta.max, step: meta.step, 'aria-label': meta.label }, (value) => {
      store.begin();
      actions.setProp(clipId, prop, value);
    });
    const stopwatch = iconButton('clock', `Animar ${meta.label.toLowerCase()}`, () => change((c) => toggleAnimation(c, prop, actions.clipTime(c))), 'prop-anim');
    const diamond = iconButton('diamond', 'Añadir o quitar keyframe aquí', () => change((c) => toggleKeyframe(c, prop, actions.clipTime(c))), 'prop-key');
    const nav = h('span', { class: 'prop-nav' },
      iconButton('prev', 'Keyframe anterior', () => jump(-1)), diamond, iconButton('next', 'Keyframe siguiente', () => jump(1)));

    const label = h('span', { class: 'prop-label', title: 'Arrastra para cambiar el valor' }, meta.label);
    label.addEventListener('pointerdown', (event) => {
      const clip = current();
      if (!clip) return;
      label.setPointerCapture(event.pointerId);
      store.begin();
      const startX = event.clientX;
      const startValue = evaluate(clip, prop, actions.clipTime(clip));
      const move = (e: PointerEvent) => {
        const raw = startValue + (e.clientX - startX) * meta.step * (e.shiftKey ? 10 : 1);
        actions.setProp(clipId, prop, Math.round(raw / meta.step) * meta.step);
      };
      label.addEventListener('pointermove', move);
      label.addEventListener('pointerup', () => label.removeEventListener('pointermove', move), { once: true });
    });

    refreshers.push(() => {
      const clip = current();
      if (!clip) return;
      const time = actions.clipTime(clip);
      const animated = isAnimated(clip, prop);
      if (document.activeElement !== input) input.value = String(Math.round(evaluate(clip, prop, time) * 100) / 100);
      stopwatch.classList.toggle('is-on', animated);
      stopwatch.setAttribute('aria-pressed', String(animated));
      nav.hidden = !animated;
      diamond.classList.toggle('is-on', !!keyframeAt(clip, prop, time));
    });
    return h('div', { class: 'prop' }, stopwatch, label, input, h('span', { class: 'prop-unit' }, meta.unit), nav);
  }

  function sourceSection(asset: Asset): HTMLElement {
    const patch = (change: Partial<Asset>) => store.commit((p) => updateAsset(p, asset.id, change));
    const projection = h('select', { class: 'select', onchange: () => patch({ projection: projection.value as Projection }) },
      h('option', { value: 'flat' }, 'Plano'),
      h('option', { value: 'equirect' }, '360 ya cosido (equirrectangular)'),
      h('option', { value: 'dualfisheye' }, '360 de dos lentes (ojo de pez)'),
    );
    projection.value = asset.projection;
    return h('fieldset', { class: 'group' },
      h('legend', null, 'Fuente'),
      field('Tipo de imagen', projection),
      asset.projection === 'dualfisheye' && field('Ángulo de cada lente',
        numberInput(asset.lensFov, { min: 150, max: 240, step: 0.5 }, (v) => patch({ lensFov: clamp(v, 150, 240) }))),
      asset.projection === 'dualfisheye' && h('label', { class: 'check' },
        h('input', { type: 'checkbox', checked: asset.lensSwap, onchange: (e: Event) => patch({ lensSwap: (e.target as HTMLInputElement).checked }) }),
        'Intercambiar lentes'),
      asset.projection === 'dualfisheye' && h('p', { class: 'note' }, 'Experimental: une las dos lentes sin estabilizar. Ajusta el ángulo hasta que la costura encaje.'),
    );
  }

  function clipPanel(clip: Clip, asset: Asset): HTMLElement[] {
    const is360 = asset.projection !== 'flat';
    const change = (update: (clip: Clip) => Clip) => store.commit((p) => updateClip(p, clip.id, update));
    const shown = PROP_NAMES.filter((p) => !(is360 ? FLAT_ONLY : VIEW_ONLY).includes(p));
    const sections: HTMLElement[] = [h('div', { class: 'inspector-title' },
      icon(asset.kind === 'audio' ? 'music' : is360 ? 'sphere' : 'film'), h('span', null, asset.name))];

    if (asset.kind === 'video') {
      sections.push(sourceSection(asset));
      for (const group of ['view', 'transform', 'color'] as const) {
        const props = shown.filter((p) => PROPS[p].group === group);
        if (props.length === 0) continue;
        const lens = h('select', { class: 'select', onchange: () => change((c) => ({ ...c, lens: lens.value as Lens })) },
          h('option', { value: 'rect' }, 'Normal'), h('option', { value: 'stereo' }, 'Gran angular'));
        lens.value = clip.lens;
        const reset = () => change((c) => ({
          ...c,
          props: { ...c.props, ...Object.fromEntries(props.map((p) => [p, DEFAULT_PROPS[p]])) },
          keyframes: Object.fromEntries(Object.entries(c.keyframes).filter(([p]) => !props.includes(p as PropName))),
        }));
        sections.push(h('fieldset', { class: 'group' },
          h('legend', null, GROUP_TITLE[group]),
          group === 'view' && field('Lente', lens),
          ...props.map((p) => propRow(clip.id, p)),
          h('div', { class: 'group-actions' },
            group === 'view' && h('button', { class: 'btn btn-quiet btn-small', type: 'button',
              onclick: () => change((c) => ({ ...c, lens: 'stereo', keyframes: Object.fromEntries(Object.entries(c.keyframes).filter(([p]) => !(p in TINY_PLANET))), props: { ...c.props, ...TINY_PLANET } })) }, 'Planeta'),
            h('button', { class: 'btn btn-quiet btn-small', type: 'button', onclick: reset }, 'Restablecer'),
          ),
        ));
      }
    }

    const volume = h('input', { type: 'range', min: 0, max: 2, step: 0.01, value: String(clip.volume), 'aria-label': 'Volumen',
      oninput: () => { volumeText.textContent = `${Math.round(Number(volume.value) * 100)} %`; },
      onchange: () => change((c) => ({ ...c, volume: Number(volume.value) })) });
    const volumeText = h('output', { class: 'prop-unit' }, `${Math.round(clip.volume * 100)} %`);
    const maxFade = clip.duration / 2;
    sections.push(h('fieldset', { class: 'group' },
      h('legend', null, asset.hasAudio ? 'Audio y fundidos' : 'Fundidos'),
      asset.hasAudio && h('div', { class: 'prop' },
        iconButton(clip.muted ? 'muted' : 'sound', clip.muted ? 'Activar audio' : 'Silenciar', () => change((c) => ({ ...c, muted: !c.muted })), clip.muted ? 'is-on' : ''),
        h('span', { class: 'prop-label is-static' }, 'Volumen'), volume, volumeText),
      field('Fundido de entrada (s)', numberInput(clip.fadeIn, { min: 0, max: maxFade, step: 0.1 }, (v) => change((c) => ({ ...c, fadeIn: clamp(v, 0, maxFade) })))),
      field('Fundido de salida (s)', numberInput(clip.fadeOut, { min: 0, max: maxFade, step: 0.1 }, (v) => change((c) => ({ ...c, fadeOut: clamp(v, 0, maxFade) })))),
    ));
    return sections;
  }

  function sequencePanel(): HTMLElement[] {
    const { sequence, name } = store.project;
    const set = (patch: Partial<typeof sequence>) => store.commit((p) => ({ ...p, sequence: { ...p.sequence, ...patch } }));
    const even = (v: number) => clamp(Math.round(v / 2) * 2, 16, 7680);
    const preset = h('select', { class: 'select', onchange: () => {
      const chosen = SEQUENCE_PRESETS[Number(preset.value)];
      if (chosen) set({ width: chosen.width, height: chosen.height });
    } },
      ...SEQUENCE_PRESETS.map((p, i) => h('option', { value: String(i) }, p.label)), h('option', { value: '-1' }, 'A medida'));
    preset.value = String(SEQUENCE_PRESETS.findIndex((p) => p.width === sequence.width && p.height === sequence.height));
    return [
      h('div', { class: 'inspector-title' }, icon('film'), h('span', null, 'Secuencia')),
      h('fieldset', { class: 'group' },
        h('legend', null, 'Proyecto'),
        field('Nombre', h('input', { class: 'text', type: 'text', value: name,
          onchange: (e: Event) => store.commit((p) => ({ ...p, name: (e.target as HTMLInputElement).value.trim() || 'Sin título' })) })),
      ),
      h('fieldset', { class: 'group' },
        h('legend', null, 'Formato de salida'),
        field('Tamaño', preset),
        field('Ancho (px)', numberInput(sequence.width, { min: 16, max: 7680, step: 2 }, (v) => set({ width: even(v) }))),
        field('Alto (px)', numberInput(sequence.height, { min: 16, max: 7680, step: 2 }, (v) => set({ height: even(v) }))),
        field('Fotogramas por segundo', numberInput(sequence.fps, { min: 1, max: 120, step: 1 }, (v) => set({ fps: clamp(v, 1, 120) }))),
      ),
      h('p', { class: 'note' }, 'Selecciona un clip para reencuadrarlo, animarlo o corregir su color.'),
    ];
  }

  function render(): void {
    const clip = actions.selectedClip();
    const asset = clip && findAsset(store.project, clip.assetId);
    const next = clip && asset
      ? JSON.stringify([clip.id, asset, clip.lens, clip.muted, clip.volume, clip.fadeIn, clip.fadeOut, clip.duration])
      : JSON.stringify(['sequence', store.project.sequence, store.project.name]);
    if (next !== structure) {
      structure = next;
      refreshers = [];
      body.replaceChildren(...(clip && asset ? clipPanel(clip, asset) : sequencePanel()));
    }
    refreshers.forEach((refresh) => refresh());
  }

  store.subscribe(render);
  engine.onChange(render);
  render();
  return root;
}
