import { hearSamples } from '../media/speech';
import { MicrophoneError, listen, say } from '../platform/voice';
import { h, icon } from './dom';
import type { Mood, Orb } from './magicOrb';

/** Silence that ends an answer. People stop to think while they explain an idea. */
const SILENCE_SECONDS = 2;
const LONGEST_SECONDS = 180;
/** The microphone is never left open for somebody who went away. */
const MAX_WAIT_SECONDS = 45;
/** The app speaks Spanish, and so is it spoken to: a short answer is too little to tell the language from. */
const LANGUAGE = 'es';

const HINTS: Readonly<Record<Mood, string>> = {
  speaking: 'Pulsa para saltar', listening: 'Te escucho', thinking: 'Un momento…', waiting: '',
};

export interface AskOptions {
  /** Seconds without a word after which there is no answer. Null waits for one. */
  readonly patience: number | null;
}

/** The system does not say how loud its own voice is: each word gives a push that fades. */
const WORD_PUSH_MS = 170;

/** The conversation as it is seen and heard: the app says something and waits for an answer, spoken or typed. */
export interface Conversation {
  readonly element: HTMLElement;
  /** Says something and resolves to the answer, empty when there is none. */
  ask(text: string, options: AskOptions): Promise<string>;
  /** Says something and shows controls to answer it with. Does not wait for the voice. */
  show(text: string, ...controls: Node[]): void;
  /** Shows that it is working, with an optional line below and the share that is done. */
  think(text: string, detail?: string, done?: number | null): void;
}

export function createConversation(orb: Orb, modelId: string | null, signal: AbortSignal): Conversation {
  // What is seen is drawn behind; this is its place on the page, and what is pressed.
  const ball = h('button', { class: 'magic-ball', type: 'button' });
  const line = h('h2', { class: 'magic-line', 'aria-live': 'polite' });
  const hint = h('p', { class: 'magic-hint' });
  const heard = h('p', { class: 'magic-heard' });
  const controls = h('div', { class: 'magic-controls' });
  const element = h('div', { class: 'magic-talk' }, ball, line, hint, heard, controls);
  /** Ends the voice under way, so a new line never talks over the last one. */
  let hush = new AbortController();
  let onOrb = () => {};
  ball.addEventListener('click', () => onOrb());
  signal.addEventListener('abort', () => hush.abort(), { once: true });

  function setMood(mood: Mood, label = HINTS[mood]): void {
    element.dataset.mood = mood;
    hint.textContent = label;
    ball.setAttribute('aria-label', mood === 'speaking' ? 'Saltar la voz' : mood === 'listening' ? 'Ya está' : 'Magic Edit');
    orb.setMood(mood);
    orb.setLevel(0);
    orb.setProgress(null);
    if (mood !== 'speaking' && mood !== 'listening') onOrb = () => {};
  }

  /** The words come up one after another. Read as a whole by a screen reader. */
  function write(text: string): void {
    if (line.getAttribute('aria-label') === text) return;
    line.setAttribute('aria-label', text);
    line.replaceChildren(...text.split(' ').flatMap((word, index) => {
      const span = h('span', { class: 'magic-word', 'aria-hidden': 'true' }, word);
      span.style.animationDelay = `${index * 45}ms`;
      return [span, ' '];
    }));
  }

  function speak(text: string): Promise<void> {
    hush.abort();
    hush = new AbortController();
    write(text);
    if (signal.aborted) return Promise.resolve();
    let fade = 0;
    return say(text, hush.signal, () => {
      orb.setLevel(0.35 + Math.random() * 0.4);
      clearTimeout(fade);
      fade = window.setTimeout(() => orb.setLevel(0.12), WORD_PUSH_MS);
    });
  }

  /** Listens once. Null when nobody said anything. */
  async function hear(patience: number | null, finish: AbortSignal, drop: AbortSignal, onHeard: () => void): Promise<string | null> {
    setMood('listening');
    const samples = await listen({
      silence: SILENCE_SECONDS,
      longest: LONGEST_SECONDS,
      patience: patience ?? MAX_WAIT_SECONDS,
      finish,
      signal: drop,
      onLevel: (level, talking) => {
        orb.setLevel(level);
        if (talking && hint.textContent === HINTS.listening) hint.textContent = 'Sigue. Cuando calles, continúo';
      },
    });
    if (!samples || drop.aborted) return null;
    onHeard();
    setMood('thinking');
    const result = await hearSamples(samples, { modelId: modelId!, language: LANGUAGE, signal: drop, answer: true });
    if (!result.ok) {
      if (result.cancelled) return null;
      throw new Error(result.message ?? 'No he podido entender el audio.');
    }
    return result.value.segments.map((s) => s.text.trim()).join(' ').trim() || null;
  }

  async function ask(text: string, { patience }: AskOptions): Promise<string> {
    signal.throwIfAborted();
    heard.textContent = '';
    return new Promise((resolve, reject) => {
      /** Stops the microphone: the answer is coming another way. Talking again starts with a new one. */
      let drop = new AbortController();
      let finish = new AbortController();
      const stopAll = () => {
        hush.abort();
        drop.abort();
      };
      const end = (answer: string) => {
        signal.removeEventListener('abort', leave);
        stopAll();
        controls.replaceChildren();
        if (answer) heard.textContent = `«${answer}»`;
        setMood('thinking');
        resolve(answer);
      };
      const leave = () => {
        stopAll();
        reject(signal.reason);
      };
      signal.addEventListener('abort', leave, { once: true });

      const field = h('input', { class: 'magic-type', type: 'text', placeholder: modelId ? 'O escríbelo aquí' : 'Escríbelo aquí', 'aria-label': 'Tu respuesta' });
      const done = h('button', { class: 'magic-pill', type: 'button', onclick: () => finish.abort() }, 'Ya está');
      const again = h('button', { class: 'magic-pill', type: 'button', hidden: true, onclick: () => void turn() }, icon('mic'), 'Hablar');
      const skip = h('button', { class: 'magic-pill', type: 'button', onclick: () => end('') }, 'Nada más');
      const form = h('form', { class: 'magic-answer', onsubmit: (event: Event) => {
        event.preventDefault();
        if (field.value.trim()) end(field.value.trim());
      } }, field, done, again, patience !== null && skip);
      // Whoever starts typing does not want to be listened to.
      field.addEventListener('input', () => {
        if (drop.signal.aborted || !modelId) return;
        stopAll();
        pause('Pulsa Intro para enviarlo');
      });
      controls.replaceChildren(form);

      const pause = (why: string) => {
        setMood('waiting', why);
        done.hidden = true;
        again.hidden = false;
      };

      async function turn(): Promise<void> {
        drop = new AbortController();
        finish = new AbortController();
        const { signal: dropped } = drop;
        done.hidden = false;
        again.hidden = true;
        onOrb = () => finish.abort();
        try {
          const answer = await hear(patience, finish.signal, dropped, () => { done.hidden = true; });
          if (dropped.aborted) return;
          if (answer) end(answer);
          else if (patience !== null) end('');
          else pause('No te he oído. Pulsa «Hablar» o escríbelo.');
        } catch (error) {
          if (dropped.aborted) return;
          if (!(error instanceof MicrophoneError)) console.error(error);
          pause(error instanceof Error ? error.message : String(error));
        }
      }

      setMood('speaking');
      onOrb = () => hush.abort();
      done.hidden = true;
      const { signal: typed } = drop;
      void speak(text).then(() => {
        if (typed.aborted) return;
        if (modelId) void turn();
        else {
          setMood('waiting', '');
          field.focus();
        }
      });
    });
  }

  return {
    element,
    ask,
    show(text, ...nodes) {
      heard.textContent = '';
      setMood('waiting');
      controls.replaceChildren(...nodes);
      void speak(text);
    },
    think(text, detail = '', done = null) {
      controls.replaceChildren();
      heard.textContent = '';
      setMood('thinking', detail);
      orb.setProgress(done);
      write(text);
    },
  };
}
