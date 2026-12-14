import assert from 'node:assert/strict';
import test from 'node:test';

import { encodeWav } from '../src/wav.js';

test('cabecalho WAV descreve PCM 16 bits mono', () => {
  const samples = Int16Array.from([0, 1000, -1000, 32767, -32768]);
  const wav = encodeWav(samples, 16_000);

  assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wav.subarray(12, 16).toString('ascii'), 'fmt ');
  assert.equal(wav.readUInt16LE(20), 1, 'formato PCM');
  assert.equal(wav.readUInt16LE(22), 1, 'mono');
  assert.equal(wav.readUInt32LE(24), 16_000, 'sample rate');
  assert.equal(wav.readUInt32LE(28), 32_000, 'byte rate');
  assert.equal(wav.readUInt16LE(32), 2, 'block align');
  assert.equal(wav.readUInt16LE(34), 16, 'bits por amostra');
  assert.equal(wav.subarray(36, 40).toString('ascii'), 'data');
  assert.equal(wav.readUInt32LE(40), samples.length * 2);
  assert.equal(wav.length, 44 + samples.length * 2);
});

test('amostras sobrevivem ao round-trip', () => {
  const samples = Int16Array.from([0, 1234, -4321, 32767, -32768]);
  const wav = encodeWav(samples, 16_000);
  for (let index = 0; index < samples.length; index += 1) {
    assert.equal(wav.readInt16LE(44 + index * 2), samples[index]);
  }
});

test('tamanho RIFF acompanha o payload', () => {
  const wav = encodeWav(new Int16Array(100), 16_000);
  assert.equal(wav.readUInt32LE(4), 36 + 200);
});
