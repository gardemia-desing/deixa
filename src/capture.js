import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';

const MAGIC = Buffer.from([0x4d, 0x54, 0x4c, 0x59]); // "MTLY"
const HEADER_BYTES = 9; // magic(4) + source(1) + length(4)
const MAX_FRAME_BYTES = 1048576;
export const SOURCE_NAMES = { 0: 'remote', 1: 'me' };

/**
 * Decodifica o framing binario do helper Swift.
 *
 * Separado do processo porque o stdout chega picotado em fronteiras
 * arbitrarias: o decodificador precisa remontar frames entre chunks e
 * ressincronizar se algo corromper o fluxo.
 */
export class FrameDecoder {
  constructor() {
    this.buffer = Buffer.alloc(0);
  }

  /**
   * @param {Buffer} chunk
   * @returns {Array<{source: string, samples: Int16Array}>}
   */
  push(chunk) {
    if (this.buffer.length + chunk.length > MAX_FRAME_BYTES * 2) {
      this.buffer = Buffer.alloc(0);
      return [];
    }
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const frames = [];

    while (this.buffer.length >= HEADER_BYTES) {
      if (!this.buffer.subarray(0, 4).equals(MAGIC)) {
        const next = this.buffer.indexOf(MAGIC, 1);
        if (next === -1) {
          // Guarda os ultimos 3 bytes: o magic pode estar partido no chunk.
          this.buffer = this.buffer.subarray(Math.max(0, this.buffer.length - 3));
          return frames;
        }
        this.buffer = this.buffer.subarray(next);
        continue;
      }

      const source = this.buffer.readUInt8(4);
      const byteLength = this.buffer.readUInt32LE(5);
      if (byteLength > MAX_FRAME_BYTES || byteLength % 2 !== 0 || !Object.hasOwn(SOURCE_NAMES, source)) {
        this.buffer = this.buffer.subarray(1);
        continue;
      }
      if (this.buffer.length < HEADER_BYTES + byteLength) return frames;

      const payload = this.buffer.subarray(HEADER_BYTES, HEADER_BYTES + byteLength);
      this.buffer = this.buffer.subarray(HEADER_BYTES + byteLength);

      // Copia amostra a amostra: subarray de Buffer nao garante offset par,
      // entao um new Int16Array sobre o mesmo ArrayBuffer pode desalinhar.
      const samples = new Int16Array(byteLength / 2);
      for (let index = 0; index < samples.length; index += 1) {
        samples[index] = payload.readInt16LE(index * 2);
      }
      frames.push({ source: SOURCE_NAMES[source] ?? 'remote', samples });
    }
    return frames;
  }
}

/**
 * Executa o helper Swift e emite blocos de PCM rotulados por origem.
 * Eventos: 'pcm' ({ source, samples }), 'log' (string), 'exit' (code, ultima linha do stderr), 'error'.
 */
export class AudioCapture extends EventEmitter {
  constructor(config, { spawnProcess = spawn, fileExists = existsSync } = {}) {
    super();
    this.config = config;
    this.child = null;
    this.lastLog = '';
    this.decoder = new FrameDecoder();
    this.spawnProcess = spawnProcess;
    this.fileExists = fileExists;
  }

  start() {
    if (this.child) return;
    if (!this.fileExists(this.config.binary)) {
      throw Object.assign(new Error(`helper de captura ausente: ${this.config.binary} (rode "make build")`), { code: 'capture_missing' });
    }
    const args = [];
    if (!this.config.system) args.push('--no-system');
    if (!this.config.mic) args.push('--no-mic');

    this.decoder = new FrameDecoder();
    this.lastLog = '';
    const child = this.spawnProcess(this.config.binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    child.stdout.on('data', (chunk) => {
      if (this.child !== child) return;
      for (const frame of this.decoder.push(chunk)) this.emit('pcm', frame);
    });
    child.stderr.on('data', (chunk) => {
      if (this.child !== child) return;
      const text = chunk.toString().trim();
      this.lastLog = text.split('\n').filter(Boolean).at(-1) ?? this.lastLog;
      this.emit('log', text);
    });
    child.on('error', (error) => { if (this.child === child) this.emit('error', error); });
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.emit('exit', code, this.lastLog);
    });
  }

  stop() {
    if (!this.child) return;
    this.child.kill('SIGTERM');
    this.child = null;
  }

  get running() {
    return this.child !== null;
  }
}
