import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../src/config.js';
import { createRuntime } from '../src/runtime.js';

function fixture(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'meetly-runtime-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'facts.md'), '# Fixture\nO limite fixture é 12 eventos por segundo.');
  const capture = new EventEmitter();
  Object.assign(capture, { starts: 0, start() { this.starts++; }, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, async transcribe() { return 'fixture'; }, stop() {} };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [dir] },
    copilot: { ...config.copilot, provider: 'ollama', model: 'llama3.1:8b' } }, { capture, whisper, ...extra });
  t.after(() => runtime.close());
  return { runtime, capture, whisper, dir };
}

test('parar durante preparação não permite captura atrasada e a próxima inicia normalmente', async (t) => {
  let release;
  const f = fixture(t);
  f.whisper.ensureRunning = () => new Promise(resolve => { release = resolve; });
  const start = f.runtime.start();
  await new Promise(resolve => setImmediate(resolve));
  await f.runtime.stop();
  release({ started: true });
  await assert.rejects(start);
  assert.equal(f.capture.starts, 0);
  f.whisper.ensureRunning = async () => ({ started: false });
  await f.runtime.start();
  assert.equal(f.capture.starts, 1);
  assert.equal(f.runtime.status().capturing, true);
});

test('descarte cancela resposta e não publica deltas/answer antigos na sessão nova', async (t) => {
  let release, sentSignal;
  const f = fixture(t, { provider: { label: 'fake-external-boundary', stream: async (_prompt, delta, signal) => {
    sentSignal = signal;
    await new Promise(resolve => { release = resolve; });
    const text = 'O limite fixture é 12 eventos por segundo. [facts.md]';
    delta(text);
    return { text, usage: {} };
  } } });
  const events = [];
  f.runtime.on('event', (event, data) => events.push({ event, data }));
  await f.runtime.ask('limite fixture');
  await new Promise(resolve => setImmediate(resolve));
  await f.runtime.discard();
  assert.equal(sentSignal.aborted, true);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.runtime.transcript().answers, []);
  assert.equal(events.filter(x => x.event === 'answer:delta').length, 0);
});

test('runtime inicia sem credencial de IA e não permite ASR remoto', (t) => {
  const f = fixture(t);
  assert.equal(f.runtime.status().capturing, false);
  assert.equal(f.runtime.status().autopilot.enabled, false);
  assert.throws(() => createRuntime({ ...config, asr: { ...config.asr, url: 'https://example.invalid' } }), /permitido/);
});

test('consentimento público exige ID/epoch atuais e não sobrevive ao stop', async (t) => {
  const f = fixture(t);
  await f.runtime.start();
  const status = f.runtime.status();
  const consent = { confirmed: true, dataClass: 'public', sessionId: status.sessionId, sessionEpoch: status.sessionEpoch };
  f.runtime.consent(consent);
  assert.equal(f.runtime.status().privacy.remotePublic, true);
  await f.runtime.stop();
  assert.equal(f.runtime.status().privacy.remotePublic, false);
  assert.throws(() => f.runtime.consent(consent), /outra sessão/);
});

test('raiz custom é local-only por padrão e só é elegível remotamente se declarada pública', (t) => {
  const f = fixture(t);
  const remoteConfig = { ...config, knowledge: { ...config.knowledge, paths: [f.dir], publicPaths: [] },
    copilot: { ...config.copilot, provider: 'openai', model: 'explicit-fixture-model' } };
  const adapters = { capture: f.capture, whisper: f.whisper };
  const privateRuntime = createRuntime(remoteConfig, adapters);
  t.after(() => privateRuntime.close());
  assert.equal(privateRuntime.status().knowledgeChunks, 0);
  const publicRuntime = createRuntime({ ...remoteConfig, knowledge: { ...remoteConfig.knowledge, publicPaths: [f.dir] } }, adapters);
  t.after(() => publicRuntime.close());
  assert.ok(publicRuntime.status().knowledgeChunks > 0);
  assert.equal(publicRuntime.status().confidentialAllowed, false);
});

test('ata sai da memoria da sessao e o runtime nao grava nada em disco', (t) => {
  const { runtime, dir } = fixture(t);
  const antes = readdirSync(dir).sort();
  const at = new Date('2026-12-10T10:00:00').getTime();
  runtime.session.addTranscript({ id: 'a', sessionId: runtime.session.id, speaker: 'remote', text: 'vamos fechar o escopo', at, durationMs: 1000 });
  runtime.session.recordAnswer({ id: 'r', question: 'qual o limite?', text: 'Limite 12 [facts.md]', sources: ['facts.md'], at });
  const ata = runtime.minutes('ata');
  assert.match(ata.markdown, /Falas transcritas:\*\* 1/);
  assert.match(ata.markdown, /_base: facts\.md_/);
  assert.match(ata.filename, /^ata-20261210-1000\.md$/);
  assert.match(runtime.minutes('respostas').filename, /^respostas-20261210-1000\.md$/);
  assert.deepEqual(readdirSync(dir).sort(), antes, 'nenhum arquivo novo gravado');
});
