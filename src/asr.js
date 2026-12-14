import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

import { encodeWav } from './wav.js';
import { EgressPolicy, networkSignal, boundedResponse } from './policy.js';

/**
 * Cliente do whisper.cpp (`whisper-server`) rodando em loopback com Metal.
 * A transcricao fica local: audio de reuniao nao sai da maquina.
 */
const coded = (code, message) => Object.assign(new Error(message), { code });

export class WhisperClient {
  constructor(config, { fetchImpl = fetch, promptProvider = null } = {}) {
    this.config = config;
    this.promptProvider = promptProvider;
    this.fetchImpl = fetchImpl;
    this.policy = new EgressPolicy();
    this.child = null;
    this.generation = 0;
  }

  async ensureRunning({ signal } = {}) {
    const generation = this.generation;
    this.policy.assert('asr', this.config.url);
    signal?.throwIfAborted();
    const alive = await this.#alive();
    signal?.throwIfAborted();
    if (generation !== this.generation) throw coded('cancelled', 'Preparação cancelada.');
    if (alive) return { started: false };
    if (!this.config.autostart) {
      throw coded('autostart_off', `whisper-server nao esta em ${this.config.url} e MEETLY_WHISPER_AUTOSTART=0`);
    }
    if (!existsSync(this.config.binary)) {
      throw coded('binary_missing', `whisper-server ausente em ${this.config.binary} (brew install whisper-cpp)`);
    }
    if (!existsSync(this.config.model)) {
      throw coded('model_missing', `modelo whisper ausente em ${this.config.model} (rode "make model")`);
    }

    const url = this.policy.assert('asr', this.config.url);
    const child = spawn(
      this.config.binary,
      whisperServerArgs({ ...this.config, prompt: this.#prompt() }, url),
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    this.child = child;
    child.stderr?.resume();
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', () => {
        if (this.child === child) this.child = null;
        reject(coded('spawn_failed', 'Não foi possível iniciar o serviço ASR local.'));
      });
    });

    for (let attempt = 0; attempt < 60; attempt += 1) {
      await delay(500, undefined, { signal });
      signal?.throwIfAborted();
      if (generation !== this.generation) throw coded('cancelled', 'Preparação cancelada.');
      if (await this.#alive()) return { started: true };
      if (child.exitCode !== null) {
        throw coded('asr_exited', 'O serviço ASR encerrou durante a preparação.');
      }
    }
    throw coded('timeout', 'whisper-server nao respondeu em 30s');
  }

  /** Mata o servidor próprio (se houver), espera ele soltar a porta e sobe de novo. */
  async restart({ signal } = {}) {
    const child = this.child;
    this.stop();
    if (child && child.exitCode === null) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 3000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    return this.ensureRunning({ signal });
  }

  stop() {
    this.generation += 1;
    if (!this.child) return;
    this.child.kill('SIGTERM');
    this.child = null;
  }

  /**
   * @param {Int16Array} samples PCM 16 kHz mono
   * @returns {Promise<string>} texto transcrito (vazio quando so ha ruido)
   */
  async transcribe(samples, { signal } = {}) {
    const url = this.policy.assert('asr', this.config.url);
    signal?.throwIfAborted();
    const wav = encodeWav(samples, 16_000);
    const boundary = `----meetly${Date.now().toString(16)}`;
    const body = multipart(boundary, wav, {
      temperature: '0',
      response_format: 'json',
      language: this.config.language,
    });

    const response = boundedResponse(await this.fetchImpl(this.policy.assert('asr', new URL('/inference', url).href), {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body,
      signal: networkSignal(signal, 60_000),
      redirect: 'error',
    }));
    if (!response.ok) {
      throw new Error(`whisper-server respondeu ${response.status}`);
    }
    const payload = await response.json();
    return cleanTranscript(payload.text ?? '');
  }

  // Calculado so quando o servidor vai subir; falha do provedor cai no prompt estatico.
  #prompt() {
    if (!this.promptProvider) return this.config.prompt;
    try { return this.promptProvider() ?? this.config.prompt; } catch { return this.config.prompt; }
  }

  async #alive() {
    try {
      const url = this.policy.assert('asr', this.config.url);
      const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(1500), redirect: 'error' });
      const ok = response.status >= 200 && response.status < 300;
      await response.body?.cancel();
      return ok;
    } catch {
      return false;
    }
  }
}

/**
 * Argumentos do whisper-server. O vocabulario entra como prompt inicial
 * carregado em todo segmento: o whisper-server desta versao ignora `prompt`
 * por requisicao, so respeita a flag de inicializacao. Medido:
 * nome de produto em ingles deixou de virar palavra portuguesa, sem regressao
 * de WER no clipe PT de controle.
 */
export function whisperServerArgs(config, url) {
  const args = [
    '-m', config.model,
    '--host', url.hostname,
    '--port', url.port || '8178',
    '-t', String(config.threads),
  ];
  const prompt = (config.prompt ?? '').trim();
  if (prompt) args.push('--prompt', prompt, '--carry-initial-prompt');
  return args;
}

function multipart(boundary, wav, fields) {
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="segment.wav"\r\n` +
        'Content-Type: audio/wav\r\n\r\n',
    ),
  );
  parts.push(wav);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return Buffer.concat(parts);
}

// whisper.cpp marca silencio/ruido com tokens entre colchetes; sem isso a
// transcricao enche de "[BLANK_AUDIO]" e o copiloto responde ao nada.
const NOISE_TOKENS = /\[(BLANK_AUDIO|INAUDIBLE|MUSIC|SOUND|NOISE|APPLAUSE|_[A-Z]+_)\]/gi;

// Alucinacao classica do whisper: o mesmo trecho repetido em sequencia.
// O eco contamina BM25, radar e modelo; fica uma copia so.
// Tres ou mais copias: duas podem ser fala real ("10% ao mes, 10% ao mes").
const REPEATED_PHRASE = /(\S[\s\S]{11,}?)(?:[\s,.;]+\1){2,}/g;

export function cleanTranscript(text) {
  return text.replace(NOISE_TOKENS, ' ').replace(/\s+/g, ' ').trim().replace(REPEATED_PHRASE, '$1');
}
