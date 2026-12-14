import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { createApp } from '../src/http-app.js';

async function fixture(t) {
  const runtime = new EventEmitter();
  Object.assign(runtime, { starts: 0, status: () => ({ capturing: false }), transcript: () => ({ transcript: [], answers: [] }),
    async start() { this.starts++; }, async stop() {}, async close() {}, async discard() {},
    async ask() { return { ok: true }; }, async brief() {}, async setPilot() {}, reloadKnowledge() { return 0; },
    minutes: (kind) => ({ markdown: `# ${kind}\n`, filename: `${kind}-x.md` }),
    consent() {}, getInsights: () => ({ state: {}, briefings: [] }) });
  const { server } = createApp({ runtime, instanceId: 'fixture-instance', root: new URL('..', import.meta.url).pathname });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const root = await fetch(origin, { headers: { 'x-meetly-instance': 'fixture-instance' } });
  const cookie = root.headers.get('set-cookie')?.split(';', 1)[0];
  await root.body.cancel();
  return { server, origin, runtime, headers: { cookie, origin, 'content-type': 'application/json' } };
}

test('API e SSE exigem credencial de instância; origem externa não inicia captura', async (t) => {
  const f = await fixture(t);
  assert.equal((await fetch(`${f.origin}/api/transcript`)).status, 401);
  assert.equal((await fetch(`${f.origin}/events`)).status, 401);
  const bad = await fetch(`${f.origin}/api/start`, { method: 'POST', headers: { ...f.headers, origin: 'https://example.invalid' }, body: '{}' });
  assert.equal(bad.status, 403);
  assert.equal(f.runtime.starts, 0);
  assert.equal((await fetch(`${f.origin}/api/start`, { method: 'POST', headers: f.headers, body: '{}' })).status, 200);
  assert.equal(f.runtime.starts, 1);
});

test('JSON/tipos/campos/tamanho inválidos são contidos e servidor continua atendendo', async (t) => {
  const f = await fixture(t);
  for (const body of ['{', 'null', '[]', '{"question":12}', '{"question":"x","unknown":true}', '{"question":"x","toString":"x"}', '{"__proto__":{}}']) {
    assert.equal((await fetch(`${f.origin}/api/ask`, { method: 'POST', headers: f.headers, body })).status, 400);
  }
  assert.equal((await fetch(`${f.origin}/api/ask`, { method: 'POST', headers: f.headers, body: JSON.stringify({ question: 'x'.repeat(20000) }) })).status, 413);
  assert.equal((await fetch(`${f.origin}/api/status`, { headers: f.headers })).status, 200);
  assert.equal((await fetch(`${f.origin}/health`)).status, 200);
});

test('bootstrap é no-store/HttpOnly/Strict, rejeita fetch externo e readiness é autenticado', async (t) => {
  const f = await fixture(t);
  assert.equal((await fetch(f.origin)).status, 401, 'processo local sem identidade não pode obter o cookie');
  const root = await fetch(f.origin, { headers: { 'x-meetly-instance': 'fixture-instance' } });
  assert.match(root.headers.get('set-cookie'), /HttpOnly/);
  assert.match(root.headers.get('set-cookie'), /SameSite=Strict/);
  assert.equal(root.headers.get('cache-control'), 'no-store');
  assert.match(root.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  await root.body.cancel();
  assert.equal((await fetch(f.origin, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await fetch(`${f.origin}/api/native-ready`)).status, 401);
  assert.equal((await fetch(`${f.origin}/api/native-ready`, { headers: { 'x-meetly-instance': 'fixture-instance' } })).status, 200);
  assert.equal((await fetch(`${f.origin}/../src/config.js`, { headers: f.headers })).status, 404);
});

test('ata e respostas saem como download autenticado, montadas em memoria, sem query', async (t) => {
  const f = await fixture(t);
  assert.equal((await fetch(`${f.origin}/api/ata`)).status, 401);
  const ata = await fetch(`${f.origin}/api/ata`, { headers: f.headers });
  assert.equal(ata.status, 200);
  assert.match(ata.headers.get('content-type'), /text\/markdown/);
  assert.match(ata.headers.get('content-disposition'), /attachment; filename="ata-x\.md"/);
  assert.equal(await ata.text(), '# ata\n');
  const respostas = await fetch(`${f.origin}/api/respostas`, { headers: f.headers });
  assert.match(respostas.headers.get('content-disposition'), /respostas-x\.md/);
  assert.equal((await fetch(`${f.origin}/api/ata?x=1`, { headers: f.headers })).status, 400);
});
