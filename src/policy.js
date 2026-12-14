// Destination checks are deterministic. Model output cannot change this policy.
export function endpoint(input, { localOnly = false } = {}) {
  let url;
  try { url = new URL(input); } catch { throw new Error('Destino de rede inválido.'); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      (!local && (localOnly || url.protocol !== 'https:'))) {
    throw new Error('Destino de rede não permitido.');
  }
  // Avoid DNS resolution of localhost; the local lane always addresses loopback.
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return { url, local };
}

export function isLocalEndpoint(input) {
  try { return endpoint(input).local; } catch { return false; }
}

export function isTrustedLocal(operation, input) {
  try {
    const { url, local } = endpoint(input, { localOnly: true });
    if (!local || url.protocol !== 'http:') return false;
    if (operation === 'asr') return url.port === '8178' && ['/', '/inference'].includes(url.pathname);
    // 11434: Ollama compartilhado; 11435: pista dedicada da Deixa durante a reuniao (llm-lane.js).
    if (operation === 'llm') return ['11434', '11435'].includes(url.port) && /^\/v1(?:\/chat\/completions)?\/?$/.test(url.pathname);
    return false;
  } catch { return false; }
}

export class EgressPolicy {
  constructor() { this.reset(); }

  reset() { this.remotePublic = false; }

  consent({ confirmed, dataClass } = {}) {
    if (confirmed !== true || dataClass !== 'public') throw new Error('Somente sessão pública pode autorizar IA remota.');
    this.remotePublic = true;
  }

  assert(operation, input) {
    if (!['asr', 'llm'].includes(operation)) throw new Error('Operação não permitida.');
    const checked = endpoint(input, { localOnly: operation === 'asr' });
    if (checked.local && !isTrustedLocal(operation, input)) throw new Error('Serviço local não permitido.');
    if (!checked.local && !this.remotePublic) throw new Error('IA remota não autorizada nesta sessão pública.');
    return checked.url;
  }
}

export function networkSignal(signal, timeoutMs = 30000) {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
}

export function boundedResponse(response, maxBytes = 262144) {
  if (!response.body) return response;
  let bytes = 0;
  const stream = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new Error('Resposta do serviço excedeu o limite.');
      controller.enqueue(chunk);
    },
  }));
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}
