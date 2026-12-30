import '@fontsource-variable/ibm-plex-sans';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles/tokens.css';
import './styles/app.css';
import './styles/magic.css';
import { hasNative, native } from './platform/native';
import { mountApp } from './ui/app';
import { h } from './ui/dom';

const host = document.getElementById('app')!;
const missing = [
  [hasNative(), 'abrirse como app de escritorio (npm run dev)'],
  ['VideoDecoder' in window, 'WebCodecs'],
  [!!document.createElement('canvas').getContext('webgl2'), 'WebGL2'],
].filter(([ok]) => !ok).map(([, name]) => name);

if (missing.length > 0) {
  host.append(h('div', { class: 'fatal' },
    h('h1', null, 'No puedo arrancar aquí'),
    h('p', null, `Second Shot necesita ${missing.join(' y ')}.`)));
} else {
  mountApp(host).then((app) => {
    // Handle for the console and the automated tests; absent in a normal run of the installed app.
    if (native.debug) Object.assign(window, { secondShot: app });
  }).catch((error) => {
    console.error(error);
    host.append(h('div', { class: 'fatal' }, h('h1', null, 'No pude arrancar'), h('p', null, String(error?.message ?? error))));
  });
}
