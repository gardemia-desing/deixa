import { AnthropicProvider } from './anthropic.js';
import { OpenAICompatibleProvider } from './openai-compatible.js';
import { EgressPolicy, endpoint, isTrustedLocal } from '../policy.js';

// Remote model IDs are explicit configuration, never stale shipped defaults.
export const PRESETS = {
  anthropic: { kind: 'anthropic', baseUrl: 'https://api.anthropic.com', model: '', apiKeyEnv: 'ANTHROPIC_API_KEY' },
  openai: { kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', apiKeyEnv: 'OPENAI_API_KEY', tokenParam: 'max_completion_tokens' },
  deepseek: { kind: 'openai', baseUrl: 'https://api.deepseek.com', model: '', apiKeyEnv: 'DEEPSEEK_API_KEY', tokenParam: 'max_tokens', reasoningHeadroom: 1200 },
  'deepseek-flash': { kind: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKeyEnv: 'DEEPSEEK_API_KEY', tokenParam: 'max_tokens', reasoningHeadroom: 0, reasoningEffort: 'none' },
  zai: { kind: 'openai', baseUrl: 'https://api.z.ai/api/paas/v4', model: '', apiKeyEnv: 'ZAI_API_KEY', tokenParam: 'max_tokens' },
  // reasoning_effort none: o gemma4 pensa antes de responder e nada chegava em 30 s (0.2.4);
  // o llama aceita o campo e ignora.
  ollama: { kind: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.1:8b', apiKeyEnv: null, tokenParam: 'max_tokens', reasoningEffort: 'none' },
};

export function createProvider(config, { policy = new EgressPolicy(), fetchImpl = fetch, lane = null } = {}) {
  const preset = PRESETS[config.provider];
  if (!preset) throw new Error('Provedor não permitido.');
  const resolved = { ...preset, ...config, baseUrl: config.baseUrl || preset.baseUrl, model: config.model || preset.model,
    reasoningHeadroom: preset.reasoningHeadroom ?? 0 };
  if (/qwen|kimi|moonshot/i.test(resolved.model) || /deepseek.*pro/i.test(resolved.model)) throw new Error('Modelo aposentado ou fora do catálogo aprovado.');
  const destination = endpoint(resolved.baseUrl);
  const canonical = endpoint(preset.baseUrl);
  if (config.provider === 'ollama' ? !isTrustedLocal('llm', resolved.baseUrl)
    : destination.url.href !== canonical.url.href) throw new Error('Proxy ou destino customizado não permitido.');
  let client;
  const laneClients = new Map();
  function getClient() {
    // Pista dedicada (so Ollama): enquanto ela esta no ar, o pedido nao disputa com as automacoes.
    const laneBase = config.provider === 'ollama' ? lane?.baseUrl : null;
    if (laneBase) {
      policy.assert('llm', laneBase);
      if (!laneClients.has(laneBase)) laneClients.set(laneBase, new OpenAICompatibleProvider({ ...resolved, baseUrl: laneBase }, { policy, fetchImpl }));
      return laneClients.get(laneBase);
    }
    if (!resolved.model) throw new Error('Configure um modelo explícito validado para o provedor remoto.');
    policy.assert('llm', resolved.baseUrl);
    if (resolved.apiKeyEnv && !process.env[resolved.apiKeyEnv]) throw new Error('Credencial do provedor indisponível.');
    client ??= preset.kind === 'anthropic'
      ? new AnthropicProvider(resolved, { policy, fetchImpl })
      : new OpenAICompatibleProvider(resolved, { policy, fetchImpl });
    return client;
  }
  // No key/model/network is required to boot the transcript-only application.
  return {
    label: `${config.provider}:${resolved.model || 'modelo não definido'}`,
    apiKeyEnv: resolved.apiKeyEnv ?? null,
    async stream(prompt, delta, signal) { return getClient().stream(prompt, delta, signal); },
    async complete(prompt, options) { return getClient().complete(prompt, options); },
  };
}
