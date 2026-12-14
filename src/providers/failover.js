import { EgressGuard } from '../egress-guard.js';

const SHORT_COOLDOWN_MS = 45_000;
const ACCOUNT_COOLDOWN_MS = 10 * 60_000;
const ACCOUNT_ERROR = /\b(401|402|403)\b|invalid.*key|authentication|insufficient[_ ]balance|credit/i;

/** Classifica o tempo de pausa de um provedor remoto que falhou. */
export function cooldownForError(error) {
  const message = String(error?.message ?? '');
  return ACCOUNT_ERROR.test(message) ? ACCOUNT_COOLDOWN_MS : SHORT_COOLDOWN_MS;
}

/** Aborto iniciado pelo chamador nunca vira failover nem gera cooldown. */
export function isCallerAbort(error, signal) {
  return Boolean(signal?.aborted) && error?.name !== 'TimeoutError';
}

/**
 * Motor dual deterministico:
 * - Modo `local` (padrao): usa exclusivamente `local`; nunca encosta no remoto.
 * - Modo `deepseek` (opt-in de sessao publica): valida EgressPolicy + EgressGuard,
 *   envia para `remote` (sem imagens se `remoteVision` for false) e cai de volta
 *   para `local` com selo honesto em qualquer bloqueio de seguranca ou falha de API.
 */
export class DualEngineProvider {
  constructor({ local, remote = null, policy, guard = new EgressGuard(), remoteVision = false, now = Date.now, onEvent = () => {} }) {
    this.local = local;
    this.remote = remote;
    this.policy = policy;
    this.guard = guard;
    this.remoteVision = remoteVision;
    this.now = now;
    this.onEvent = onEvent;
    this.active = 'local';
    this.remoteDownUntil = 0;
    this.lastRemoteError = null;
    this.stats = emptyCacheStats();
  }

  get label() {
    return this.isRemoteActive() ? this.remote.label : this.local.label;
  }

  isRemoteActive() {
    return this.active === 'deepseek' && Boolean(this.remote) && Boolean(this.policy?.remotePublic);
  }

  setMode(mode) {
    if (mode === 'deepseek') {
      if (!this.remote) throw new Error('Provedor DeepSeek indisponível.');
      if (!this.policy?.remotePublic) throw new Error('Confirme uma sessão pública antes de ativar o DeepSeek.');
      this.active = 'deepseek';
      return;
    }
    this.active = 'local';
  }

  resetSession() {
    this.active = 'local';
    this.stats = emptyCacheStats();
  }

  status() {
    const downMs = Math.max(0, this.remoteDownUntil - this.now());
    return {
      active: this.isRemoteActive() ? 'deepseek' : 'local',
      localLabel: this.local.label,
      remoteLabel: this.remote?.label ?? null,
      remoteConfigured: Boolean(this.remote && this.remoteHasKey()),
      remoteCooldownSec: Math.ceil(downMs / 1000),
      lastRemoteError: this.lastRemoteError,
      cache: { ...this.stats },
    };
  }

  remoteHasKey() {
    return Boolean(this.remote && (!this.remote.apiKeyEnv || process.env[this.remote.apiKeyEnv]));
  }

  async stream(prompt, onDelta, signal, meta = {}) {
    const plan = this.#route(prompt, meta);
    if (plan.target === 'local') return this.#runLocalStream(plan, onDelta, signal);
    let emitted = false;
    try {
      const result = await this.remote.stream(plan.prompt, delta => { emitted = true; onDelta(delta); }, signal);
      this.#recordUsage('deepseek', result.usage);
      return { ...result, engine: 'deepseek', redacted: plan.redacted };
    } catch (error) {
      if (isCallerAbort(error, signal) || emitted) throw error;
      this.#markRemoteDown(error);
      return this.#runLocalStream({ prompt, fallbackReason: 'remote_error' }, onDelta, signal);
    }
  }

  async complete(prompt, options = {}, meta = {}) {
    const plan = this.#route(prompt, meta);
    if (plan.target === 'local') return this.#runLocalComplete(plan, options);
    try {
      const result = await this.remote.complete(plan.prompt, options);
      this.#recordUsage('deepseek', result.usage);
      return { ...result, engine: 'deepseek', redacted: plan.redacted };
    } catch (error) {
      if (isCallerAbort(error, options.signal)) throw error;
      this.#markRemoteDown(error);
      return this.#runLocalComplete({ prompt, fallbackReason: 'remote_error' }, options);
    }
  }

  #route(prompt, meta) {
    const forced = meta.engine;
    if (forced === 'local' || !this.isRemoteActive()) return { target: 'local', prompt, fallbackReason: null, redacted: 0 };
    if (!this.remoteHasKey()) return { target: 'local', prompt, fallbackReason: 'missing_key', redacted: 0 };
    if (this.now() < this.remoteDownUntil) return { target: 'local', prompt, fallbackReason: 'cooldown', redacted: 0 };
    if (prompt.images?.length && !this.remoteVision) {
      this.onEvent('fallback', { reason: 'vision_local' });
      return { target: 'local', prompt, fallbackReason: 'vision_local', redacted: 0 };
    }
    const checked = this.guard.prepare(prompt, { snippets: meta.snippets ?? [] });
    if (!checked.allowed) {
      this.onEvent('fallback', { reason: checked.reason });
      return { target: 'local', prompt, fallbackReason: checked.reason, redacted: 0 };
    }
    return { target: 'deepseek', prompt: checked.prompt, fallbackReason: null, redacted: checked.redacted };
  }

  async #runLocalStream(plan, onDelta, signal) {
    const result = await this.local.stream(plan.prompt, onDelta, signal);
    this.#recordUsage('local', result.usage);
    return { ...result, engine: 'local', ...(plan.fallbackReason ? { fallbackReason: plan.fallbackReason } : {}) };
  }

  async #runLocalComplete(plan, options) {
    const result = await this.local.complete(plan.prompt, options);
    this.#recordUsage('local', result.usage);
    return { ...result, engine: 'local', ...(plan.fallbackReason ? { fallbackReason: plan.fallbackReason } : {}) };
  }

  #markRemoteDown(error) {
    const ms = cooldownForError(error);
    this.remoteDownUntil = this.now() + ms;
    this.lastRemoteError = error?.message || 'Provedor remoto indisponível.';
    this.onEvent('fallback', { reason: 'remote_error', cooldownSec: Math.round(ms / 1000) });
  }

  #recordUsage(engine, usage = {}) {
    this.stats.requests += 1;
    this.stats.lastEngine = engine;
    this.stats.inputTokens += usage.input ?? 0;
    this.stats.outputTokens += usage.output ?? 0;
    const read = usage.cacheRead ?? 0;
    if (read > 0) {
      this.stats.cacheHits += 1;
      this.stats.cacheReadTokens += read;
    }
  }
}

function emptyCacheStats() {
  return { requests: 0, cacheHits: 0, cacheReadTokens: 0, inputTokens: 0, outputTokens: 0, lastEngine: 'local' };
}
