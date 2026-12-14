import assert from 'node:assert/strict';
import test from 'node:test';
import { EgressPolicy } from '../src/policy.js';
import { EgressGuard } from '../src/egress-guard.js';
import { DualEngineProvider, cooldownForError } from '../src/providers/failover.js';

function fakeProvider(label, handler, apiKeyEnv = null) {
  return {
    label,
    apiKeyEnv,
    stream: (prompt, onDelta, signal) => handler('stream', prompt, onDelta, signal),
    complete: (prompt, options) => handler('complete', prompt, options),
  };
}

test('DualEngineProvider começa local e nunca chama remoto sem sessao publica confirmada', async () => {
  let remoteCalls = 0;
  const policy = new EgressPolicy();
  const local = fakeProvider('ollama:gemma4', async (kind, _p, arg) => {
    if (kind === 'stream') arg('ok local');
    return { text: 'ok local', usage: { input: 10, output: 2, cacheRead: 0 } };
  });
  const remote = fakeProvider('deepseek-flash:deepseek-flash', async () => {
    remoteCalls += 1;
    return { text: 'remoto', usage: {} };
  });
  const dual = new DualEngineProvider({ local, remote, policy });
  assert.throws(() => dual.setMode('deepseek'), /sessão pública/);
  const out = await dual.complete({ system: 's', user: 'u' });
  assert.equal(out.engine, 'local');
  assert.equal(remoteCalls, 0);
});

test('DualEngineProvider em sessao publica usa DeepSeek, contabiliza cache e faz failover para local em 401/429', async () => {
  let now = 1_000_000;
  const policy = new EgressPolicy();
  policy.consent({ confirmed: true, dataClass: 'public' });
  let shouldFail = false;
  let remoteCalls = 0;
  const local = fakeProvider('ollama:gemma4', async (kind, _p, arg) => {
    if (kind === 'stream') arg('reserva local');
    return { text: 'reserva local', usage: { input: 12, output: 3, cacheRead: 0 } };
  });
  const remote = fakeProvider('deepseek-flash:deepseek-flash', async () => {
    remoteCalls += 1;
    if (shouldFail) throw new Error('Provedor respondeu 401.');
    return { text: 'insight deepseek', usage: { input: 100, output: 20, cacheRead: 80 } };
  });
  const dual = new DualEngineProvider({ local, remote, policy, now: () => now });
  dual.setMode('deepseek');

  const first = await dual.complete({ system: 's', user: 'publico' });
  assert.equal(first.engine, 'deepseek');
  assert.equal(first.text, 'insight deepseek');
  assert.equal(dual.status().cache.cacheHits, 1);
  assert.equal(dual.status().cache.cacheReadTokens, 80);

  shouldFail = true;
  const second = await dual.complete({ system: 's', user: 'publico 2' });
  assert.equal(second.engine, 'local');
  assert.equal(second.fallbackReason, 'remote_error');
  assert.equal(remoteCalls, 2);

  // Em cooldown (10 min para 401), nem sonda o remoto.
  now += 60_000;
  const third = await dual.complete({ system: 's', user: 'publico 3' });
  assert.equal(third.engine, 'local');
  assert.equal(third.fallbackReason, 'cooldown');
  assert.equal(remoteCalls, 2);
  assert.equal(cooldownForError(new Error('Provedor respondeu 401.')), 600_000);
  assert.equal(cooldownForError(new Error('Provedor respondeu 429.')), 45_000);
});

test('DualEngineProvider redireciona para local se egress-guard detectar termo sensivel ou imagem sem remoteVision', async () => {
  const policy = new EgressPolicy();
  policy.consent({ confirmed: true, dataClass: 'public' });
  let remoteCalls = 0;
  const local = fakeProvider('ollama:gemma4', async () => ({ text: 'local seguro', usage: {} }));
  const remote = fakeProvider('deepseek-flash:deepseek-flash', async () => {
    remoteCalls += 1;
    return { text: 'remoto', usage: {} };
  });
  const guard = new EgressGuard({ terms: ['Projeto Secreto'] });
  const dual = new DualEngineProvider({ local, remote, policy, guard, remoteVision: false });
  dual.setMode('deepseek');

  const blocked = await dual.complete({ system: 's', user: 'sobre o Projeto Secreto hoje' });
  assert.equal(blocked.engine, 'local');
  assert.equal(blocked.fallbackReason, 'sensitive_term');
  assert.equal(remoteCalls, 0);

  const img = await dual.complete({ system: 's', user: 'analise o print', images: [{ dataUrl: 'data:image/png;base64,AA==' }] });
  assert.equal(img.engine, 'local');
  assert.equal(img.fallbackReason, 'vision_local');
  assert.equal(remoteCalls, 0);
});
