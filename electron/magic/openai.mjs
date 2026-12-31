import { call, ProviderError } from './api.mjs';

const API = 'https://api.openai.com/v1';
const headers = (key) => ({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' });
const models = { fast: 'gpt-6-luna', best: 'gpt-6.2-sol' };

export async function checkKey(key) {
  const result = await call('OpenAI', `${API}/models`, headers(key));
  if (!Object.values(models).every((id) => result?.data?.some((model) => model.id === id))) {
    throw new ProviderError('La clave de OpenAI necesita acceso a los modelos de Magic Edit (GPT-6 Luna y GPT-6.2 Sol).');
  }
}

export function readAnswer(response) {
  if (response?.status !== 'completed' || !Array.isArray(response.output)) {
    throw new ProviderError('La respuesta de OpenAI ha llegado incompleta. Repite.');
  }
  const parts = response.output.filter((item) => item.type === 'message').flatMap((item) => item.content);
  if (parts.some((part) => part?.type === 'refusal')) throw new ProviderError('OpenAI ha preferido no responder a esto.');
  try {
    const answer = JSON.parse(parts.find((part) => part?.type === 'output_text')?.text);
    if (answer && typeof answer === 'object' && !Array.isArray(answer)) return answer;
  } catch { /* Invalid output is never part of the error message. */ }
  throw new ProviderError('No he entendido la respuesta de OpenAI. Repite.');
}

export async function askApi(key, { model, system, content, schema }, signal) {
  const parts = content.map((part) => part.type === 'image'
    ? { type: 'input_image', image_url: `data:image/jpeg;base64,${Buffer.from(part.jpeg).toString('base64')}`, detail: 'auto' }
    : { type: 'input_text', text: part.text });
  return readAnswer(await call('OpenAI', `${API}/responses`, headers(key), {
    model: models[model], store: false, instructions: system,
    reasoning: { effort: 'low' }, max_output_tokens: model === 'fast' ? 8000 : 24000,
    input: [{ role: 'user', content: parts }],
    text: { format: { type: 'json_schema', name: model === 'fast' ? 'brief' : 'plan', strict: true, schema } },
  }, signal));
}
