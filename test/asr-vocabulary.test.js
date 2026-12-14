import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildAsrPrompt, deriveVocabulary } from '../src/asr-vocabulary.js';
import { whisperServerArgs, WhisperClient } from '../src/asr.js';
import { nativeEnvironment } from '../src/native-config.js';
import { createRuntime } from '../src/runtime.js';
import { config } from '../src/config.js';

const chunk = (source, heading) => ({ source, heading, text: 'corpo' });

test('deriveVocabulary extrai siglas, CamelCase e nomes de produto, ordenados por fontes', () => {
  const terms = deriveVocabulary([
    chunk('itom/CMDB-visao.md', 'CMDB e CSDM'),
    chunk('ops/mapa.md', 'PostgreSQL e ClickHouse'),
    chunk('ops/CMDB.md', 'OpenTelemetry no ITOM'),
    chunk('ops/guia.md', 'OpenTelemetry para equipes'),
  ]);
  for (const term of ['CMDB', 'CSDM', 'ITOM', 'PostgreSQL', 'ClickHouse', 'OpenTelemetry']) assert.ok(terms.includes(term), term);
  assert.equal(terms[0], 'CMDB', 'mais fontes primeiro');
  assert.equal(new Set(terms.map(t => t.toLowerCase())).size, terms.length, 'sem duplicatas');
});

test('deriveVocabulary ignora numeros, datas, palavras comuns e termos de uma fonte só', () => {
  const terms = deriveVocabulary([
    chunk('a/2026-12-10.md', 'Visão geral 2026 12 10'),
    chunk('b/notas.md', 'Visão geral e Processo'),
    chunk('c/x.md', 'Zephyrion'),
    chunk('d/README.md', 'README e TODO'),
  ]);
  assert.deepEqual(terms, []);
});

test('deriveVocabulary respeita o limite e ignora fonte com segredo', () => {
  const many = Array.from({ length: 30 }, (_, i) => chunk(`s${i}.md`, `ABC${String.fromCharCode(65 + (i % 26))} AAA`));
  assert.ok(deriveVocabulary(many, { max: 5 }).length <= 5);
  const leak = deriveVocabulary([chunk('x/ZEBRA.md', `GHP ${'ghp'}_abcdefghijklmnopqrstuvwxyz0123456789ABCD`)]);
  assert.deepEqual(leak, []);
});

test('buildAsrPrompt poe o curado primeiro, não repete e respeita 800 caracteres', () => {
  const out = buildAsrPrompt('CMDB, Kubernetes', ['cmdb', 'ClickHouse', 'ITOM']);
  assert.equal(out.prompt, 'CMDB, Kubernetes, ClickHouse, ITOM');
  assert.equal(out.curated, 2);
  assert.equal(out.automatic, 2);
  const big = buildAsrPrompt('x'.repeat(900), ['ABC']);
  assert.ok(big.prompt.length <= 800 && big.automatic === 0);
  const fill = buildAsrPrompt('', Array.from({ length: 200 }, (_, i) => `Termo${i}`));
  assert.ok(fill.chars <= 800 && fill.prompt.startsWith('Termo0'));
});

test('whisperServerArgs com e sem prompt', () => {
  const url = new URL('http://127.0.0.1:8178');
  assert.ok(whisperServerArgs({ model: 'm', threads: 2, prompt: 'CMDB' }, url).includes('--prompt'));
  assert.ok(!whisperServerArgs({ model: 'm', threads: 2 }, url).includes('--prompt'));
});

test('o app nativo aponta o vocabulário para fora da pasta knowledge', () => {
  const env = nativeEnvironment('/Users/test', '/Applications/Deixa.app/Contents/Resources');
  assert.equal(env.MEETLY_ASR_VOCABULARY, '/Users/test/Library/Application Support/Meetly/asr-vocabulary.txt');
  assert.ok(!env.MEETLY_ASR_VOCABULARY.includes('/knowledge/'));
  assert.equal(nativeEnvironment('/Users/test').MEETLY_ASR_VOCABULARY, undefined);
});

test('promptProvider é chamado no spawn e falha dele cai no prompt estático', async () => {
  for (const [provider, expected] of [[() => 'Dinâmico', 'Dinâmico'], [() => { throw new Error('x'); }, 'Fixo']]) {
    const dir = mkdtempSync(join(tmpdir(), 'asr-'));
    const marker = join(dir, 'args.txt');
    const bin = join(dir, 'fake.sh');
    const { writeFileSync, chmodSync, existsSync } = await import('node:fs');
    writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > "${marker}"\nsleep 5\n`);
    chmodSync(bin, 0o755);
    writeFileSync(join(dir, 'm.bin'), 'x');
    const client = new WhisperClient({ url: 'http://127.0.0.1:8178', binary: bin, model: join(dir, 'm.bin'), autostart: true, threads: 1, prompt: 'Fixo' },
      { fetchImpl: async () => { throw new Error('down'); }, promptProvider: provider });
    const ready = client.ensureRunning({ signal: AbortSignal.timeout(8000) }).catch(() => {});
    const { readFileSync } = await import('node:fs');
    for (let i = 0; i < 100 && !(existsSync(marker) && readFileSync(marker, 'utf8').includes('--carry-initial-prompt')); i += 1) await new Promise(r => setTimeout(r, 50));
    client.stop();
    await ready;
    const args = readFileSync(marker, 'utf8').split('\n');
    assert.equal(args[args.indexOf('--prompt') + 1], expected);
  }
});

test('status expõe asr.vocabulary sem os termos e o automático segue desligado por padrão', () => {
  assert.equal(config.asr.autoVocabulary, false);
  const dir = mkdtempSync(join(tmpdir(), 'kb-'));
  const mk = auto => createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [dir] },
    asr: { ...config.asr, prompt: 'CMDB, Kubernetes', autoVocabulary: auto },
    copilot: { ...config.copilot, provider: 'ollama', model: 'llama3.1:8b' } },
  { whisper: { async ensureRunning() { return {}; }, stop() {} } });
  const off = mk(false);
  assert.deepEqual(off.status().asr.vocabulary, { curated: 2, automatic: 0, chars: 16 });
  assert.equal(off.asrPrompt(), 'CMDB, Kubernetes');
  const on = mk(true);
  on.knowledge.chunks.push(chunk('a/ITOM.md', 'ClickHouse'), chunk('b/ITOM.md', 'CMDB'));
  const prompt = on.asrPrompt();
  assert.ok(prompt.startsWith('CMDB, Kubernetes') && prompt.includes('ITOM') && prompt.includes('ClickHouse'));
  const status = JSON.stringify(on.status().asr);
  assert.ok(!status.includes('ITOM'));
  assert.equal(on.status().asr.vocabulary.automatic, 2);
});

test('buildAsrPrompt conta termos por vírgula e não descarta sigla que só aparece dentro de outra palavra', () => {
  const out = buildAsrPrompt('Reunião sobre Kubernetes, OpenTelemetry\nCMDB, CSDM\nFIRMA', ['IRM', 'CMDB']);
  assert.equal(out.curated, 5);
  assert.equal(out.automatic, 1);
  assert.ok(out.prompt.endsWith(', IRM'));
});

test('arquivo de vocabulário com um termo por linha vira lista separada por vírgula', async () => {
  const { writeFileSync, rmSync } = await import('node:fs');
  const { loadAsrVocabulary } = await import('../src/config.js');
  const file = join(mkdtempSync(join(tmpdir(), 'deixa-voc-')), 'v.txt');
  writeFileSync(file, 'CMDB\nCSDM,\nNow Assist\n');
  const prompt = loadAsrVocabulary(file);
  assert.equal(prompt, 'CMDB, CSDM, Now Assist');
  assert.equal(buildAsrPrompt(prompt).curated, 3);
  rmSync(join(file, '..'), { recursive: true, force: true });
});
