import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { EgressPolicy, networkSignal } from './policy.js';

/**
 * Pista dedicada do modelo local durante a reuniao (0.2.9).
 *
 * O Ollama compartilhado (11434) tambem atende as automacoes, com 1 modelo carregado e 1 pedido
 * por vez: qualquer automacao derrubava ou bloqueava o modelo da Deixa no meio da reuniao.
 * Com a captura ligada a Deixa sobe o proprio `ollama serve` em 11435, com contexto de 8k (os
 * prompts da Deixa ficam abaixo de ~4k tokens; o padrao do servidor era 32k, 9,2 GB em memoria)
 * e o modelo carregado ate o fim. Ao parar a captura o processo morre e a memoria volta.
 * Sem o binario, ou se a pista nao subir, tudo segue pelo Ollama compartilhado.
 */
export const LANE_PORT = 11435;
const HOST = `127.0.0.1:${LANE_PORT}`;
// So o necessario: o app carrega GGML_* apontando para as bibliotecas do whisper dele.
const PASS_ENV = ['HOME', 'PATH', 'TMPDIR', 'USER', 'LOGNAME', 'LANG', 'OLLAMA_MODELS'];

export function laneEnvironment(config, base = process.env) {
  const env = Object.fromEntries(PASS_ENV.filter(key => base[key]).map(key => [key, base[key]]));
  return {
    ...env,
    OLLAMA_HOST: HOST,
    OLLAMA_CONTEXT_LENGTH: String(config.contextLength ?? 8192),
    // Cada pedido (Radar a cada ~25 s com fala) renova; se o app morrer sem parar a pista,
    // o modelo sai da memoria sozinho em 30 min.
    OLLAMA_KEEP_ALIVE: '30m',
    OLLAMA_MAX_LOADED_MODELS: '1',
    OLLAMA_NUM_PARALLEL: String(config.parallel ?? 1),
    // 0.2.10: flash attention + cache KV em 8 bits. A/B intercalado com gemma4 12B:
    // resposta 3,3-3,6 s (era 4,3-5,3 s), p90 ~4,5 s (era ~10 s), KV 1.600 -> 816 MiB,
    // Radar 91% e 67/85 no gabarito (era 87% e 65/85). O KV quantizado exige flash attention.
    OLLAMA_FLASH_ATTENTION: '1',
    OLLAMA_KV_CACHE_TYPE: config.kvCacheType ?? 'q8_0',
    // Dois servidores no mesmo diretorio de modelos: este nunca apaga blob de download alheio.
    OLLAMA_NOPRUNE: '1',
  };
}

function portOpen(port = LANE_PORT, timeoutMs = 300) {
  return new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port });
    const done = (open) => { socket.destroy(); resolve(open); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

const NO_RECORD = { remember() {}, forget() {}, reclaim: () => false };

/**
 * Pid da pista gravado em arquivo. Se o app morrer sem parar a pista (kill -9, queda), a proxima
 * captura acha a porta ocupada: com o pid gravado e ainda um `ollama serve`, encerra e sobe outra
 * em vez de herdar um servidor que ninguem mais mata.
 */
export function pidRecord(pidFile) {
  if (!pidFile) return NO_RECORD;
  return {
    remember(pid) { try { if (pid) writeFileSync(pidFile, String(pid)); } catch { /* sem registro: so perde a limpeza */ } },
    forget() { rmSync(pidFile, { force: true }); },
    reclaim() {
      let pid = 0;
      try { pid = Number(readFileSync(pidFile, 'utf8')); } catch { return false; }
      rmSync(pidFile, { force: true });
      try {
        if (!pid || !/ollama\s+serve/.test(execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }))) return false;
        process.kill(pid, 'SIGTERM');
        return true;
      } catch { return false; }
    },
  };
}

export class LlmLane {
  constructor(config, { model, spawnImpl = spawn, probe = portOpen, exists = existsSync, fetchImpl = fetch, wait = delay,
    record = pidRecord(config.pidFile), watchMs = 10_000 } = {}) {
    this.config = config;
    this.model = model;
    this.spawnImpl = spawnImpl;
    this.probe = probe;
    this.exists = exists;
    this.fetchImpl = fetchImpl;
    this.wait = wait;
    this.policy = new EgressPolicy();
    this.child = null;
    this.ready = false;
    this.adopted = false;
    this.generation = 0;
    this.record = record;
    this.watchMs = watchMs;
    this.watch = null;
    this.exited = Promise.resolve();
  }

  /** Base OpenAI-compativel da pista quando ela esta no ar; null = usar o Ollama compartilhado. */
  get baseUrl() {
    return this.ready ? `http://${HOST}/v1` : null;
  }

  /** Sobe a pista e carrega o modelo. Nunca lanca: falha = fica no Ollama compartilhado. */
  async start() {
    if (this.ready || this.child) return this.ready;
    const generation = ++this.generation;
    try {
      // Captura parada e religada logo: o servidor anterior ainda solta a porta; nao herdar um processo morrendo.
      await Promise.race([this.exited, this.wait(5000)]);
      if (generation !== this.generation) return false;
      this.adopted = await this.#adoptOrReclaim();
      const adopted = this.adopted;
      if (!adopted && !(await this.#spawnOwned(generation))) return false;
      if (generation !== this.generation) return false;
      await this.warm();
      if (generation !== this.generation) {
        // Parada no meio da carga num servidor herdado: ninguem vai matar, entao descarrega.
        if (adopted) this.warm({ keep_alive: 0 }).catch(() => {});
        return false;
      }
      this.ready = true;
      this.#watchHealth();
      return true;
    } catch {
      if (generation === this.generation) this.stop();
      return false;
    }
  }

  /** Porta ocupada: reaproveita (sem matar o que nao e nosso), exceto a pista orfa que esta pista gravou. */
  async #adoptOrReclaim() {
    if (!(await this.probe())) return false;
    if (!this.record.reclaim()) return true;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await this.wait(250);
      if (!(await this.probe())) return false;
    }
    return true;
  }

  async #spawnOwned(generation) {
    if (!this.exists(this.config.binary)) return false;
    const child = this.spawnImpl(this.config.binary, ['serve'], { env: laneEnvironment(this.config), stdio: ['ignore', 'ignore', 'ignore'] });
    this.child = child;
    this.exited = new Promise(resolve => { child.once('exit', resolve); child.once('error', resolve); });
    const gone = () => { if (this.child === child) { this.child = null; this.ready = false; } };
    child.once('exit', gone);
    child.once('error', gone);
    this.record.remember(child.pid);
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await this.wait(250);
      if (generation !== this.generation || this.child !== child) return false;
      if (await this.probe()) return true;
    }
    this.stop();
    return false;
  }

  /** Servidor que caiu no meio da reuniao (herdado nao tem evento de saida): volta para o compartilhado. */
  #watchHealth() {
    clearInterval(this.watch);
    this.watch = setInterval(async () => {
      if (this.ready && !(await this.probe())) this.ready = false;
    }, this.watchMs);
    this.watch.unref?.();
  }

  /** Um pedido de 1 token carrega o modelo, para a primeira resposta da reuniao nao pagar a carga. */
  async warm(extra = {}) {
    const url = this.policy.assert('llm', `http://${HOST}/v1/chat/completions`);
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: this.model, messages: [{ role: 'user', content: 'ok' }], max_tokens: 1, ...extra }),
      redirect: 'error',
      signal: networkSignal(undefined, 60_000),
    });
    await response.body?.cancel?.();
    if (!response.ok) throw new Error(`pista local respondeu ${response.status}`);
  }

  /**
   * Encerra so o processo que esta pista subiu; a memoria do modelo volta junto. Pista herdada
   * (processo de outra sessao) nao e morta: so descarrega o modelo (keep_alive 0, aceito no /v1).
   */
  stop() {
    this.generation += 1;
    clearInterval(this.watch);
    this.watch = null;
    const unload = this.ready && this.adopted;
    this.ready = false;
    this.adopted = false;
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null) child.kill('SIGTERM');
    if (child) this.record.forget();
    if (unload) this.warm({ keep_alive: 0 }).catch(() => {});
  }
}
