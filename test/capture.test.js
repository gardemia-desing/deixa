import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';

import { AudioCapture, FrameDecoder, SOURCE_NAMES } from '../src/capture.js';
import { cleanTranscript } from '../src/asr.js';

test('fim atrasado da captura anterior não derruba a nova captura', () => {
  const children = [];
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    children.push(child);
    return child;
  };
  const capture = new AudioCapture({ binary: '/fake', system: true, mic: true },
    { spawnProcess: fakeSpawn, fileExists: () => true });
  let exits = 0;
  capture.on('exit', () => { exits += 1; });
  capture.start();
  capture.stop();
  capture.start();
  children[0].emit('exit', 0);
  assert.equal(capture.running, true);
  assert.equal(exits, 0);
  children[1].emit('exit', 0);
  assert.equal(capture.running, false);
  assert.equal(exits, 1);
});

function frame(source, samples) {
  const payload = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => payload.writeInt16LE(value, index * 2));
  const header = Buffer.alloc(9);
  header.write('MTLY', 0, 'ascii');
  header.writeUInt8(source, 4);
  header.writeUInt32LE(payload.length, 5);
  return Buffer.concat([header, payload]);
}

test('nomes de origem cobrem sistema e microfone', () => {
  assert.equal(SOURCE_NAMES[0], 'remote');
  assert.equal(SOURCE_NAMES[1], 'me');
});

test('decodifica um frame completo com a origem certa', () => {
  const frames = new FrameDecoder().push(frame(1, [1, -1, 32767, -32768]));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].source, 'me');
  assert.deepEqual(Array.from(frames[0].samples), [1, -1, 32767, -32768]);
});

test('remonta frame entregue em pedacos', () => {
  const decoder = new FrameDecoder();
  const buffer = frame(0, [10, 20, 30, 40, 50]);
  assert.deepEqual(decoder.push(buffer.subarray(0, 5)), []);
  assert.deepEqual(decoder.push(buffer.subarray(5, 11)), []);
  const frames = decoder.push(buffer.subarray(11));
  assert.equal(frames.length, 1);
  assert.deepEqual(Array.from(frames[0].samples), [10, 20, 30, 40, 50]);
});

test('decodifica varios frames concatenados', () => {
  const frames = new FrameDecoder().push(
    Buffer.concat([frame(0, [1, 2]), frame(1, [3, 4]), frame(0, [5, 6])]),
  );
  assert.deepEqual(
    frames.map((entry) => entry.source),
    ['remote', 'me', 'remote'],
  );
  assert.deepEqual(Array.from(frames[1].samples), [3, 4]);
});

test('ressincroniza depois de lixo no fluxo', () => {
  const frames = new FrameDecoder().push(
    Buffer.concat([Buffer.from('lixo-aleatorio'), frame(0, [7, 8])]),
  );
  assert.equal(frames.length, 1);
  assert.deepEqual(Array.from(frames[0].samples), [7, 8]);
});

test('magic partido entre chunks nao perde o frame seguinte', () => {
  const decoder = new FrameDecoder();
  const buffer = frame(1, [99, 98]);
  assert.deepEqual(decoder.push(Buffer.concat([Buffer.from('xx'), buffer.subarray(0, 2)])), []);
  const frames = decoder.push(buffer.subarray(2));
  assert.equal(frames.length, 1);
  assert.deepEqual(Array.from(frames[0].samples), [99, 98]);
});

test('payload vazio nao trava o decodificador', () => {
  const decoder = new FrameDecoder();
  const frames = decoder.push(Buffer.concat([frame(0, []), frame(1, [5])]));
  assert.equal(frames.length, 2);
  assert.equal(frames[0].samples.length, 0);
  assert.deepEqual(Array.from(frames[1].samples), [5]);
});

test('cabeçalho com tamanho impossível, origem desconhecida ou PCM ímpar não bloqueia o próximo frame', () => {
  const huge = frame(0, []);
  huge.writeUInt32LE(0xffffffff, 5);
  const odd = frame(0, [1]);
  odd.writeUInt32LE(1, 5);
  for (const invalid of [huge, odd, frame(2, [1])]) {
    const frames = new FrameDecoder().push(Buffer.concat([invalid, frame(1, [42])]));
    assert.equal(frames.length, 1);
    assert.equal(frames[0].source, 'me');
    assert.deepEqual([...frames[0].samples], [42]);
  }
});

test('cleanTranscript remove marcadores de ruido do whisper', () => {
  assert.equal(cleanTranscript(' [BLANK_AUDIO] '), '');
  assert.equal(cleanTranscript('bom dia [MUSIC] tudo bem?'), 'bom dia tudo bem?');
  assert.equal(cleanTranscript('  espacos    demais '), 'espacos demais');
});
