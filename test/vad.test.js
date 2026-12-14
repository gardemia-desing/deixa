import assert from 'node:assert/strict';
import test from 'node:test';

import { SpeechChunker, rms } from '../src/vad.js';

const options = {
  sampleRate: 16_000,
  frameMs: 20,
  silenceMs: 200,
  minSpeechMs: 100,
  maxSegmentMs: 1000,
  preRollMs: 40,
  noiseFloorMultiplier: 3,
  absoluteFloor: 0.006,
};

function tone(durationMs, amplitude = 8000, sampleRate = 16_000) {
  const count = Math.round((durationMs / 1000) * sampleRate);
  const samples = new Int16Array(count);
  for (let index = 0; index < count; index += 1) {
    samples[index] = Math.round(amplitude * Math.sin((2 * Math.PI * 220 * index) / sampleRate));
  }
  return samples;
}

function silence(durationMs, sampleRate = 16_000) {
  return new Int16Array(Math.round((durationMs / 1000) * sampleRate));
}

test('rms distingue silencio de fala', () => {
  assert.ok(rms(silence(20)) < 0.001);
  assert.ok(rms(tone(20)) > 0.1);
});

test('silencio puro nao gera segmento', () => {
  const segments = [];
  const chunker = new SpeechChunker(options, (segment) => segments.push(segment));
  for (let index = 0; index < 50; index += 1) chunker.push(silence(20));
  chunker.flush();
  assert.equal(segments.length, 0);
});

test('uma rajada de fala vira um segmento com a duracao aproximada', () => {
  const segments = [];
  const chunker = new SpeechChunker(options, (segment) => segments.push(segment));
  chunker.push(silence(200));
  chunker.push(tone(400));
  chunker.push(silence(400));
  chunker.flush();

  assert.equal(segments.length, 1);
  // Inclui pre-roll e a cauda de silencio ate o corte.
  assert.ok(segments[0].durationMs >= 400, `duracao ${segments[0].durationMs}`);
  assert.ok(segments[0].durationMs <= 700, `duracao ${segments[0].durationMs}`);
});

test('duas rajadas separadas por silencio viram dois segmentos', () => {
  const segments = [];
  const chunker = new SpeechChunker(options, (segment) => segments.push(segment));
  chunker.push(tone(300));
  chunker.push(silence(400));
  chunker.push(tone(300));
  chunker.push(silence(400));
  chunker.flush();
  assert.equal(segments.length, 2);
});

test('fala continua e cortada no teto de duracao', () => {
  const segments = [];
  const chunker = new SpeechChunker(options, (segment) => segments.push(segment));
  chunker.push(tone(3000));
  chunker.flush();
  assert.ok(segments.length >= 2, `esperava multiplos cortes, veio ${segments.length}`);
  for (const segment of segments) {
    assert.ok(segment.durationMs <= options.maxSegmentMs + 60, `segmento longo demais: ${segment.durationMs}`);
  }
});

test('rajada curta demais e descartada', () => {
  const segments = [];
  const chunker = new SpeechChunker(options, (segment) => segments.push(segment));
  chunker.push(silence(100));
  chunker.push(tone(40));
  chunker.push(silence(400));
  chunker.flush();
  assert.equal(segments.length, 0);
});

test('corte suave: depois do limite suave uma pausa curta fecha o trecho', () => {
  const opts = { sampleRate: 16_000, frameMs: 20, silenceMs: 700, minSpeechMs: 100, maxSegmentMs: 15_000,
    softSegmentMs: 4000, softSilenceMs: 200, preRollMs: 0, noiseFloorMultiplier: 3, absoluteFloor: 0.006 };
  const tone = ms => Int16Array.from({ length: (16_000 * ms) / 1000 }, (_, i) => (i % 2 ? 8000 : -8000));
  const quiet = ms => new Int16Array((16_000 * ms) / 1000);
  const segments = [];
  const chunker = new SpeechChunker(opts, segment => segments.push(segment));
  chunker.push(tone(2000)); chunker.push(quiet(300)); // pausa curta antes do limite: continua
  assert.equal(segments.length, 0);
  chunker.push(tone(2500)); chunker.push(quiet(300)); // pausa curta depois do limite: corta
  assert.equal(segments.length, 1);
  assert.ok(segments[0].durationMs >= 4800 && segments[0].durationMs <= 5200);
});
