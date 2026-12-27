// Runs in a process of its own (Electron utility process): loads a Whisper model from disk
// and turns speech into timed text. It never touches the network: the model has to be
// installed already, and remote loading is switched off.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const SAMPLE_RATE = 16_000;
/** Whisper listens to 30 seconds at a time. */
const WINDOW_SECONDS = 30;
/** How far back from the end of a window to look for a pause to cut at, so words are not split. */
const SEARCH_SECONDS = 4;
const FRAME_SECONDS = 0.1;
/** Below this peak a window is silence: skipped, because the model invents text for silence. */
const SILENCE_PEAK = 0.004;

const post = (message) => process.parentPort.postMessage(message);

/** Sample index of the quietest moment near the end of a window. */
function quietCut(samples, from, to) {
  const frame = Math.round(FRAME_SECONDS * SAMPLE_RATE);
  let best = to;
  let lowest = Infinity;
  for (let start = Math.max(from, to - SEARCH_SECONDS * SAMPLE_RATE); start + frame <= to; start += frame) {
    let energy = 0;
    for (let i = start; i < start + frame; i++) energy += samples[i] * samples[i];
    if (energy < lowest) {
      lowest = energy;
      best = start + Math.round(frame / 2);
    }
  }
  return best;
}

function peakOf(samples) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  return peak;
}

/**
 * The language spoken in a stretch of audio, as a two-letter code. The library does not
 * detect it (it writes English when it is not told), so this asks the model directly:
 * after its start mark, the first thing a multilingual Whisper writes is the language.
 */
async function detectLanguage(transcriber, Tensor, samples) {
  const config = transcriber.model.generation_config;
  if (!config?.is_multilingual || !config.lang_to_id) return null;
  const { input_features } = await transcriber.processor(samples);
  const start = new Tensor('int64', BigInt64Array.from([BigInt(config.decoder_start_token_id)]), [1, 1]);
  const { logits } = await transcriber.model({ input_features, decoder_input_ids: start });
  const vocabulary = logits.dims.at(-1);
  const scores = logits.data.subarray(logits.data.length - vocabulary);
  let best = null;
  for (const [token, id] of Object.entries(config.lang_to_id)) {
    if (best === null || scores[id] > scores[best.id]) best = { token, id };
  }
  // Tokens look like <|es|>.
  return best ? best.token.slice(2, -2) : null;
}

async function transcribe({ root, repo, pcmPath, language }) {
  const { env, pipeline, Tensor } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.useFSCache = false;
  env.localModelPath = root + path.sep;
  post({ type: 'stage', stage: 'loading' });
  const transcriber = await pipeline('automatic-speech-recognition', repo, {
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
    device: 'cpu',
  });

  const bytes = await readFile(pcmPath);
  const samples = new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
  const windowSize = WINDOW_SECONDS * SAMPLE_RATE;
  const segments = [];
  /** Detected on the first stretch with sound and kept: one sequence, one language. */
  let spoken = language;
  post({ type: 'stage', stage: 'listening' });
  for (let start = 0; start < samples.length;) {
    const hardEnd = Math.min(samples.length, start + windowSize);
    const end = hardEnd < samples.length ? quietCut(samples, start + windowSize / 2, hardEnd) : hardEnd;
    // A copy: the library may keep or pad what it is given.
    const window = samples.slice(start, end);
    if (peakOf(window) >= SILENCE_PEAK) {
      spoken ??= await detectLanguage(transcriber, Tensor, window);
      const result = await transcriber(window, { return_timestamps: true, task: 'transcribe', ...(spoken ? { language: spoken } : {}) });
      const offset = start / SAMPLE_RATE;
      const length = window.length / SAMPLE_RATE;
      for (const chunk of result.chunks ?? []) {
        const [from, to] = chunk.timestamp;
        segments.push({ start: offset + (from ?? 0), end: offset + Math.min(to ?? length, length), text: chunk.text });
      }
    }
    start = end;
    post({ type: 'progress', done: end, total: samples.length });
  }
  post({ type: 'done', segments, language: spoken ?? null });
}

process.parentPort.once('message', ({ data }) => {
  transcribe(data).catch((error) => post({ type: 'error', message: String(error?.message ?? error) }));
});
