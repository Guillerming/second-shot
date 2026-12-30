import { NO_ANSWERS, type Answers, type Brief } from '../core/magic/brief';
import type { Heard } from '../core/magic/footage';
import type { Asset } from '../core/types';
import { makeEdit, startListening, understand, type MagicResult, type MagicStage } from '../magic/run';
import { native } from '../platform/native';
import type { AppContext } from './context';
import { h, iconButton, toast } from './dom';
import { createConversation, type Conversation } from './magicConversation';
import { createFilePicker } from './magicFiles';
import { createOrb, type Orb, type Place } from './magicOrb';
import { prepare } from './magicSetup';

const LINES = {
  idea: 'Explica brevemente tu idea. Luego elegiremos los clips y otras configuraciones.',
  files: 'Elige los archivos que quieres incluir en tu vídeo.',
  purpose: '¿Qué pretendes hacer con este vídeo? ¿Enviarlo por WhatsApp, subirlo a Instagram…?',
  notes: 'Si tienes algún apunte final, dilo ahora.',
} as const;

/** How long the last question waits for somebody with nothing to add. */
const NOTES_PATIENCE = 6;

const STAGES: Readonly<Record<MagicStage['kind'], string>> = {
  listening: 'Escuchando tus clips…', looking: 'Mirando tus clips…', deciding: 'Montando el vídeo…',
};

/** The ball follows its place on the page, wherever each step puts it. */
function follow(orb: Orb, stage: HTMLElement): () => void {
  let frame = 0;
  const look = () => {
    const box = stage.querySelector('.magic-ball')?.getBoundingClientRect();
    if (box?.width) orb.moveTo({ x: box.x + box.width / 2, y: box.y + box.height / 2, radius: box.width / 2 });
    frame = requestAnimationFrame(look);
  };
  look();
  return () => cancelAnimationFrame(frame);
}

/** Waits for something, or fails as soon as the user leaves: closing never waits for what is still winding down. */
function orLeave<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  work.catch(() => {});
  return Promise.race([work, new Promise<never>((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  })]);
}

const LEAVE_MS = 420;

/**
 * Magic Edit: a conversation, out loud, that ends with the video edited on the timeline.
 * Resolves to the edit, or to null when the user leaves before there is one. `home` is where
 * the ball comes from and goes back to.
 */
export async function openMagicDialog(app: AppContext, home: Place): Promise<MagicResult | null> {
  app.engine.pause();
  const leaving = new AbortController();
  const { signal } = leaving;
  const light = h('canvas', { class: 'magic-light', 'aria-hidden': 'true' });
  const stage = h('div', { class: 'magic-stage' });
  const settings = h('button', { class: 'magic-link', type: 'button' }, 'Conexión con Claude');
  const dialog = h('dialog', { class: 'magic', 'aria-label': 'Magic Edit' },
    light, iconButton('close', 'Cerrar', () => leaving.abort(), 'magic-close'), stage,
    h('footer', { class: 'magic-foot' }, h('p', null, 'Tu voz se queda en este Mac. A Claude le llegan tus palabras, la transcripción de los clips y fotogramas sueltos.'), settings));
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    leaving.abort();
  });
  document.body.append(dialog);
  dialog.showModal();
  const orb = createOrb(light);
  orb.moveTo(home);
  orb.start();
  const unfollow = follow(orb, stage);

  let reconfigure = false;
  native.blockSleep(true);
  try {
    for (;;) {
      // The settings start the conversation over: leaving a round never closes the dialog.
      const round = new AbortController();
      const both = AbortSignal.any([signal, round.signal]);
      settings.onclick = () => {
        reconfigure = true;
        round.abort();
      };
      try {
        orb.setMood('waiting');
        settings.hidden = true;
        const { modelId } = await orLeave(both, prepare(stage, { signal: both, always: reconfigure }));
        reconfigure = false;
        settings.hidden = false;
        const talk = createConversation(orb, modelId, both);
        stage.replaceChildren(talk.element);
        return await orLeave(both, converse(app, talk, modelId, both, () => { settings.hidden = true; }));
      } catch (error) {
        if (signal.aborted) return null;
        if (!round.signal.aborted) throw error;
      } finally {
        round.abort();
      }
    }
  } catch (error) {
    console.error(error);
    toast(`Magic Edit ha fallado: ${error instanceof Error ? error.message : String(error)}`, 'error');
    return null;
  } finally {
    leaving.abort();
    native.blockSleep(false);
    unfollow();
    orb.setProgress(null);
    orb.moveTo(home);
    dialog.classList.add('is-leaving');
    setTimeout(() => {
      orb.dispose();
      dialog.close();
      dialog.remove();
    }, LEAVE_MS);
  }
}

async function converse(
  app: AppContext, talk: Conversation, modelId: string | null, signal: AbortSignal, onWork: () => void,
): Promise<MagicResult> {
  let answers: Answers = { ...NO_ANSWERS, idea: await talk.ask(LINES.idea, { patience: null }) };
  // Claude reads the idea while the user looks for the files.
  const reading = understand(answers, signal);
  reading.catch(() => {});

  const { generation } = app.media;
  const assets = await chooseFiles(app, talk, signal);
  let listened = 0;
  let onListened = () => {};
  const listenAll = () => startListening(app, assets, modelId, signal, (done) => {
    listened = done;
    onListened();
  });
  let hearing: Promise<Heard[]> = listenAll();

  talk.think('Un momento…');
  let brief: Brief = await insist(talk, signal, (again) => (again ? understand(answers, signal) : reading));
  if (!brief.knowsPurpose) {
    answers = { ...answers, purpose: await talk.ask(LINES.purpose, { patience: null }) };
    brief = await insist(talk, signal, () => understand(answers, signal));
  }
  if (brief.question) {
    const { question } = brief;
    answers = { ...answers, extra: { question, answer: await talk.ask(question, { patience: null }) } };
  }
  const notes = await talk.ask(LINES.notes, { patience: NOTES_PATIENCE });
  if (notes) answers = { ...answers, notes };

  onWork();
  const showStage = (current: MagicStage) => (current.kind === 'deciding' ? talk.think(STAGES.deciding)
    : talk.think(STAGES[current.kind], `${Math.min(current.done + 1, current.total)} de ${current.total}`, current.done / current.total));
  return insist(talk, signal, async (again) => {
    if (again) hearing = hearing.catch(() => listenAll());
    if (notes || answers.extra) {
      talk.think('Un momento…');
      brief = await understand(answers, signal);
    }
    onListened = () => { if (listened < assets.length) showStage({ kind: 'listening', done: listened, total: assets.length }); };
    onListened();
    return makeEdit(app, { assets, generation, heard: hearing, answers, brief, signal, onStage: showStage });
  });
}

/** Runs something and, when it fails, says why and offers to do it again. */
async function insist<T>(talk: Conversation, signal: AbortSignal, work: (again: boolean) => Promise<T>): Promise<T> {
  for (let again = false; ; again = true) {
    try {
      return await work(again);
    } catch (error) {
      signal.throwIfAborted();
      console.warn('Magic Edit:', error);
      const message = error instanceof Error ? error.message : String(error);
      await new Promise<void>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        talk.show(message, h('button', { class: 'magic-pill magic-pill-strong', type: 'button', onclick: () => resolve() }, 'Reintentar'));
      });
      talk.think('Un momento…');
    }
  }
}

/** Lets the user pick the files. Resolves to them, open. */
function chooseFiles(app: AppContext, talk: Conversation, signal: AbortSignal): Promise<Asset[]> {
  return new Promise((resolve, reject) => {
    const picker = createFilePicker(app, resolve);
    signal.addEventListener('abort', () => {
      // Also covers the files already in use: what reached the project stays open.
      picker.dispose();
      reject(signal.reason);
    }, { once: true });
    talk.show(LINES.files, picker.element);
  });
}
