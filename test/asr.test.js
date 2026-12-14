import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { whisperServerArgs } from '../src/asr.js';
import { loadAsrVocabulary } from '../src/config.js';

const base = { model: '/m.bin', threads: 6 };
const url = new URL('http://127.0.0.1:8178');

test('whisper-server recebe o vocabulario como prompt inicial carregado', () => {
  const args = whisperServerArgs({ ...base, prompt: 'Acme Cloud, CMDB' }, url);
  const i = args.indexOf('--prompt');
  assert.ok(i > 0);
  assert.equal(args[i + 1], 'Acme Cloud, CMDB');
  assert.ok(args.includes('--carry-initial-prompt'));
});

test('prompt vazio ou ausente nao adiciona flags', () => {
  for (const prompt of ['', '   ', undefined]) {
    const args = whisperServerArgs({ ...base, prompt }, url);
    assert.ok(!args.includes('--prompt'));
    assert.ok(!args.includes('--carry-initial-prompt'));
  }
  assert.deepEqual(whisperServerArgs(base, url), ['-m', '/m.bin', '--host', '127.0.0.1', '--port', '8178', '-t', '6']);
});

test('vocabulario local ignora comentarios/linhas vazias e tem teto', () => {
  const dir = mkdtempSync(join(tmpdir(), 'deixa-vocab-'));
  const file = join(dir, 'v.txt');
  writeFileSync(file, '# termos\nAcme Cloud\n\n  CMDB, CSDM  \n' + 'x'.repeat(2000));
  const prompt = loadAsrVocabulary(file);
  assert.ok(prompt.startsWith('Acme Cloud, CMDB, CSDM'));
  assert.ok(!prompt.includes('#'));
  assert.ok(prompt.length <= 800);
});

test('arquivo de vocabulario ausente vira prompt vazio', () => {
  assert.equal(loadAsrVocabulary(join(tmpdir(), 'nao-existe-deixa.txt')), '');
});
