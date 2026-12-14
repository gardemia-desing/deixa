import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../src/config.js';
import { createRuntime } from '../src/runtime.js';
import { createApp } from '../src/http-app.js';

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function setupServer(t) {
  const dir = mkdtempSync(join(tmpdir(), 'deixa-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'confidencial'), { recursive: true });
  writeFileSync(join(dir, 'confidencial', 'interno.md'), '# Interno\nMargem interna confidencial 42%.');
  writeFileSync(join(dir, 'publico.md'), '# Publico\nArquitetura usa fila assincrona com retries.');

  const capture = new EventEmitter();
  Object.assign(capture, { start() {}, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, async transcribe() { return 'ok'; }, stop() {} };
  const calls = [];
  const localProvider = {
    label: 'ollama:gemma4',
    apiKeyEnv: null,
    async stream(prompt, onDelta) {
      calls.push({ engine: 'local', kind: 'stream', user: prompt.user });
      const text = 'Resposta local direta\n- Ponto sustentado';
      onDelta(text);
      return { text, usage: { input: 30, output: 10, cacheRead: 0 } };
    },
    async complete(prompt) {
      calls.push({ engine: 'local', kind: 'complete', user: prompt.user });
      return { text: '{"pulse":"Local ok","deepen":{"topic":"fila","ask":"Qual o limite de retries?","reveals":"resiliencia"}}', usage: {} };
    },
  };
  const remoteProvider = {
    label: 'deepseek-flash:deepseek-flash',
    apiKeyEnv: null,
    async stream(prompt, onDelta) {
      calls.push({ engine: 'deepseek', kind: 'stream', user: prompt.user });
      const text = 'Insight DeepSeek direto\n- Acao sugerida para o trecho selecionado';
      onDelta(text);
      return { text, usage: { input: 80, output: 20, cacheRead: 60 } };
    },
    async complete(prompt) {
      calls.push({ engine: 'deepseek', kind: 'complete', user: prompt.user });
      if (prompt.system.includes('diagramas')) {
        return { text: '{"kind":"flowchart","title":"Fluxo de Fila","direction":"LR","nodes":[{"id":"a","label":"App"},{"id":"b","label":"Fila"}],"edges":[{"from":"a","to":"b","label":"evento"}]}', usage: { input: 50, output: 30, cacheRead: 40 } };
      }
      return { text: '{"pulse":"Momento DeepSeek","deepen":{"topic":"fila","ask":"Qual o SLA de entrega?","reveals":"criterio"},"bridge":{"to":"monitoramento","line":"Ja que falou de fila, como medem atraso?"}}', usage: { input: 60, output: 25, cacheRead: 45 } };
    },
  };

  const runtime = createRuntime(
    { ...config, knowledge: { ...config.knowledge, paths: [dir], publicPaths: [] }, copilot: { ...config.copilot, provider: 'ollama', model: 'gemma4:12b-it-qat' } },
    { capture, whisper, provider: localProvider, remoteProvider, extractor: async () => ({ text: 'Diagrama de fila v2 no slide', status: 'ok' }) },
  );
  const { server } = createApp({ runtime, instanceId: 'test-inst', root: new URL('..', import.meta.url).pathname });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await runtime.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });

  const origin = `http://127.0.0.1:${server.address().port}`;
  const boot = await fetch(origin, { headers: { 'x-meetly-instance': 'test-inst' } });
  const cookie = boot.headers.get('set-cookie')?.split(';', 1)[0];
  await boot.body.cancel();
  const post = (path, payload) => fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { cookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  return { origin, cookie, post, runtime, calls };
}

test('fluxo completo 0.3.0: Radar editavel, calibracao, anexo ancorado, DeepSeek sem confidencial, selecao e visual SVG', async (t) => {
  const env = await setupServer(t);
  assert.equal((await env.post('/api/start', {})).status, 200);

  // 1. Liga Radar -> sem tema, gera calibracao de abertura.
  const feat = await (await env.post('/api/session/features', { insights: true, steering: true, mode: 'cliente' })).json();
  assert.equal(feat.features.insights, true);
  assert.equal(env.runtime.status().meetingContext.pendingClarification?.id, 'opening-focus');

  // 2. Usuario responde calibracao e define tema + adiciona topico manual no Radar.
  await env.post('/api/radar/context', { theme: 'Arquitetura de filas', goal: 'Definir arquitetura' });
  const added = await (await env.post('/api/radar/item', { action: 'add', field: 'topics', text: 'Fila assincrona', kind: 'tecnico', focus: true })).json();
  assert.equal(added.state.topics.length, 1);
  assert.equal(env.runtime.status().meetingContext.focusTopic, 'Fila assincrona');

  // 3. Adiciona fala e ancora um print nela.
  env.runtime.session.addTranscript({ id: 'seg-1', sessionId: env.runtime.session.id, speaker: 'remote', text: 'O custo da fila preocupa o time', at: Date.now(), durationMs: 1200 });
  const att = await (await env.post('/api/attachments', { name: 'slide.png', dataBase64: PNG_1X1, anchorSegmentId: 'seg-1', note: 'Slide de custo' })).json();
  assert.equal(att.ok, true);
  assert.equal(att.attachment.anchorSegmentId, 'seg-1');
  const imgRes = await fetch(`${env.origin}/api/attachments/${att.attachment.id}`, { headers: { cookie: env.cookie } });
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get('content-type'), 'image/png');

  // 4. Ativa DeepSeek em sessao publica -> confirma que base confidencial NAO vai no prompt.
  const st = env.runtime.status();
  const pol = await (await env.post('/api/session/policy', { confirmed: true, dataClass: 'public', engine: 'deepseek', sessionId: st.sessionId, sessionEpoch: st.sessionEpoch })).json();
  assert.equal(pol.engine.active, 'deepseek');

  // 5. Pede insight selecionando a fala + anexo.
  const askRes = await env.post('/api/ask', { action: 'insight', selectedIds: ['seg-1'], attachmentIds: [att.attachment.id], question: 'como destravar?' });
  assert.equal(askRes.status, 200);
  await new Promise(resolve => setTimeout(resolve, 40));
  const dsCall = env.calls.find(c => c.engine === 'deepseek' && c.kind === 'stream');
  assert.ok(dsCall, 'deve ter chamado DeepSeek em sessao publica');
  assert.match(dsCall.user, /O custo da fila preocupa o time/);
  assert.match(dsCall.user, /Diagrama de fila v2/);
  assert.doesNotMatch(dsCall.user, /Margem interna confidencial 42%/, 'confidencial NUNCA pode ir ao DeepSeek');

  // 6. Forca movimento Conduzir e gera diagrama SVG.
  const steer = await (await env.post('/api/steer', { selectedIds: ['seg-1'] })).json();
  assert.equal(steer.move.engine, 'deepseek');
  assert.match(steer.move.bridge.line, /fila/);

  const vis = await (await env.post('/api/visual', { prompt: 'fluxo da fila', kind: 'flowchart', selectedIds: ['seg-1'] })).json();
  assert.equal(vis.visual.kind, 'flowchart');
  assert.ok(vis.visual.svgDark.startsWith('<svg '));
  const svgDl = await fetch(`${env.origin}/api/visuals/${vis.visual.id}/svg`, { headers: { cookie: env.cookie } });
  assert.equal(svgDl.status, 200);
  assert.match(svgDl.headers.get('content-type'), /image\/svg\+xml/);
});
