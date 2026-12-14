import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/http-app.js';
import {
  CONTEXT_KEEP, CONTEXT_OFF_TEXT, CONTEXT_SWITCH_HINT, CONTEXT_WAITING_TEXT, contextItemView, contextMoreLabel, contextSectionView, featureView,
  mergeContextItems, sourceLabel,
} from '../web/meeting-ui.js';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const item = (n, extra = {}) => ({ id: `i${n}`, source: 'produto/streaming.md', heading: `Tema ${n}`, snippet: 'texto', confidential: false, matched: ['streaming', 'eventos'], ...extra });

test('sourceLabel mostra só o último segmento, sem extensão', () => {
  assert.equal(sourceLabel('produto/streaming.md'), 'streaming');
  assert.equal(sourceLabel('confidencial\\reunioes\\2026-12-10.md'), '2026-12-10');
  assert.equal(sourceLabel('nota.TXT'), 'nota');
  assert.equal(sourceLabel(''), '');
});

test('itens novos entram no topo, sem duplicar, e só os 6 mais recentes ficam', () => {
  let list = [];
  for (let n = 1; n <= 8; n++) list = mergeContextItems(list, [item(n)]);
  assert.equal(list.length, CONTEXT_KEEP);
  assert.deepEqual(list.map(x => x.id), ['i8', 'i7', 'i6', 'i5', 'i4', 'i3']);
  list = mergeContextItems(list, [item(5)]);
  assert.deepEqual(list.map(x => x.id).slice(0, 3), ['i5', 'i8', 'i7']);
  assert.equal(list.length, CONTEXT_KEEP);
  assert.deepEqual(mergeContextItems(list, [{ heading: 'sem id' }, null]), list);
});

test('item de contexto: título, fonte curta, selo, "porque ouvi" e pergunta pronta', () => {
  const view = contextItemView(item(1, { confidential: true, heading: 'Limite de eventos?' }));
  assert.equal(view.title, 'Limite de eventos?');
  assert.equal(view.source, 'streaming');
  assert.equal(view.confidential, true);
  assert.equal(view.why, 'porque ouvi: streaming, eventos');
  assert.equal(view.question, 'Limite de eventos?', 'não duplica o ponto de interrogação');
  assert.equal(contextItemView(item(2, { matched: [] })).why, '');
  assert.equal(contextItemView(item(3, { heading: '' })).title, 'streaming');
  assert.equal(contextItemView(item(4)).question, 'Tema 4?');
});

test('estados da seção: desligado, base vazia, aguardando e com itens', () => {
  const on = { config: { liveContext: true }, knowledgeChunks: 5 };
  assert.deepEqual(contextSectionView({ config: { liveContext: false }, knowledgeChunks: 5 }, 0), { mode: 'off', text: CONTEXT_OFF_TEXT });
  assert.deepEqual(contextSectionView(null, 0), { mode: 'off', text: CONTEXT_OFF_TEXT });
  const empty = contextSectionView({ config: { liveContext: true }, knowledgeChunks: 0 }, 0);
  assert.equal(empty.mode, 'empty');
  assert.match(empty.text, /Sua base está vazia/);
  assert.deepEqual(contextSectionView(on, 0), { mode: 'waiting', text: CONTEXT_WAITING_TEXT });
  assert.deepEqual(contextSectionView(on, 2), { mode: 'items', text: '' });
  assert.match(CONTEXT_OFF_TEXT, /^Contexto desligado\. Ligue no topo/);
  assert.match(CONTEXT_WAITING_TEXT, /trecho surge aqui/);
});

test('"ver mais (N)" só quando passa de 3 e alterna para "ver menos"', () => {
  assert.equal(contextMoreLabel(3, false), '');
  assert.equal(contextMoreLabel(5, false), 'ver mais (2)');
  assert.equal(contextMoreLabel(6, true), 'ver menos');
  assert.equal(contextMoreLabel(0, false), '');
});

test('interruptor Contexto no status e no cabeçalho, ao lado do Radar com a mesma estrutura', () => {
  assert.equal(featureView({ config: { liveContext: true } }).liveContext, true);
  const html = read('web/index.html');
  const radar = html.indexOf('id="toggle-radar"');
  const context = html.indexOf('id="toggle-context"');
  assert.ok(radar > 0 && context > radar && context - radar < 400);
  assert.match(html, /<input type="checkbox" id="toggle-context" role="switch" \/><span>Contexto<\/span>/);
  assert.ok(html.includes(`title="${CONTEXT_SWITCH_HINT}"`));
});

test('"Contexto agora" fica no topo do corpo do Radar, antes de "Cartões de assunto"', () => {
  const html = read('web/index.html');
  const body = html.slice(html.indexOf('id="radar-body"'));
  assert.ok(body.indexOf('id="context-section"') > 0);
  assert.ok(body.indexOf('id="context-section"') < body.indexOf('Cartões de assunto</h3>'));
  assert.match(body, /<h3 id="context-title">Contexto agora<\/h3>/);
  const app = read('web/app.js');
  assert.match(app, /addEventListener\('context'/);
  assert.match(app, /aria-expanded/);
  assert.match(app, /setSelectionRange/, 'Perguntar só preenche e foca; não envia');
  assert.doesNotMatch(app.slice(app.indexOf('ask.addEventListener'), app.indexOf('foot.append')), /post\(|submit|requestSubmit/);
  const css = read('web/styles.css');
  assert.match(css, /\.ctx-item\b/);
  assert.doesNotMatch(css.slice(css.indexOf('/* Contexto agora')), /#[0-9a-fA-F]{3,8}\b/, 'só tokens do DESIGN.md');
});

test('rota de interruptores aceita liveContext e continua recusando campo desconhecido', async t => {
  const runtime = new EventEmitter();
  const received = [];
  Object.assign(runtime, { status: () => ({}), transcript: () => ({ transcript: [], answers: [] }), getInsights: () => ({ state: {}, briefings: [] }),
    setFeatures(payload) { received.push(payload); return { features: payload }; } });
  const { server } = createApp({ runtime, instanceId: 'fx', root: new URL('..', import.meta.url).pathname });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const boot = await fetch(origin, { headers: { 'x-meetly-instance': 'fx' } });
  const cookie = boot.headers.get('set-cookie').split(';', 1)[0];
  await boot.body.cancel();
  const post = body => fetch(`${origin}/api/session/features`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ liveContext: false })).status, 200);
  assert.deepEqual(received, [{ liveContext: false }]);
  assert.equal((await post({ liveContext: 'sim' })).status, 400);
  assert.equal((await post({ outro: true })).status, 400);
  const noCookie = await fetch(`${origin}/api/session/features`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(noCookie.status, 401);
});
