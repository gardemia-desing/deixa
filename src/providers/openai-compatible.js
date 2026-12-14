/**
 * Backend para qualquer endpoint que fale o protocolo chat/completions da
 * OpenAI: OpenAI, DeepSeek, z.ai e Ollama local nos destinos aprovados.
 *
 * Ollama importa aqui: numa reuniao confidencial nada precisa sair da maquina,
 * ja que a transcricao tambem e local.
 */
import { EgressPolicy, networkSignal, boundedResponse } from '../policy.js';

export class OpenAICompatibleProvider {
  constructor(config, { policy = new EgressPolicy(), fetchImpl = fetch } = {}) {
    this.config = config;
    this.policy = policy;
    this.fetchImpl = fetchImpl;
  }

  get label() {
    return `${this.config.provider}:${this.config.model}`;
  }

  /**
   * @param {{system: string, user: string}} prompt
   * @param {(delta: string) => void} onDelta
   * @param {AbortSignal} [signal]
   */
  async stream(prompt, onDelta, signal) {
    const response = await this.request({
      method: 'POST',
      headers: this.#headers(),
      body: JSON.stringify(this.#body(prompt)),
      signal,
    });

    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Provedor respondeu ${response.status}.`);
    }
    return consumeChatStream(response.body, onDelta);
  }

  /**
   * Chamada sem streaming, usada pelas analises estruturadas.
   * @param {{system: string, user: string}} prompt
   * @param {{json?: boolean, maxTokens?: number}} [options]
   */
  async complete(prompt, options = {}) {
    const body = this.#body(prompt);
    delete body.stream;
    delete body.stream_options;
    body[this.config.tokenParam] = this.#tokenBudget(options.maxTokens);
    if (options.json) body.response_format = { type: 'json_object' };

    const response = await this.request({
      method: 'POST',
      headers: this.#headers(),
      body: JSON.stringify(body),
      signal: options.signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Provedor respondeu ${response.status}.`);
    }
    const payload = await response.json();
    return {
      text: payload.choices?.[0]?.message?.content ?? '',
      usage: readUsage(payload.usage ?? {}),
    };
  }

  async request(options) {
    const url = this.policy.assert('llm', `${this.config.baseUrl.replace(/\/$/, '')}/chat/completions`);
    if (url.protocol === 'http:' && this.config.apiKeyEnv) throw new Error('Credenciais remotas não podem ir para serviço local.');
    return boundedResponse(await this.fetchImpl(url, { ...options, redirect: 'error', signal: networkSignal(options.signal) }));
  }

  #body(prompt) {
    const userContent = prompt.images?.length
      ? [
        { type: 'text', text: prompt.user },
        ...prompt.images.map(image => ({ type: 'image_url', image_url: { url: image.dataUrl } })),
      ]
      : prompt.user;
    const body = {
      model: this.config.model,
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: userContent },
      ],
    };
    body[this.config.tokenParam] = this.#tokenBudget();
    if (this.config.reasoningEffort) body.reasoning_effort = this.config.reasoningEffort;
    return body;
  }

  /** Modelos de raciocinio gastam parte do teto pensando; some a folga. */
  #tokenBudget(requested) {
    return (requested ?? this.config.maxTokens) + (this.config.reasoningHeadroom ?? 0);
  }

  #headers() {
    const headers = { 'content-type': 'application/json' };
    const key = this.config.apiKeyEnv ? process.env[this.config.apiKeyEnv] : null;
    if (key) headers.authorization = `Bearer ${key}`;
    return headers;
  }
}

/** Acumula os deltas de texto e o uso reportado no fim do stream. */
export async function consumeChatStream(body, onDelta) {
  let text = '';
  let usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  for await (const event of parseSSE(body)) {
    if (event === '[DONE]') break;
    const payload = safeParse(event);
    if (!payload) continue;

    const delta = payload.choices?.[0]?.delta?.content;
    if (delta) {
      text += delta;
      onDelta(delta);
    }
    if (payload.usage) usage = readUsage(payload.usage);
  }
  return { text, usage };
}

function readUsage(raw) {
  const cacheRead = raw.prompt_tokens_details?.cached_tokens ?? raw.prompt_cache_hit_tokens ?? 0;
  return {
    input: raw.prompt_tokens ?? 0,
    output: raw.completion_tokens ?? 0,
    cacheRead,
    cacheMiss: raw.prompt_cache_miss_tokens ?? Math.max(0, (raw.prompt_tokens ?? 0) - cacheRead),
    cacheWrite: 0,
  };
}

function safeParse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Decodifica um corpo SSE em eventos `data:`, remontando linhas partidas. */
export async function* parseSSE(stream) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    if (buffer.length > 65536) throw new Error('Evento do serviço excedeu o limite.');
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  const tail = buffer.trim();
  if (tail.startsWith('data:')) yield tail.slice(5).trim();
}

