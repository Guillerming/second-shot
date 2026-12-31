/** Only messages from this class may cross IPC. Never relay response bodies or headers. */
export class ProviderError extends Error {}

export function apiProblem(status, provider = 'Anthropic') {
  if (status === 401) return `${provider} no reconoce esa clave de API.`;
  if (status === 403) return `La clave no tiene permiso para esta operación en ${provider}.`;
  if (status === 429) return `Has alcanzado el límite de uso de ${provider}. Comprueba tu saldo o espera un poco.`;
  if (status >= 500) return `${provider} no está disponible. Repite en un momento.`;
  return `${provider} ha rechazado la petición (código ${status}).`;
}

export async function call(provider, url, headers, body, signal) {
  const timeout = AbortSignal.timeout(body ? 270_000 : 20_000);
  const limit = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET', headers, redirect: 'error', signal: limit,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new ProviderError(apiProblem(response.status, provider));
    return await response.json();
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ProviderError) throw error;
    if (timeout.aborted) throw new ProviderError(`${provider} tarda demasiado en responder. Prueba con menos archivos.`);
    throw new ProviderError(`No he recibido una respuesta válida de ${provider}. Comprueba la conexión a internet.`);
  }
}
