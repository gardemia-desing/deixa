import assert from 'node:assert/strict';
import test from 'node:test';
import { EgressPolicy } from '../src/policy.js';
import { OpenAICompatibleProvider } from '../src/providers/openai-compatible.js';
import { WhisperClient } from '../src/asr.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('provedor remoto não envia nada antes de consentimento público e revoga ao encerrar', async (t) => {
  const policy = new EgressPolicy();
  const calls = [];
  const fetchImpl = async (_url, options) => {
    calls.push(options);
    return Response.json({ choices: [{ message: { content: 'fixture' } }] });
  };
  t.mock.method(globalThis, 'fetch', fetchImpl);
  const provider = new OpenAICompatibleProvider({ provider: 'fixture', baseUrl: 'https://example.invalid/v1', model: 'fixture', tokenParam: 'max_tokens', maxTokens: 50 }, { policy, fetchImpl });
  await assert.rejects(provider.complete({ system: 'fixture', user: 'fixture' }), /autorizada/);
  assert.equal(calls.length, 0);
  policy.consent({ confirmed: true, dataClass: 'public' });
  assert.equal((await provider.complete({ system: 'fixture', user: 'fixture' })).text, 'fixture');
  assert.equal(calls[0].redirect, 'error');
  assert.ok(calls[0].signal instanceof AbortSignal);
  policy.reset();
  await assert.rejects(provider.complete({ system: 'fixture', user: 'fixture' }), /autorizada/);
  assert.equal(calls.length, 1);
});

test('ASR rejeita destino remoto antes de qualquer envio, mesmo com IA pública autorizada', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ text: 'fixture' }));
  const whisper = new WhisperClient({ url: 'https://example.invalid', language: 'pt' });
  await assert.rejects(whisper.transcribe(new Int16Array(160)), /permitido/);
});

test('ASR local não segue redirect e encaminha cancelamento', async (t) => {
  let options;
  const fetchImpl = async (_url, init) => { options = init; return Response.json({ text: 'fixture' }); };
  t.mock.method(globalThis, 'fetch', fetchImpl);
  const whisper = new WhisperClient({ url: 'http://127.0.0.1:8178', language: 'pt' }, { fetchImpl });
  const controller = new AbortController();
  assert.equal(await whisper.transcribe(new Int16Array(160), { signal: controller.signal }), 'fixture');
  assert.equal(options.redirect, 'error');
  controller.abort();
  assert.equal(options.signal.aborted, true);
});

test('resposta upstream grande é recusada sem manter um JSON ilimitado em memória', async () => {
  const provider = new OpenAICompatibleProvider({ provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'fixture', tokenParam: 'max_tokens', maxTokens: 50 },
    { fetchImpl: async () => Response.json({ choices: [{ message: { content: 'x'.repeat(300000) } }] }) });
  await assert.rejects(provider.complete({ system: 'fixture', user: 'fixture' }), /limite/);
});

test('falha de spawn ASR vira rejeição sanitizada, sem erro de processo não tratado', () => {
  const dir = mkdtempSync(join(tmpdir(), 'meetly-spawn-'));
  const file = join(dir, 'not-executable');
  writeFileSync(file, 'fixture', { mode: 0o600 });
  try {
    const code = `import assert from 'node:assert/strict'; import {WhisperClient} from './src/asr.js'; const client=new WhisperClient({url:'http://127.0.0.1:8178',binary:${JSON.stringify(file)},model:${JSON.stringify(file)},autostart:true,threads:1},{fetchImpl:async()=>new Response('',{status:503})}); await assert.rejects(client.ensureRunning(),/iniciar/); client.stop();`;
    const result = spawnSync(process.execPath, ['--max-old-space-size=32', '--input-type=module', '-e', code], { timeout: 2000, maxBuffer: 8192 });
    assert.equal(result.status, 0, 'spawn inválido deve ser contido e terminar no orçamento');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
