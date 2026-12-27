// Writes electron/whisper/models.json: for each Whisper model the app offers, the exact
// revision it downloads and the size and fingerprint of every file, as published on the
// Hugging Face Hub. The app refuses any file that does not match this list, so run this
// only to move to a newer revision on purpose, and review the diff before committing it.
//
//   node scripts/whisper-manifest.mjs            keeps the pinned revisions, refreshes the rest
//   node scripts/whisper-manifest.mjs --latest   pins the newest revision of every model
import { readFileSync, writeFileSync } from 'node:fs';

const target = new URL('../electron/whisper/models.json', import.meta.url);
const HOST = 'https://huggingface.co';
/** The files a transcription needs: settings, the tokenizer, and the two halves of the network. */
const FILES = [
  'config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json',
  'onnx/encoder_model.onnx', 'onnx/decoder_model_merged_quantized.onnx',
];
const MODELS = [
  { id: 'tiny', repo: 'onnx-community/whisper-tiny', name: 'Rápido', note: 'Para pruebas y audio muy limpio. Se equivoca bastante.' },
  { id: 'base', repo: 'onnx-community/whisper-base', name: 'Equilibrado', note: 'Buen punto de partida: rápido y razonable con voz clara.' },
  { id: 'small', repo: 'onnx-community/whisper-small', name: 'Preciso', note: 'El que menos corrige después. Varias veces más lento.' },
];

const json = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} en ${url}`);
  return response.json();
};

let pinned = {};
try {
  pinned = Object.fromEntries(JSON.parse(readFileSync(target, 'utf8')).models.map((m) => [m.id, m.revision]));
} catch { /* first run */ }
const latest = process.argv.includes('--latest');

const models = [];
for (const model of MODELS) {
  const revision = (!latest && pinned[model.id]) || (await json(`${HOST}/api/models/${model.repo}`)).sha;
  const tree = [
    ...await json(`${HOST}/api/models/${model.repo}/tree/${revision}`),
    ...await json(`${HOST}/api/models/${model.repo}/tree/${revision}/onnx`),
  ];
  const files = FILES.map((path) => {
    const entry = tree.find((e) => e.path === path);
    if (!entry) throw new Error(`${model.repo}@${revision} no tiene ${path}`);
    // Big files are stored by their SHA-256; small ones only carry git's own fingerprint of the content.
    return entry.lfs ? { path, size: entry.lfs.size, sha256: entry.lfs.oid } : { path, size: entry.size, gitSha1: entry.oid };
  });
  models.push({ ...model, revision, bytes: files.reduce((sum, f) => sum + f.size, 0), files });
}
writeFileSync(target, `${JSON.stringify({ host: HOST, models }, null, 2)}\n`);
for (const m of models) console.log(`${m.id}: ${m.repo}@${m.revision.slice(0, 8)} · ${(m.bytes / 1e6).toFixed(0)} MB`);
