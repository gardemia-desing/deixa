// Correcoes da revisao independente de release-notes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { looksLikeQuestion } from '../src/copilot.js';
import { cleanTranscript } from '../src/asr.js';
import { InsightEngine } from '../src/insights.js';
import { config } from '../src/config.js';
import { createRuntime } from '../src/runtime.js';

test('pronome interrogativo no fim de afirmacao relatada nao e pergunta', () => {
  for (const fala of ['ele disse que não sabe quando', 'eu sei quanto', 'vamos ver quando', 'isso depende de quanto']) {
    assert.equal(looksLikeQuestion(fala), false, fala);
  }
  for (const fala of ['o contrato vence quando', 'e o piloto custa quanto']) {
    assert.equal(looksLikeQuestion(fala), true, fala);
  }
});

test('duas copias seguidas sao fala real; tres ou mais sao loop do whisper', () => {
  assert.equal(cleanTranscript('10 por cento ao mês, 10 por cento ao mês'), '10 por cento ao mês, 10 por cento ao mês');
  assert.equal(cleanTranscript('vamos fechar hoje, vamos fechar hoje, vamos fechar hoje, ok'), 'vamos fechar hoje, ok');
});

function engine(complete) {
  const kb = { search: () => [] };
  const insights = new InsightEngine({ ...config.insights, windowSegments: 30, overlapSegments: 0, maxBriefingsPerCycle: 0 },
    { complete }, kb);
  insights.on('error', () => {});
  return insights;
}
const fala = (id, text) => ({ id, speaker: 'remote', text, at: 0, durationMs: 1000 });

test('radar: ciclo com falha nao perde as falas; o proximo reenvia', async () => {
  const windows = [];
  let fail = true;
  const insights = engine(async (prompt) => {
    windows.push(prompt.user);
    if (fail) throw new Error('timeout');
    return { text: '{}', usage: {} };
  });
  const transcript = [fala('a', 'primeira fala do cliente'), fala('b', 'segunda fala do cliente')];
  await insights.run(transcript);
  assert.equal(insights.consumedCount(transcript), 0, 'falha restaura o consumo');
  fail = false;
  await insights.run(transcript);
  assert.match(windows[1], /primeira fala/);
  assert.equal(insights.consumedCount(transcript), 2);
});

test('radar: consumo ancorado em id sobrevive a retract de linha anterior', async () => {
  const insights = engine(async () => ({ text: '{}', usage: {} }));
  const transcript = [fala('a', 'um'), fala('eco', 'dois'), fala('c', 'tres')];
  await insights.run(transcript);
  const depoisDoRetract = [transcript[0], transcript[2], fala('d', 'quatro')];
  assert.equal(insights.consumedCount(depoisDoRetract), 2, 'so "quatro" e nova');
});

const loud = ms => Int16Array.from({ length: (16_000 * ms) / 1000 }, (_, i) => (i % 2 ? 8000 : -8000));
const quiet = ms => new Int16Array((16_000 * ms) / 1000);

function partialRuntime(t, transcribe) {
  const dir = mkdtempSync(join(tmpdir(), 'deixa-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'facts.md'), '# Fixture\nTexto.');
  const capture = new EventEmitter();
  Object.assign(capture, { start() {}, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, transcribe, stop() {} };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [dir] },
    partials: { intervalMs: 0, minSpeechMs: 1000 }, vad: { ...config.vad, silenceMs: 300, softSegmentMs: 0 },
    echo: { ...config.echo, enabled: false },
    copilot: { ...config.copilot, provider: 'ollama', model: 'llama3.1:8b' } }, { capture, whisper });
  t.after(() => runtime.close());
  const events = [];
  runtime.on('event', (event, data) => events.push({ event, data }));
  return { runtime, capture, events };
}

test('trecho que fecha limpa o rascunho mesmo sem texto final', async (t) => {
  const f = partialRuntime(t, async () => '');
  await f.runtime.start();
  f.capture.emit('pcm', { source: 'remote', samples: loud(1200) });
  f.capture.emit('pcm', { source: 'remote', samples: quiet(400) });
  const clears = f.events.filter(x => x.event === 'partial' && x.data.speaker === 'remote' && x.data.text === '');
  assert.equal(clears.length, 1);
});

test('parcial em voo e abortado quando um trecho fecha e nao segura o final', async (t) => {
  let resolvePartial;
  const f = partialRuntime(t, (_samples, { signal } = {}) => new Promise((resolve, reject) => {
    resolvePartial = resolve;
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  await f.runtime.start();
  f.capture.emit('pcm', { source: 'remote', samples: loud(1200) });
  f.capture.emit('pcm', { source: 'me', samples: loud(1200) });
  const poll = f.runtime.pollPartials();
  await new Promise(resolve => setImmediate(resolve));
  f.capture.emit('pcm', { source: 'remote', samples: quiet(400) }); // fecha o trecho remoto
  await poll;
  assert.equal(f.runtime.partialBusy, false);
  assert.equal(f.events.filter(x => x.event === 'partial' && x.data.text).length, 0, 'nenhum parcial publicado');
  resolvePartial?.('tarde demais');
});
