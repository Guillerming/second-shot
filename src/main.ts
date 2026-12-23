import '@fontsource-variable/ibm-plex-sans';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles/tokens.css';
import './styles/app.css';
import { mountApp } from './ui/app';
import { h } from './ui/dom';

const host = document.getElementById('app')!;
const missing = [
  ['VideoDecoder' in window, 'WebCodecs'],
  [!!document.createElement('canvas').getContext('webgl2'), 'WebGL2'],
].filter(([ok]) => !ok).map(([, name]) => name);

if (missing.length > 0) {
  host.append(h('div', { class: 'fatal' },
    h('h1', null, 'Este navegador se queda corto'),
    h('p', null, `Second Shot necesita ${missing.join(' y ')}. Ábrelo en una versión reciente de Chrome o Edge.`)));
} else {
  mountApp(host).then((app) => {
    // Handy from the console while developing; never present in a production build.
    if (import.meta.env.DEV) Object.assign(window, { secondShot: app });
  }).catch((error) => {
    console.error(error);
    host.append(h('div', { class: 'fatal' }, h('h1', null, 'No pude arrancar'), h('p', null, String(error?.message ?? error))));
  });
}
