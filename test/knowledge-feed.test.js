import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { config } from '../src/config.js';
import { createApp } from '../src/http-app.js';
import { KnowledgeBase } from '../src/kb.js';
import { KnowledgeFeed, changeMessage } from '../src/knowledge-feed.js';
import { createRuntime } from '../src/runtime.js';

function env(t, { sources = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'meetly-feed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const vault = join(home, 'Vault');
  const root = join(dir, 'base');
  mkdirSync(vault, { recursive: true });
  mkdirSync(root, { recursive: true });
  const sourcesFile = join(dir, 'knowledge-sources.json');
  if (sources) writeFileSync(sourcesFile, JSON.stringify({ version: 1, sources: [{ name: 'area', path: vault }] }));
  return { dir, home, vault, root, sourcesFile };
}

const note = (e, name, text) => writeFileSync(join(e.vault, name), text);

function feedFor(e, extra = {}) {
  const knowledge = new KnowledgeBase([e.root], 1400, true);
  knowledge.load();
  const logs = [];
  let changes = 0;
  const feed = new KnowledgeFeed({ sourcesFile: e.sourcesFile, knowledge, home: e.home, onChange: () => { changes++; },
    log: (message, level = 'info') => logs.push({ level, message }), ...extra });
  t_close.push(feed);
  return { feed, knowledge, logs, changes: () => changes };
}
const t_close = [];
test.afterEach(() => { for (const feed of t_close.splice(0)) feed.close(); });

test('o ciclo copia o Vault, recarrega só quando algo mudou e avisa em português', async t => {
  const e = env(t);
  note(e, 'a.md', '# Alfa\nO plano alfa usa quartzo.');
  const f = feedFor(e);
  const first = await f.feed.run();
  assert.equal(first.added, 1);
  assert.ok(f.knowledge.search('quartzo').length > 0, 'trecho do Vault encontrável');
  assert.deepEqual(f.logs.map(l => l.message), ['Base atualizada: +1 · 0 alteradas · −0 (Vault)']);
  const loads = [];
  const original = f.knowledge.load.bind(f.knowledge);
  f.knowledge.load = () => { loads.push(1); return original(); };
  await f.feed.run();
  assert.equal(loads.length, 0, 'sem mudança não recarrega o índice');
  assert.equal(f.logs.length, 1);
  note(e, 'b.md', '# Beta\nO plano beta usa basalto.');
  await f.feed.run();
  assert.equal(loads.length, 1);
  assert.ok(f.knowledge.search('basalto').length > 0);
  const status = f.feed.status();
  assert.equal(status.enabled, true);
  assert.equal(status.running, false);
  assert.equal(status.files, 2);
  assert.deepEqual(status.sources, [{ name: 'area', status: 'ok', files: 2 }]);
  assert.ok(status.lastChangeAt >= status.lastRunAt - 1);
});

test('arquivo manual na base também recarrega o índice, sem passar pelo Vault', async t => {
  const e = env(t);
  const f = feedFor(e);
  await f.feed.run();
  writeFileSync(join(e.root, 'manual.md'), '# Manual\nTexto sobre obsidiana.');
  await f.feed.run();
  assert.ok(f.knowledge.search('obsidiana').length > 0);
});

test('mensagem de mudança respeita singular e plural', () => {
  assert.equal(changeMessage({ added: 3, updated: 1, removed: 0 }), 'Base atualizada: +3 · 1 alterada · −0 (Vault)');
  assert.equal(changeMessage({ added: 0, updated: 2, removed: 1 }), 'Base atualizada: +0 · 2 alteradas · −1 (Vault)');
});

test('Vault indisponível avisa uma vez por transição e mantém a última cópia', async t => {
  const e = env(t);
  note(e, 'a.md', '# Alfa\nTexto sobre quartzo.');
  const f = feedFor(e);
  await f.feed.run();
  rmSync(e.vault, { recursive: true });
  await f.feed.run();
  await f.feed.run();
  assert.equal(f.logs.filter(l => l.message.startsWith('Vault indisponível')).length, 1);
  assert.equal(f.feed.status().sources[0].status, 'unavailable');
  assert.ok(f.knowledge.search('quartzo').length > 0, 'cópia anterior segue na base');
  mkdirSync(e.vault);
  note(e, 'a.md', '# Alfa\nTexto sobre quartzo.');
  await f.feed.run();
  assert.equal(f.feed.status().sources[0].status, 'ok');
  rmSync(e.vault, { recursive: true });
  await f.feed.run();
  assert.equal(f.logs.filter(l => l.message.startsWith('Vault indisponível')).length, 2);
});

test('config inválida desliga o sync com erro claro e sem apagar a cópia', async t => {
  const e = env(t);
  note(e, 'a.md', '# Alfa\nTexto sobre quartzo.');
  const f = feedFor(e);
  await f.feed.run();
  writeFileSync(e.sourcesFile, '{ quebrado');
  await f.feed.run();
  await f.feed.run();
  const status = f.feed.status();
  assert.equal(status.enabled, false);
  assert.match(status.error, /JSON/);
  assert.equal(f.logs.filter(l => l.level === 'error').length, 1, 'erro avisado uma vez');
  assert.ok(f.knowledge.search('quartzo').length > 0);
});

test('arquivo de fontes ausente deixa o sync desligado e silencioso', async t => {
  const e = env(t, { sources: false });
  const f = feedFor(e);
  await f.feed.run();
  assert.equal(f.feed.status().enabled, false);
  assert.equal(f.feed.status().error, '');
  assert.deepEqual(f.logs, []);
});

test('nunca roda dois syncs ao mesmo tempo e o timer morre no close', async t => {
  const e = env(t);
  let calls = 0;
  const f = feedFor(e, { sync: (...args) => { calls++; return { changed: false, added: 0, updated: 0, removed: 0, files: 0, sources: [], skipped: {} }; } });
  const [a, b] = [f.feed.run(), f.feed.run()];
  assert.equal(a, b, 'mesmo ciclo em andamento');
  await Promise.all([a, b]);
  assert.equal(calls, 1);
  f.feed.start();
  assert.notEqual(f.feed.timer, null);
  f.feed.close();
  assert.equal(f.feed.timer, null);
  await f.feed.tick();
  assert.equal(f.feed.timer, null, 'depois de fechado não reagenda');
});

test('o estado inicial é "sincronizando" e o intervalo vem da config', async t => {
  const e = env(t);
  writeFileSync(e.sourcesFile, JSON.stringify({ version: 1, intervalMinutes: 12, sources: [{ name: 'area', path: e.vault }] }));
  const f = feedFor(e);
  assert.equal(f.feed.status().running, true);
  assert.equal(f.feed.status().lastRunAt, null);
  await f.feed.run();
  assert.equal(f.feed.status().intervalMinutes, 12);
  assert.equal(f.changes(), 1, 'status reenviado ao terminar');
});

function runtimeFor(t, e, extra = {}) {
  const capture = Object.assign(new EventEmitter(), { start() {}, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, async transcribe() { return ''; }, stop() {} };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [e.root], sourcesFile: e.sourcesFile },
    copilot: { ...config.copilot, provider: 'ollama', model: 'llama3.1:8b' } }, { capture, whisper, home: e.home, ...extra });
  t.after(() => runtime.close());
  return runtime;
}

test('runtime: status.knowledgeSync, sync inicial e rota autenticada', async t => {
  const e = env(t);
  note(e, 'a.md', '# Alfa\nTexto sobre quartzo.');
  const runtime = runtimeFor(t, e);
  assert.equal(runtime.status().knowledgeSync.enabled, true);
  assert.equal(runtime.status().knowledgeSync.running, true);
  await runtime.feed.run();
  assert.equal(runtime.status().knowledgeSync.files, 1);
  assert.ok(runtime.status().knowledgeChunks > 0);

  const { server } = createApp({ runtime, instanceId: 'x', root: new URL('..', import.meta.url).pathname });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const unauth = await fetch(`${origin}/api/knowledge/sync`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(unauth.status, 401);
  const boot = await fetch(origin, { headers: { 'x-meetly-instance': 'x' } });
  const cookie = boot.headers.get('set-cookie').split(';', 1)[0];
  await boot.body.cancel();
  note(e, 'b.md', '# Beta\nTexto sobre basalto.');
  const ok = await fetch(`${origin}/api/knowledge/sync`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.synced, true);
  assert.equal(body.added, 1);
  assert.equal(body.chunks, runtime.status().knowledgeChunks);
  assert.equal(JSON.stringify(body).includes(e.dir), false, 'resposta não vaza caminhos');
});

test('runtime sem arquivo de fontes: sem feed, status desligado e a rota recarrega a pasta', async t => {
  const e = env(t, { sources: false });
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [e.root], sourcesFile: '' } },
    { capture: Object.assign(new EventEmitter(), { start() {}, stop() {} }), whisper: { stop() {} } });
  t.after(() => runtime.close());
  assert.equal(runtime.feed, null);
  assert.deepEqual(runtime.status().knowledgeSync, { enabled: false });
  assert.deepEqual(await runtime.syncKnowledge(), { synced: false, chunks: 0 });
});

test('runtime.close limpa o timer do sync', async t => {
  const e = env(t);
  const runtime = runtimeFor(t, e);
  assert.notEqual(runtime.feed.timer, null);
  await runtime.close();
  assert.equal(runtime.feed.timer, null);
});

test('utimes do Vault: nota antiga alterada é detectada', async t => {
  const e = env(t);
  note(e, 'a.md', '# Alfa\nTexto sobre quartzo.');
  const old = new Date(Date.now() - 86400000);
  utimesSync(join(e.vault, 'a.md'), old, old);
  const f = feedFor(e);
  await f.feed.run();
  note(e, 'a.md', '# Alfa\nTexto novo sobre granito.');
  await f.feed.run();
  assert.ok(f.knowledge.search('granito').length > 0);
  assert.equal(f.knowledge.search('quartzo').length, 0);
});

test('a raiz do sync é a configurada, não a lista filtrada pelo provedor', async t => {
  const e = env(t);
  note(e, 'a.md', '# Alfa\nTexto sobre quartzo.');
  const knowledge = new KnowledgeBase([], 1400, false);
  const feed = new KnowledgeFeed({ sourcesFile: e.sourcesFile, knowledge, knowledgeRoot: e.root, home: e.home, onChange() {}, log() {} });
  t_close.push(feed);
  const result = await feed.run();
  assert.equal(result.added, 1);
  assert.equal(feed.status().error, '');
  assert.ok(existsSync(join(e.root, 'confidencial', 'vault', 'area', 'a.md')));
});

test('falha do sync aparece no status e no log em vez de ficar muda', async t => {
  const e = env(t);
  const f = feedFor(e, { sync: () => { throw new Error("EACCES: permission denied, mkdir '/Users/x/Vault'"); } });
  const result = await f.feed.run();
  const status = f.feed.status();
  assert.match(status.error, /Não consegui gravar na pasta da base/);
  assert.ok(status.lastRunAt);
  assert.equal(result.error, status.error);
  assert.equal(JSON.stringify(result).includes('/Users/'), false);
  assert.equal(f.logs.filter(l => l.level === 'error').length, 1);
  await f.feed.run();
  assert.equal(f.logs.filter(l => l.level === 'error').length, 1, 'não repete enquanto o estado não muda');
});

test('runtime com modelo não confiável grava o espelho na raiz configurada', async t => {
  const e = env(t);
  note(e, 'a.md', '# Alfa\nTexto sobre quartzo.');
  const capture = Object.assign(new EventEmitter(), { start() {}, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, async transcribe() { return ''; }, stop() {} };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [e.root], publicPaths: [], sourcesFile: e.sourcesFile },
    copilot: { ...config.copilot, provider: 'anthropic', model: 'm' } }, { capture, whisper, home: e.home });
  t.after(() => runtime.close());
  const result = await runtime.feed.run();
  assert.equal(result.added, 1);
  assert.equal(runtime.feed.status().error, '');
  assert.ok(existsSync(join(e.root, 'confidencial', 'vault', 'area', 'a.md')));
});
