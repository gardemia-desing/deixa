import Anthropic from '@anthropic-ai/sdk';
import { EgressPolicy, networkSignal, boundedResponse } from '../policy.js';

/**
 * Backend Anthropic (Claude). Prefixo estavel cacheado + delta dinamico ao fim.
 */
export class AnthropicProvider {
  constructor(config, { policy = new EgressPolicy(), fetchImpl = fetch } = {}) {
    this.config = config;
    this.client = new Anthropic({ baseURL: config.baseUrl, maxRetries: 0, timeout: 30000,
      fetch: async (input, options = {}) => {
        const url = policy.assert('llm', input instanceof Request ? input.url : String(input));
        if (url.protocol !== 'https:') throw new Error('Credenciais remotas exigem HTTPS.');
        return boundedResponse(await fetchImpl(url, { ...options, redirect: 'error', signal: networkSignal(options.signal) }));
      },
    });
  }

  get label() {
    return `anthropic:${this.config.model}`;
  }

  /**
   * Chamada sem streaming, usada pelas analises estruturadas.
   * @param {{system: string, user: string}} prompt
   * @param {{json?: boolean, maxTokens?: number, signal?: AbortSignal}} [options]
   */
  async complete(prompt, options = {}) {
    const request = {
      model: this.config.model,
      max_tokens: options.maxTokens ?? this.config.maxTokens,
      output_config: { effort: this.config.effort },
      system: [{ type: 'text', text: prompt.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: prompt.user }],
    };
    if (this.config.thinking === 'off') request.thinking = { type: 'disabled' };

    const message = await this.client.messages.create(request, { signal: options.signal });
    if (message.stop_reason === 'refusal') {
      throw new Error(`analise recusada pelo classificador (${message.stop_details?.category ?? 'sem categoria'})`);
    }
    return {
      text: message.content.filter((block) => block.type === 'text').map((block) => block.text).join(''),
      usage: {
        input: message.usage.input_tokens,
        output: message.usage.output_tokens,
        cacheRead: message.usage.cache_read_input_tokens ?? 0,
        cacheWrite: message.usage.cache_creation_input_tokens ?? 0,
      },
    };
  }

  /**
   * @param {{system: string, user: string}} prompt
   * @param {(delta: string) => void} onDelta
   * @param {AbortSignal} [signal]
   */
  async stream(prompt, onDelta, signal) {
    const request = {
      model: this.config.model,
      max_tokens: this.config.maxTokens,
      output_config: { effort: this.config.effort },
      system: [{ type: 'text', text: prompt.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: prompt.user }],
    };
    if (this.config.thinking === 'off') {
      // Aceito no Opus 5 apenas com effort ate "high"; corta a latencia inicial.
      request.thinking = { type: 'disabled' };
    }

    const stream = this.config.fast
      ? this.client.beta.messages.stream({ ...request, speed: 'fast', betas: ['fast-mode-2026-02-01'] })
      : this.client.messages.stream(request);

    const abort = () => stream.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener('abort', abort, { once: true });
    stream.on('text', onDelta);

    let message;
    try { message = await stream.finalMessage(); }
    finally { signal?.removeEventListener('abort', abort); }
    if (message.stop_reason === 'refusal') {
      throw new Error(`resposta recusada pelo classificador (${message.stop_details?.category ?? 'sem categoria'})`);
    }
    return {
      text: message.content.filter((block) => block.type === 'text').map((block) => block.text).join(''),
      usage: {
        input: message.usage.input_tokens,
        output: message.usage.output_tokens,
        cacheRead: message.usage.cache_read_input_tokens ?? 0,
        cacheWrite: message.usage.cache_creation_input_tokens ?? 0,
      },
    };
  }
}
