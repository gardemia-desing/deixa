// Bloco 3: resposta legível na call — interruptores da reunião, preparo de assunto e regras puras da tela.
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { config } from '../src/config.js';
import { createRuntime } from '../src/runtime.js';
import { createApp } from '../src/http-app.js';
import {
  ASK_SHORTCUT_HINT, answerDoneLabel, answerPlaceholder, answerWaitLabel, briefFormView, featureView, previousAnswer, radarPlaceholders, shortcutAction,
} from '../web/meeting-ui.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const raiz = new URL('..', import.meta.url);
const ler = (caminho) => readFileSync(new URL(caminho, raiz), 'utf8');

const goodCard = JSON.stringify({ headline: 'O limite fixture é 12 eventos por segundo.', points: [] });

function fixture(t, { provider, copilot = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'deixa-call-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'facts.md'), '# Fixture\nO limite fixture é 12 eventos por segundo.');
  const capture = Object.assign(new EventEmitter(), { start() {}, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, async transcribe() { return ''; }, async restart() {}, stop() {} };
  const base = { stream: async () => ({ text: 'O limite fixture é 12 eventos por segundo. [facts.md]', usage: {} }),
    complete: async () => ({ text: goodCard }) };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [dir] },
    copilot: { ...config.copilot, provider: 'ollama', model: 'llama3.1:8b', autoAnswerDebounceMs: 1, autoAnswerCooldownMs: 0, ...copilot } },
  { capture, whisper, provider: { label: 'x', ...base, ...provider } });
  t.after(() => runtime.close());
  const events = [];
  runtime.on('event', (event, data) => events.push({ event, data }));
  return { runtime, events };
}

const remoteQuestion = (runtime) => runtime.session.addTranscript({ id: String(Math.random()), sessionId: runtime.session.id,
  speaker: 'remote', text: 'qual é o limite fixture?', at: 1, durationMs: 900 });

test('A6: Responder sozinho e Radar começam desligados e só valem para a reunião em andamento', async (t) => {
  const { runtime } = fixture(t);
  assert.deepEqual([runtime.status().config.autoAnswer, runtime.status().config.insights], [false, false]);
  await runtime.start();
  assert.equal(runtime.insights.timer, null, 'radar desligado não analisa sozinho');

  assert.deepEqual(runtime.setFeatures({ autoAnswer: true, insights: true, liveContext: false }).features, { autoAnswer: true, insights: true, liveContext: false, steering: false });
  assert.deepEqual([runtime.status().config.autoAnswer, runtime.status().config.insights], [true, true]);
  assert.notEqual(runtime.insights.timer, null, 'ligar o radar durante a reunião o inicia');
  runtime.setFeatures({ insights: false });
  assert.equal(runtime.insights.timer, null, 'desligar o radar o para');
  runtime.setFeatures({ insights: true });

  await runtime.stop();
  assert.deepEqual([runtime.status().config.autoAnswer, runtime.status().config.insights], [false, false], 'ao parar volta ao padrão desligado');
  assert.equal(runtime.setFeatures({}).features.autoAnswer, false, 'sem campos não muda nada');
});

test('A6: a resposta automática só dispara com o interruptor ligado', async (t) => {
  const off = fixture(t);
  await off.runtime.start();
  remoteQuestion(off.runtime);
  await sleep(40);
  assert.equal(off.events.some((x) => x.event === 'answer:start'), false);

  const on = fixture(t);
  await on.runtime.start();
  on.runtime.setFeatures({ autoAnswer: true });
  remoteQuestion(on.runtime);
  await sleep(60);
  const start = on.events.find((x) => x.event === 'answer:start');
  assert.equal(start?.data.trigger, 'auto');

  on.runtime.setFeatures({ autoAnswer: false });
  on.events.length = 0;
  remoteQuestion(on.runtime);
  await sleep(40);
  assert.equal(on.events.some((x) => x.event === 'answer:start'), false, 'desligar cancela o que ainda esperava o debounce');
});

async function serve(t, runtime) {
  const { server } = createApp({ runtime, instanceId: 'x', root: raiz.pathname });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const root = await fetch(origin, { headers: { 'x-meetly-instance': 'x' } });
  const headers = { cookie: root.headers.get('set-cookie').split(';', 1)[0], origin, 'content-type': 'application/json' };
  await root.body.cancel();
  const post = (path, body) => fetch(`${origin}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { origin, post };
}

test('A6: rota dos interruptores é autenticada e valida os campos', async (t) => {
  const { runtime } = fixture(t);
  const { origin, post } = await serve(t, runtime);
  const anon = await fetch(`${origin}/api/session/features`, { method: 'POST', body: '{}', headers: { origin, 'content-type': 'application/json' } });
  assert.equal(anon.status, 401);

  const ok = await post('/api/session/features', { autoAnswer: true });
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).features, { autoAnswer: true, insights: false, liveContext: true, steering: false });
  assert.equal(runtime.status().config.autoAnswer, true);

  for (const bad of [{ autoAnswer: 'sim' }, { insights: 1 }, { remote: true }, { autoAnswer: true, extra: false }]) {
    assert.equal((await post('/api/session/features', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(runtime.status().config.insights, false);
});

test('B20: preparar assunto devolve falha quando não há cartão e ocupado quando já há um em andamento', async (t) => {
  const ok = fixture(t);
  assert.deepEqual(await ok.runtime.brief('Fixture'), { prepared: true });
  assert.equal(ok.runtime.insights.briefings.length, 1);

  const down = fixture(t, { provider: { complete: async () => { throw new Error('connect ECONNREFUSED'); } } });
  await assert.rejects(down.runtime.brief('Fixture'), { status: 502, code: 'brief_failed' });
  assert.equal(down.runtime.manualBrief, false, 'a próxima tentativa não fica presa');
  assert.ok(down.events.some((x) => x.event === 'log' && x.data.scope === 'radar'), 'o motivo continua indo ao painel do radar');

  let release;
  const slow = fixture(t, { provider: { complete: () => new Promise((resolve) => { release = () => resolve({ text: goodCard }); }) } });
  const first = slow.runtime.brief('Fixture');
  await sleep(10);
  await assert.rejects(slow.runtime.brief('Outro'), { status: 409, code: 'busy' });
  release();
  assert.deepEqual(await first, { prepared: true });
});

test('B20: a rota devolve 502 com código quando o cartão não sai, e o texto digitado pode ficar', async (t) => {
  const { runtime } = fixture(t, { provider: { complete: async () => { throw new Error('x'); } } });
  const { post } = await serve(t, runtime);
  const failed = await post('/api/brief', { topic: 'Fixture' });
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { error: 'Não consegui preparar este cartão. Tente de novo.', code: 'brief_failed' });
});

test('B15: o tempo de espera aparece como "verificando na base… N s", sem fingir streaming', () => {
  assert.equal(answerWaitLabel(0), 'verificando na base…');
  assert.equal(answerWaitLabel(0.9), 'verificando na base…');
  assert.equal(answerWaitLabel(4.7), 'verificando na base… 4 s');
  assert.equal(answerWaitLabel(-3), 'verificando na base…');
});

test('tempo final da resposta em PT-BR, com vírgula e contexto', () => {
  assert.equal(answerDoneLabel(4.24), 'respondida em 4,2 s');
  assert.equal(answerDoneLabel(0), 'respondida em 0,0 s');
  assert.equal(answerDoneLabel(-1), 'respondida em 0,0 s');
});

test('A6: textos vazios dizem se a resposta automática e o radar estão ligados', () => {
  const off = { config: { autoAnswer: false, insights: false, liveContext: false } };
  const on = { config: { autoAnswer: true, insights: true, liveContext: false } };
  assert.match(answerPlaceholder(off), /Resposta automática desligada/);
  assert.match(answerPlaceholder(on), /resposta aparece aqui/);
  assert.doesNotMatch(answerPlaceholder(off), /resposta aparece aqui/);
  assert.match(ASK_SHORTCUT_HINT, /última fala/);
  assert.match(radarPlaceholders(off).briefings, /Radar desligado/);
  assert.match(radarPlaceholders(on).briefings, /preparado aqui/);
  assert.match(radarPlaceholders(off).insights, /quando o Radar está ligado/);
  assert.deepEqual(featureView(on), { autoAnswer: true, insights: true, liveContext: false, steering: false, mode: 'geral' });
  assert.deepEqual(featureView(null), { autoAnswer: false, insights: false, liveContext: false, steering: false, mode: 'geral' });
});

test('B20: formulário de assunto mostra Preparando… e a mensagem de falha só fora do pedido', () => {
  assert.deepEqual(briefFormView({ pending: true, error: 'x' }), { label: 'Preparando…', disabled: true, message: '' });
  assert.deepEqual(briefFormView({ pending: false, error: 'Não deu' }), { label: 'Preparar', disabled: false, message: 'Não deu' });
  assert.equal(briefFormView({ pending: false }).message, '');
});

test('B27: só vira "Resposta anterior" uma resposta que tinha texto', () => {
  assert.deepEqual(previousAnswer({ question: ' Você perguntou: x ', text: ' Fala isto. ' }), { question: 'Você perguntou: x', text: 'Fala isto.' });
  assert.equal(previousAnswer({ question: 'x', text: '   ' }), null);
  assert.equal(previousAnswer({ question: 'x' }), null);
});

test('B17: ⌘↵ vale no formulário de perguntas, ignora tecla repetida e não invade outro campo', () => {
  const field = { closest: () => field };
  const askForm = { contains: (node) => node === field };
  const other = { closest: () => ({}) };
  const page = { closest: () => null };
  const combo = (extra) => ({ key: 'Enter', metaKey: true, ctrlKey: false, repeat: false, ...extra });

  assert.equal(shortcutAction(combo({ target: field }), askForm), 'submit');
  assert.equal(shortcutAction(combo({ target: page }), askForm), 'submit', 'fora de qualquer campo também responde');
  assert.equal(shortcutAction(combo({ metaKey: false, ctrlKey: true, target: field }), askForm), 'submit');
  assert.equal(shortcutAction(combo({ repeat: true, target: field }), askForm), 'swallow');
  assert.equal(shortcutAction(combo({ target: other }), askForm), null, 'o campo Assunto não perde o atalho');
  assert.equal(shortcutAction({ key: 'Enter', metaKey: false, ctrlKey: false, repeat: false, target: field }, askForm), null);
  assert.equal(shortcutAction(combo({ key: 'a', target: field }), askForm), null);
});

test('A7: a resposta nunca rola sozinha para o fim; a nova começa no topo', () => {
  const app = ler('web/app.js');
  assert.doesNotMatch(app, /answer\.scrollTop\s*=\s*elements\.answer\.scrollHeight/);
  assert.match(app, /elements\.answer\.scrollTop = 0;/);
  assert.match(app, /answerWaitLabel\(/);
});

test('B8/B9: a resposta tem mais peso em janela média e o cabeçalho fixo e os tetos entram em tela estreita', () => {
  const css = ler('web/styles.css');
  assert.match(css, /@media \(max-width: 1200px\) \{[^}]*grid-template-rows: minmax\(0, 7fr\) minmax\(0, 4fr\)/);
  const narrow = css.slice(css.indexOf('@media (max-width: 900px)'), css.indexOf('@media (max-width: 600px)'));
  assert.match(narrow, /\.top \{ position: sticky; top: 0;/);
  assert.match(narrow, /\.answer \{ max-height: 40vh; max-height: 40dvh; \}/);
  assert.match(narrow, /\.radar-body \{ max-height: 40vh; max-height: 40dvh; \}/);
  assert.match(narrow, /min-height: min\(260px, 40dvh\)/);
  assert.match(css, /height: 100vh;\s*height: 100dvh;/);
});

test('A6/B8: interruptores no cabeçalho e placeholders curtos com a dica no rótulo', () => {
  const html = ler('web/index.html');
  assert.match(html, /id="toggle-auto-answer" role="switch"/);
  assert.match(html, /id="toggle-radar" role="switch"/);
  assert.match(html, /<span>Responder sozinho<\/span>/);
  assert.match(html, /placeholder="Pergunte algo…"/);
  assert.match(html, /aria-label="Perguntar ao copiloto\. Vazio responde à última fala deles\."/);
  assert.match(html, /id="brief-status"[^>]*role="status"/);
});
