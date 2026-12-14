/**
 * Prova o caminho VAD -> whisper.cpp com um WAV real, sem microfone e sem rede.
 * Uso: node scripts/selftest-asr.js [caminho.wav]
 */
import { readFileSync } from 'node:fs';

import { WhisperClient } from '../src/asr.js';
import { SpeechChunker } from '../src/vad.js';
import { config } from '../src/config.js';

const file = process.argv[2] || '/opt/homebrew/share/whisper-cpp/jfk.wav';

/** Le WAV PCM 16-bit mono e devolve as amostras. */
function readWav(path) {
  const buffer = readFileSync(path);
  if (buffer.subarray(0, 4).toString('ascii') !== 'RIFF') throw new Error('nao e um WAV');

  let offset = 12;
  let sampleRate = 16_000;
  let channels = 1;
  let bits = 16;
  while (offset + 8 <= buffer.length) {
    const id = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      channels = buffer.readUInt16LE(offset + 10);
      sampleRate = buffer.readUInt32LE(offset + 12);
      bits = buffer.readUInt16LE(offset + 22);
    }
    if (id === 'data') {
      if (bits !== 16) throw new Error(`esperava 16 bits, veio ${bits}`);
      const total = Math.floor(size / 2);
      const interleaved = new Int16Array(total);
      for (let index = 0; index < total; index += 1) {
        interleaved[index] = buffer.readInt16LE(offset + 8 + index * 2);
      }
      if (channels === 1) return { samples: interleaved, sampleRate };
      const mono = new Int16Array(Math.floor(total / channels));
      for (let index = 0; index < mono.length; index += 1) {
        let sum = 0;
        for (let channel = 0; channel < channels; channel += 1) sum += interleaved[index * channels + channel];
        mono[index] = Math.round(sum / channels);
      }
      return { samples: mono, sampleRate };
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error('bloco data nao encontrado');
}

const { samples, sampleRate } = readWav(file);
if (sampleRate !== 16_000) {
  throw new Error(`este self-test espera 16 kHz; ${file} esta em ${sampleRate}`);
}
process.stdout.write(`arquivo: ${file}\namostras: ${samples.length} (${(samples.length / 16_000).toFixed(1)}s)\n\n`);

const whisper = new WhisperClient(config.asr);
const started = await whisper.ensureRunning();
process.stdout.write(`whisper-server: ${started.started ? 'iniciado agora' : 'ja estava rodando'} em ${config.asr.url}\n`);
process.stdout.write(`modelo: ${config.asr.model}\n\n`);

const segments = [];
const chunker = new SpeechChunker(config.vad, (segment) => segments.push(segment));
// Alimenta em blocos de 20 ms para reproduzir o fluxo em tempo real.
const step = 320;
for (let offset = 0; offset < samples.length; offset += step) {
  chunker.push(samples.subarray(offset, Math.min(offset + step, samples.length)));
}
chunker.flush();

process.stdout.write(`segmentos detectados pelo VAD: ${segments.length}\n`);
let index = 0;
for (const segment of segments) {
  index += 1;
  const clock = Date.now();
  const text = await whisper.transcribe(segment.samples);
  const elapsed = Date.now() - clock;
  process.stdout.write(
    `  [${index}] ${segment.durationMs}ms de audio -> ${elapsed}ms de ASR\n      "${text}"\n`,
  );
}

whisper.stop();
process.stdout.write('\nself-test concluido.\n');
