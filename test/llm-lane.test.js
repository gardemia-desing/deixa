import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { LANE_PORT, LlmLane, laneEnvironment, pidRecord } from '../src/llm-lane.js';
import { createProvider } from '../src/providers/index.js';
import { isTrustedLocal } from '../src/policy.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../src/config.js';
import { createRuntime } from '../src/runtime.js';

// 0.2.9: ollama proprio da Deixa durante a reuniao, longe das automacoes.

function fakeChild() {
  return Object.assign(new EventEmitter(), {
    exitCode: null, killed: false,
    kill() { this.killed = true; this.exitCode = 0; setImmediate(() => this.emit('exit')); },
  });
}

function lane({ open = [false, true], exists = true, status = 200 } = {}) {
  const seen = { spawns: [], fetches: [] };
  const answers = [...open];
  const value = new LlmLane({ binary: '/x/ollama', contextLength: 8192 }, {
    model: 'llama3.1:8b',
    exists: () => exists,
    probe: async () => (answers.length > 1 ? answers.shift() : answers[0]),
    wait: async () => {},
    spawnImpl: (bin, args, options) => { const child = fakeChild(); seen.spawns.push({ bin, args, options, child }); setImmediate(() => child.emit('spawn')); return child; },
    fetchImpl: async (url, options) => { seen.fetches.push({ url: String(url), body: JSON.parse(options.body) }); return new Response('{}', { status }); },
  });
  return { value, seen };
}

test('ambiente da pista: porta 11435, contexto 8k, sem GGML_* do app e sem apagar blob alheio', () => {
  const env = laneEnvironment({ contextLength: 8192 }, { HOME: '/h', PATH: '/p', GGML_BACKEND_PATH: '/app/Frameworks', GGML_METAL_PATH_RESOURCES: '/r', SECRET_TOKEN: 'x' });
  assert.equal(env.OLLAMA_HOST, `127.0.0.1:${LANE_PORT}`);
  assert.equal(env.OLLAMA_CONTEXT_LENGTH, '8192');
  assert.equal(env.OLLAMA_NOPRUNE, '1');
  assert.equal(env.OLLAMA_MAX_LOADED_MODELS, '1');
  assert.equal(env.OLLAMA_NUM_PARALLEL, '1', 'padrao 1; o app nativo pede 2');
  assert.equal(laneEnvironment({ parallel: 2 }, {}).OLLAMA_NUM_PARALLEL, '2');
  assert.equal(env.OLLAMA_FLASH_ATTENTION, '1', 'flash attention sempre ligado na pista (0.2.10)');
  assert.equal(env.OLLAMA_KV_CACHE_TYPE, 'q8_0', 'cache KV em 8 bits por padrao');
  assert.equal(laneEnvironment({ kvCacheType: 'f16' }, {}).OLLAMA_KV_CACHE_TYPE, 'f16');
  assert.equal(config.llmLane.kvCacheType, 'q8_0');
  assert.equal(env.HOME, '/h');
  assert.ok(!Object.keys(env).some(key => key.startsWith('GGML_') || key === 'SECRET_TOKEN'));
});

test('pista sobe, carrega o modelo com 1 token e para matando so o proprio processo', async () => {
  const { value, seen } = lane();
  assert.equal(value.baseUrl, null);
  assert.equal(await value.start(), true);
  assert.equal(seen.spawns.length, 1);
  assert.deepEqual(seen.spawns[0].args, ['serve']);
  assert.equal(seen.fetches[0].url, `http://127.0.0.1:${LANE_PORT}/v1/chat/completions`);
  assert.deepEqual({ model: seen.fetches[0].body.model, max_tokens: seen.fetches[0].body.max_tokens }, { model: 'llama3.1:8b', max_tokens: 1 });
  assert.equal(value.baseUrl, `http://127.0.0.1:${LANE_PORT}/v1`);
  value.stop();
  assert.equal(value.baseUrl, null);
  assert.equal(seen.spawns[0].child.killed, true);
  assert.equal(seen.fetches.length, 1, 'processo proprio morre; nao precisa descarregar');
});

test('pista sem binario ou que nao carrega o modelo fica fora; tudo segue no Ollama compartilhado', async () => {
  const missing = lane({ exists: false });
  assert.equal(await missing.value.start(), false);
  assert.equal(missing.seen.spawns.length, 0);
  assert.equal(missing.value.baseUrl, null);
  const broken = lane({ status: 404 });
  assert.equal(await broken.value.start(), false);
  assert.equal(broken.value.baseUrl, null);
  assert.equal(broken.seen.spawns[0].child.killed, true, 'processo que nao serviu e encerrado');
});

test('porta ja ocupada (pista de sessao que caiu) e reaproveitada sem matar o que nao e nosso', async () => {
  const { value, seen } = lane({ open: [true] });
  assert.equal(await value.start(), true);
  assert.equal(seen.spawns.length, 0);
  value.stop();
  assert.equal(value.baseUrl, null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(seen.fetches.at(-1).body.keep_alive, 0, 'pista herdada: descarrega o modelo ao parar');
});

test('processo da pista que morre tira a pista do ar', async () => {
  const { value, seen } = lane();
  await value.start();
  seen.spawns[0].child.emit('exit');
  assert.equal(value.baseUrl, null);
});

test('parar durante a subida cancela sem deixar a pista no ar', async () => {
  const { value } = lane({ open: [false, false, true] });
  const starting = value.start();
  value.stop();
  assert.equal(await starting, false);
  assert.equal(value.baseUrl, null);
});

test('provider Ollama usa a pista quando ela esta no ar e o compartilhado quando nao', async () => {
  const urls = [];
  const fetchImpl = async (url) => { urls.push(String(url)); return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: {} }), { status: 200 }); };
  const state = { baseUrl: `http://127.0.0.1:${LANE_PORT}/v1` };
  const provider = createProvider({ provider: 'ollama', model: 'llama3.1:8b', maxTokens: 10 }, { fetchImpl, lane: state });
  await provider.complete({ system: 's', user: 'u' }, { maxTokens: 5 });
  state.baseUrl = null;
  await provider.complete({ system: 's', user: 'u' }, { maxTokens: 5 });
  assert.match(urls[0], /127\.0\.0\.1:11435\/v1\/chat\/completions$/);
  assert.match(urls[1], /127\.0\.0\.1:11434\/v1\/chat\/completions$/);
});

test('politica aceita so as duas portas locais do modelo', () => {
  assert.equal(isTrustedLocal('llm', 'http://127.0.0.1:11435/v1'), true);
  assert.equal(isTrustedLocal('llm', 'http://127.0.0.1:11434/v1'), true);
  assert.equal(isTrustedLocal('llm', 'http://127.0.0.1:11436/v1'), false);
  assert.equal(isTrustedLocal('llm', 'http://127.0.0.1:11435/api/generate'), false);
});

test('runtime: pista sobe com a captura e cai quando a captura para', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'deixa-lane-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'facts.md'), '# Fixture\nO limite fixture é 12 eventos por segundo.');
  const calls = { start: 0, stop: 0 };
  const fakeLane = { baseUrl: null, async start() { calls.start++; return true; }, stop() { calls.stop++; } };
  const capture = Object.assign(new EventEmitter(), { start() {}, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, async transcribe() { return ''; }, stop() {} };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [dir] },
    copilot: { ...config.copilot, provider: 'ollama', model: 'llama3.1:8b' } }, { capture, whisper, lane: fakeLane });
  t.after(() => runtime.close());
  assert.equal(runtime.lane, fakeLane);
  await runtime.start();
  assert.equal(calls.start, 1);
  runtime.stopCapture();
  assert.ok(calls.stop >= 1);
  assert.equal(createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [dir] }, llmLane: { ...config.llmLane, enabled: false } }, { capture, whisper }).lane, null, 'dev/testes sem pista');
});

test('runtime: pergunta com modelo local faz o Radar ceder a vez', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'deixa-yield-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'facts.md'), '# Fixture\nO limite fixture é 12 eventos por segundo.');
  const capture = Object.assign(new EventEmitter(), { start() {}, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, async transcribe() { return ''; }, stop() {} };
  const provider = { label: 'fake', async stream(_p, delta) { delta('NENHUMA'); return { text: 'NENHUMA', usage: {} }; }, async complete() { return { text: '{}' }; } };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [dir] },
    copilot: { ...config.copilot, provider: 'ollama', model: 'llama3.1:8b' } }, { capture, whisper, provider });
  t.after(() => runtime.close());
  let yielded = 0;
  runtime.insights.yieldToAnswer = () => { yielded++; return true; };
  await runtime.runAnswer('qual o limite de eventos?', 'manual');
  assert.equal(yielded, 1);
});

test('0.2.9: Ollama local manda reasoning_effort none (gemma4 nao pensa antes de responder)', async () => {
  const bodies = [];
  const fetchImpl = async (_url, options) => { bodies.push(JSON.parse(options.body)); return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: {} }), { status: 200 }); };
  const provider = createProvider({ provider: 'ollama', model: 'gemma4:12b-it-qat', maxTokens: 10 }, { fetchImpl, lane: { baseUrl: `http://127.0.0.1:${LANE_PORT}/v1` } });
  await provider.complete({ system: 's', user: 'u' }, { maxTokens: 5 });
  assert.equal(bodies[0].reasoning_effort, 'none');
  assert.equal(bodies[0].model, 'gemma4:12b-it-qat');
});

test('0.2.9 revisao: captura religada logo espera o servidor anterior sair antes de olhar a porta', async () => {
  const events = [];
  let alive = false;
  const value = new LlmLane({ binary: '/x/ollama' }, {
    // So o teto de 5 s espera de verdade (200 ms aqui); a saida do processo chega em 20 ms.
    model: 'm', exists: () => true, wait: ms => (ms >= 5000 ? new Promise(resolve => setTimeout(resolve, 200)) : Promise.resolve()),
    probe: async () => { events.push(`probe:${alive}`); return alive; },
    spawnImpl: () => {
      const child = Object.assign(new EventEmitter(), { exitCode: null,
        kill() { this.exitCode = 0; setTimeout(() => { alive = false; events.push('exit'); this.emit('exit'); }, 20); } });
      alive = true;
      return child;
    },
    fetchImpl: async () => new Response('{}', { status: 200 }),
  });
  assert.equal(await value.start(), true);
  value.stop();
  events.length = 0;
  assert.equal(await value.start(), true);
  assert.equal(events[0], 'exit', 'nao herda o processo que esta morrendo');
  assert.equal(value.adopted, false);
  value.stop();
});

test('0.2.9 revisao: parada no meio da carga num servidor herdado descarrega o modelo', async () => {
  const bodies = [];
  let value;
  value = new LlmLane({ binary: '/x/ollama' }, {
    model: 'm', exists: () => true, wait: async () => {}, probe: async () => true,
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      bodies.push(body);
      if (bodies.length === 1) value.stop();
      return new Response('{}', { status: 200 });
    },
  });
  assert.equal(await value.start(), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(bodies.at(-1).keep_alive, 0);
});

test('0.2.9 revisao: servidor que cai no meio da reuniao devolve as chamadas ao Ollama compartilhado', async () => {
  let open = true;
  const value = new LlmLane({ binary: '/x/ollama' }, {
    model: 'm', exists: () => true, wait: async () => {}, probe: async () => open, watchMs: 5,
    fetchImpl: async () => new Response('{}', { status: 200 }),
  });
  assert.equal(await value.start(), true);
  open = false;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(value.baseUrl, null);
  value.stop();
});

test('0.2.9 revisao: pista orfa gravada por esta pista e encerrada e substituida', async () => {
  const probes = [true, false, false, true];
  const spawns = [];
  const value = new LlmLane({ binary: '/x/ollama' }, {
    model: 'm', exists: () => true, wait: async () => {},
    probe: async () => (probes.length > 1 ? probes.shift() : probes[0]),
    record: { remember: pid => spawns.push(`remember:${pid}`), forget: () => spawns.push('forget'), reclaim: () => true },
    spawnImpl: () => { spawns.push('spawn'); return Object.assign(fakeChild(), { pid: 42 }); },
    fetchImpl: async () => new Response('{}', { status: 200 }),
  });
  assert.equal(await value.start(), true);
  assert.equal(value.adopted, false);
  assert.deepEqual(spawns, ['spawn', 'remember:42']);
  value.stop();
  assert.equal(spawns.at(-1), 'forget');
});

test('0.2.9 revisao: pidfile so reclama pid que ainda e ollama serve', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lane-pid-'));
  try {
    const file = join(dir, 'lane.pid');
    const record = pidRecord(file);
    assert.equal(record.reclaim(), false, 'sem arquivo');
    record.remember(process.pid);
    assert.equal(record.reclaim(), false, 'pid vivo que nao e ollama nao e morto');
    writeFileSync(file, '0');
    assert.equal(record.reclaim(), false);
    assert.equal(pidRecord(null).reclaim(), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
