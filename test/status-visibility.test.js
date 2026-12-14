// Bloco 2: o usuário precisa saber o que está acontecendo quando algo falha.
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { config } from '../src/config.js';
import { createRuntime, answerFailureReason } from '../src/runtime.js';
import { createApp, HttpError } from '../src/http-app.js';
import { MeetingSession, ASR_STALL_STREAK } from '../src/session.js';
import { Copilot } from '../src/copilot.js';
import { AudioCapture } from '../src/capture.js';
import { WhisperClient } from '../src/asr.js';
import { captureExitFailure, startFailure } from '../src/failures.js';
import {
  OFFLINE_MESSAGE, TOAST_MAX, TOAST_TTL_MS, addToast, answerOutcome, asrStalledAlert, connectionAlert, errorMessage,
  ageLabel, footerLine, kbEmptyView, reloadMessage, vaultNote, pruneToasts, statusLine, toggleView,
} from '../web/meeting-ui.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const segment = { samples: new Int16Array(160), startedAt: 10, durationMs: 10 };
const coded = (code, message) => Object.assign(new Error(message), { code });

function fixture(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'deixa-status-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'facts.md'), '# Fixture\nO limite fixture é 12 eventos por segundo.');
  const capture = Object.assign(new EventEmitter(), { starts: 0, start() { this.starts++; }, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, async transcribe() { return 'fixture'; },
    async restart() { return { started: true }; }, stop() {} };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [dir] },
    copilot: { ...config.copilot, provider: 'ollama', model: 'llama3.1:8b' } }, { capture, whisper, ...extra });
  t.after(() => runtime.close());
  const events = [];
  runtime.on('event', (event, data) => events.push({ event, data }));
  return { runtime, capture, whisper, events, dir };
}

test('A2: modelo fora do ar mantém o trecho literal mas marca a resposta como degradada', async () => {
  const snippets = [{ source: 'facts.md', text: 'O limite fixture é 12 eventos por segundo.' }];
  const kb = { search: () => snippets };
  const failing = new Copilot({ kbSnippets: 3, transcriptWindow: 5 }, kb, { provider: { stream: async () => { throw new Error('connect ECONNREFUSED'); } } });
  const degraded = await failing.answer({ question: 'limite?', transcript: [], snippets }, () => {});
  assert.equal(degraded.degraded, 'provider');
  assert.match(degraded.text, /^Trecho da base:/);
  assert.equal(degraded.coverage, 'extractive');

  const working = new Copilot({ kbSnippets: 3, transcriptWindow: 5 }, kb, { provider: { stream: async () => ({ text: 'O limite fixture é 12 eventos por segundo. [facts.md]', usage: {} }) } });
  assert.equal((await working.answer({ question: 'limite?', transcript: [], snippets }, () => {})).degraded, undefined);

  const empty = await failing.answer({ question: 'sem base', transcript: [], snippets: [] }, () => {});
  assert.equal(empty.coverage, 'none', 'sem base continua sem base');
  assert.equal(empty.degraded, undefined);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(failing.answer({ question: 'x', transcript: [], snippets }, () => {}, controller.signal));
});

test('A2: answer:end leva degraded; resposta saudável não leva', async (t) => {
  const f = fixture(t, { provider: { label: 'x', stream: async () => { throw new Error('modelo ausente'); } } });
  await f.runtime.ask('limite fixture');
  await tick(); await tick();
  const end = f.events.find(x => x.event === 'answer:end').data;
  assert.equal(end.degraded, 'provider');
  assert.equal(end.aborted, undefined);
  assert.match(f.runtime.transcript().answers[0].text, /Trecho da base/);
});

test('B16: timeout, cancelamento e erro têm motivos distintos', async (t) => {
  const timeout = AbortSignal.timeout(1);
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(answerFailureReason(timeout.reason, timeout), 'timeout');
  const user = new AbortController();
  user.abort();
  assert.equal(answerFailureReason(user.signal.reason, user.signal), 'cancelled');
  assert.equal(answerFailureReason(new Error('boom'), new AbortController().signal), 'error');

  let sentSignal;
  const f = fixture(t, { provider: { label: 'x', stream: async (_p, _d, signal) => { sentSignal ??= signal; await new Promise(() => {}); } } });
  await f.runtime.ask('limite fixture');
  await tick();
  await f.runtime.ask('outra pergunta fixture');
  await tick(); await tick();
  const ends = f.events.filter(x => x.event === 'answer:end');
  assert.equal(ends.length, 1, 'a primeira foi trocada pela segunda');
  assert.deepEqual([ends[0].data.aborted, ends[0].data.reason], [true, 'cancelled']);
  assert.equal(sentSignal.aborted, true);
});

test('A3: saída 4/7 do helper vira aviso de permissão com o painel dos Ajustes', async (t) => {
  assert.equal(captureExitFailure(4).pane, 'screen');
  assert.equal(captureExitFailure(7).pane, 'microphone');
  assert.match(captureExitFailure(4).message, /Gravação de Tela/);
  assert.match(captureExitFailure(7).message, /Microfone/);
  for (const code of [4, 7]) assert.match(captureExitFailure(code).message, /Depois de liberar, reabra a Deixa\./);
  assert.equal(captureExitFailure(6).pane, undefined);

  for (const [code, pane] of [[4, 'screen'], [7, 'microphone']]) {
    const f = fixture(t);
    await f.runtime.start();
    f.capture.emit('exit', code, 'sem permissão');
    await tick();
    const alert = f.events.find(x => x.event === 'alert').data;
    assert.equal(alert.id, 'capture');
    assert.equal(alert.pane, pane);
    assert.equal(f.runtime.status().capturing, false, 'a captura é encerrada');
  }

  const generic = fixture(t);
  await generic.runtime.start();
  generic.capture.emit('exit', 1, 'falha ao iniciar captura: x');
  const alert = generic.events.find(x => x.event === 'alert').data;
  assert.equal(alert.pane, undefined);
  assert.match(alert.message, /A captura de áudio parou/);
  assert.doesNotMatch(alert.message, /\/|brew/);

  const idle = fixture(t);
  idle.capture.emit('exit', 4);
  assert.equal(idle.events.some(x => x.event === 'alert'), false, 'sem captura ativa não há aviso');
});

test('A3: o helper guarda a última linha do stderr e a entrega com o código de saída', () => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
  const capture = new AudioCapture({ binary: '/fake', system: true, mic: true }, { spawnProcess: () => child, fileExists: () => true });
  const exits = [];
  capture.on('exit', (code, last) => exits.push([code, last]));
  capture.start();
  child.stderr.emit('data', Buffer.from('aviso\nsem permissão de Microfone\n'));
  assert.equal(capture.lastLog, 'sem permissão de Microfone');
  child.emit('exit', 7);
  assert.deepEqual(exits, [[7, 'sem permissão de Microfone']]);
  assert.throws(() => new AudioCapture({ binary: '/fake' }, { fileExists: () => false }).start(), { code: 'capture_missing' });
});

test('B23: falhas ao iniciar viram mensagem do app, sem caminho nem brew', async (t) => {
  for (const code of ['model_missing', 'binary_missing', 'capture_missing', 'timeout', 'asr_exited', 'spawn_failed', 'autostart_off']) {
    const failure = startFailure(coded(code, 'whisper-server ausente em /opt/x (brew install whisper-cpp)'));
    assert.equal(failure.code, code);
    assert.doesNotMatch(failure.message, /\/|brew|make |MEETLY_/);
  }
  assert.match(startFailure(coded('model_missing', 'x')).message, /modelo/i);
  assert.match(startFailure(coded('capture_missing', 'x')).message, /captura/);
  assert.match(startFailure(coded('timeout', 'x')).message, /demorou/);
  assert.match(startFailure(coded('asr_exited', 'x')).message, /porta/);
  assert.equal(startFailure(new Error('qualquer coisa em /Users/x')).code, 'start_failed');

  const f = fixture(t);
  f.whisper.ensureRunning = async () => { throw coded('model_missing', 'modelo whisper ausente em /Users/x/model.bin (rode "make model")'); };
  await assert.rejects(f.runtime.start(), (error) => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, 503);
    assert.equal(error.code, 'model_missing');
    assert.doesNotMatch(error.message, /\/Users|make model/);
    return true;
  });
  assert.equal(f.runtime.status().capturing, false);
});

test('B12: cancelar durante a preparação não é erro de início', async (t) => {
  const f = fixture(t);
  let release;
  f.whisper.ensureRunning = () => new Promise(resolve => { release = resolve; });
  const start = f.runtime.start();
  await tick();
  assert.equal(f.runtime.status().phase, 'preparing');
  await f.runtime.stop();
  release({ started: true });
  await assert.rejects(start, (error) => error.status === 409 && error.code === 'cancelled');
});

test('B22: três falhas seguidas de transcrição marcam a transcrição como parada; um sucesso zera', async () => {
  const session = new MeetingSession();
  session.begin(); session.activate();
  const fail = async () => { throw new Error('whisper caiu'); };
  for (let index = 0; index < ASR_STALL_STREAK - 1; index += 1) session.enqueue('remote', segment, fail);
  await tick(); await tick(); await tick(); await tick();
  assert.equal(session.asrStreak, ASR_STALL_STREAK - 1);
  assert.equal(session.asrStalled, false);
  session.enqueue('remote', segment, fail);
  await tick(); await tick(); await tick();
  assert.equal(session.asrStalled, true);
  session.enqueue('me', segment, async () => '');
  await tick(); await tick();
  assert.equal(session.asrStreak, 0, 'texto vazio também prova que o serviço responde');
  assert.equal(session.stats.asrErrors, ASR_STALL_STREAK);
  session.begin();
  assert.equal(session.asrStreak, 0);
  session.stop();
});

test('B22: status expõe asrStalled e reiniciar a transcrição zera a sequência sem apagar as falas', async (t) => {
  const f = fixture(t);
  await assert.rejects(f.runtime.restartAsr(), (error) => error.status === 409);
  await f.runtime.start();
  f.runtime.session.addTranscript({ id: 'a', sessionId: f.runtime.session.id, speaker: 'remote', text: 'vamos revisar o contrato', at: 1, durationMs: 800 });
  f.runtime.session.asrStreak = ASR_STALL_STREAK;
  assert.equal(f.runtime.status().asrStalled, true);
  const restarts = [];
  f.whisper.restart = async (options) => { restarts.push(options); return { started: true }; };
  assert.deepEqual(await f.runtime.restartAsr(), { restarted: true });
  assert.equal(restarts.length, 1);
  assert.equal(f.runtime.status().asrStalled, false);
  assert.equal(f.runtime.status().capturing, true);
  assert.equal(f.runtime.status().transcriptEntries, 1);

  f.whisper.restart = async () => { throw coded('binary_missing', 'whisper-server ausente em /x (brew install whisper-cpp)'); };
  await assert.rejects(f.runtime.restartAsr(), (error) => error.status === 503 && !/brew|\/x/.test(error.message));
});

test('B22: WhisperClient.restart mata o servidor próprio, espera sair e sobe de novo', async () => {
  const child = Object.assign(new EventEmitter(), { exitCode: null, killed: false, kill() { this.killed = true; setImmediate(() => this.emit('exit')); } });
  const client = new WhisperClient({ url: 'http://127.0.0.1:8178', autostart: true }, { fetchImpl: async () => ({ status: 200, body: { cancel: async () => {} } }) });
  client.child = child;
  const result = await client.restart();
  assert.equal(child.killed, true);
  assert.equal(client.child, null);
  assert.deepEqual(result, { started: false });
});

test('B21: erro do radar chega com a mensagem própria e o escopo radar', async (t) => {
  const f = fixture(t, { provider: { label: 'x', stream: async () => ({ text: '', usage: {} }), complete: async () => { throw new Error('fora do ar'); } } });
  // Assunto que existe na base: sem base o cartao sai "Sem base" sem chamar o modelo (0.2.7).
  await assert.rejects(f.runtime.brief('limite de eventos'), { code: 'brief_failed' }); // o cliente também recebe a falha (bloco 3)
  const log = f.events.find(x => x.event === 'log').data;
  assert.equal(log.scope, 'radar');
  assert.match(log.message, /^Não consegui preparar este cartão \(limite de eventos\)\./);
  f.runtime.insights.emit('error', new Error('Análise indisponível.'));
  const analysis = f.events.filter(x => x.event === 'log').at(-1).data;
  assert.equal(analysis.message, 'Análise indisponível.');
  assert.equal(analysis.scope, 'radar');
});

test('API: reiniciar transcrição é rota autenticada e erros levam o código', async (t) => {
  const runtime = Object.assign(new EventEmitter(), { restarts: 0, status: () => ({}), transcript: () => ({ transcript: [], answers: [] }),
    getInsights: () => ({ state: {}, briefings: [] }), async restartAsr() { this.restarts++; return { restarted: true }; },
    async start() { throw new HttpError(503, 'Não foi possível iniciar.', 'timeout'); } });
  const { server } = createApp({ runtime, instanceId: 'x', root: new URL('..', import.meta.url).pathname });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const root = await fetch(origin, { headers: { 'x-meetly-instance': 'x' } });
  const headers = { cookie: root.headers.get('set-cookie').split(';', 1)[0], origin, 'content-type': 'application/json' };
  await root.body.cancel();
  assert.equal((await fetch(`${origin}/api/asr/restart`, { method: 'POST', body: '{}', headers: { origin, 'content-type': 'application/json' } })).status, 401);
  const ok = await fetch(`${origin}/api/asr/restart`, { method: 'POST', headers, body: '{}' });
  assert.equal(ok.status, 200);
  assert.equal(runtime.restarts, 1);
  const failed = await fetch(`${origin}/api/start`, { method: 'POST', headers, body: '{}' });
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: 'Não foi possível iniciar.', code: 'timeout' });
});

test('B19: mensagens passageiras não empilham duplicata, têm teto e vencem sozinhas', () => {
  let list = addToast([], { level: 'info', text: 'Copiado.' }, 1000);
  list = addToast(list, { level: 'info', text: 'Copiado.' }, 2000);
  assert.equal(list.length, 1);
  assert.equal(list[0].until, 2000 + TOAST_TTL_MS, 'repetir renova o prazo');
  for (const text of ['a', 'b', 'c', 'd']) list = addToast(list, { level: 'error', text }, 3000);
  assert.equal(list.length, TOAST_MAX);
  assert.deepEqual(list.map(item => item.text), ['b', 'c', 'd']);
  assert.deepEqual(pruneToasts(list, 3000 + TOAST_TTL_MS - 1).length, 3);
  assert.deepEqual(pruneToasts(list, 3000 + TOAST_TTL_MS), []);
  assert.equal(addToast([], { level: 'warn?', text: 'x' }, 0)[0].level, 'info');
});

test('B19: falha de rede vira "Sem conexão com a Deixa local"; erros do servidor mantêm o texto', () => {
  assert.equal(errorMessage(new TypeError('Failed to fetch')), OFFLINE_MESSAGE);
  assert.match(OFFLINE_MESSAGE, /^Sem conexão com a Deixa local/);
  assert.equal(errorMessage(new Error('Informe o assunto.')), 'Informe o assunto.');
  assert.match(errorMessage(undefined), /Tente de novo/);
});

test('B18: conexão do SSE diferencia reconectando de encerrada', () => {
  assert.equal(connectionAlert(0, 2), 'Reconectando à Deixa local…');
  assert.equal(connectionAlert(1, 2), 'Reconectando à Deixa local…');
  assert.match(connectionAlert(2, 2), /Recarregue a janela/);
});

test('B12: botão principal e status seguem a fase', () => {
  assert.deepEqual(toggleView({ phase: 'preparing', capturing: false }), { label: 'Preparando…', disabled: true, active: false, cancel: true });
  assert.deepEqual(toggleView({ phase: 'capturing', capturing: true }), { label: 'Parar captura', disabled: false, active: true, cancel: false });
  assert.deepEqual(toggleView({ phase: 'review', capturing: false }), { label: 'Iniciar captura', disabled: false, active: false, cancel: false });
  assert.equal(toggleView(null).label, 'Iniciar captura');
  const stats = { segments: 2, answers: 1, asrErrors: 0 };
  assert.match(statusLine({ phase: 'preparing', capturing: false, stats }), /^preparando a transcrição local…/);
  assert.match(statusLine({ phase: 'capturing', capturing: true, asrPending: 2, answering: true, stats }), /^capturando · 2 na fila · respondendo · 2 falas · 1 resposta$/);
});

test('B22: contador diz "falhas de transcrição", nunca ASR; aviso só com captura ativa e parada', () => {
  assert.match(statusLine({ capturing: true, stats: { asrErrors: 3 } }), /3 falhas de transcrição/);
  assert.match(statusLine({ capturing: true, stats: { asrErrors: 1 } }), /1 falha de transcrição/);
  assert.doesNotMatch(statusLine({ capturing: true, stats: { asrErrors: 3 } }), /ASR/);
  assert.match(asrStalledAlert({ capturing: true, asrStalled: true }), /^A transcrição parou/);
  assert.equal(asrStalledAlert({ capturing: false, asrStalled: true }), null);
  assert.equal(asrStalledAlert({ capturing: true, asrStalled: false }), null);
});

test('B25: rodapé sem jargão e cartão de base vazia só com zero trechos', () => {
  const state = { knowledgeChunks: 12, stats: {}, config: { provider: 'ollama', model: 'llama3.1:8b', effort: 'high', fast: true, language: 'auto' } };
  assert.equal(footerLine(state), 'Modelo local llama3.1:8b · 12 trechos na base · transcrição local');
  assert.doesNotMatch(footerLine(state), /effort|fast|asr|tok|cache/i);
  assert.match(footerLine({ ...state, knowledgeChunks: 1 }), /1 trecho na base/);
  assert.match(footerLine({ ...state, knowledgeChunks: 0 }), /base vazia/);
  assert.match(footerLine({ ...state, stats: { echoSuppressed: 2 } }), /2 eco\(s\)/);
  assert.match(footerLine({ ...state, config: { provider: 'openai', model: 'm' } }), /^Modelo openai:m/);

  assert.equal(kbEmptyView(state), null);
  assert.equal(kbEmptyView(null), null);
  const empty = kbEmptyView({ ...state, knowledgeChunks: 0 }, { native: true });
  assert.equal(empty.title, 'Sua base está vazia');
  assert.match(empty.text, /Application Support\/Meetly\/knowledge/);
  assert.match(kbEmptyView({ ...state, knowledgeChunks: 0 }).text, /knowledge\//);
});

test('A2/B16: desfecho da resposta distingue degradada, tempo esgotado, cancelada e erro', () => {
  assert.deepEqual(answerOutcome({ sources: ['a'] }), { tone: 'ok', meta: null, message: null, retry: false });
  const degraded = answerOutcome({ degraded: 'provider' });
  assert.equal(degraded.tone, 'warn');
  assert.equal(degraded.message, 'Modelo indisponível — mostrando o trecho literal da base.');
  assert.equal(degraded.retry, true);
  assert.doesNotMatch(degraded.message, /Sem base/);
  const timeout = answerOutcome({ aborted: true, reason: 'timeout' });
  assert.equal(timeout.message, 'A resposta demorou mais de 30 s.');
  assert.equal(timeout.retry, true);
  assert.notEqual(timeout.meta, 'cancelado');
  assert.deepEqual(answerOutcome({ aborted: true, reason: 'cancelled' }), { tone: 'muted', meta: 'cancelado', message: null, retry: false });
  assert.deepEqual(answerOutcome({ aborted: true }), { tone: 'muted', meta: 'cancelado', message: null, retry: false });
  assert.equal(answerOutcome({ aborted: true, reason: 'error' }).retry, true);
});

test('app.js só usa ids que existem no index.html; regiões de mensagem têm o papel certo', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
  const ids = [...app.matchAll(/getElementById\('([^']+)'\)/g)].map(match => match[1]);
  assert.ok(ids.length > 20);
  for (const id of ids) assert.match(html, new RegExp(`id="${id}"`), `falta #${id}`);
  assert.match(html, /id="toasts-info" role="status"/);
  assert.match(html, /id="toasts-error" role="alert"/);
  assert.doesNotMatch(html, /log-line/);
  assert.doesNotMatch(app, /innerHTML/);
});

test('rodapé: idade do Vault em português, indisponível e desligado', () => {
  assert.equal(ageLabel(20000), 'agora');
  assert.equal(ageLabel(60000), 'há 1 min');
  assert.equal(ageLabel(5 * 60000), 'há 5 min');
  assert.equal(ageLabel(60 * 60000), 'há 1 hora');
  assert.equal(ageLabel(3 * 3600000), 'há 3 horas');
  assert.equal(ageLabel(24 * 3600000), 'há 1 dia');
  assert.equal(ageLabel(3 * 86400000), 'há 3 dias');
  const now = 1_000_000_000;
  const sync = { enabled: true, lastRunAt: now - 3 * 60000, sources: [{ name: 'a', status: 'ok', files: 4 }] };
  assert.equal(vaultNote(sync, now), 'Vault atualizado há 3 min');
  assert.equal(vaultNote({ ...sync, sources: [{ name: 'a', status: 'unavailable', files: 4 }] }, now), 'Vault indisponível — última cópia');
  assert.equal(vaultNote({ ...sync, enabled: false }, now), '');
  assert.equal(vaultNote({ ...sync, lastRunAt: null }, now), '');
  assert.equal(vaultNote(undefined, now), '');
  const state = { knowledgeChunks: 12, config: { provider: 'ollama', model: 'm' }, knowledgeSync: sync };
  assert.equal(footerLine(state, now), 'Modelo local m · 12 trechos na base · Vault atualizado há 3 min · transcrição local');
  assert.equal(footerLine({ ...state, knowledgeSync: { enabled: false } }, now), 'Modelo local m · 12 trechos na base · transcrição local');
});

test('cartão de base vazia diz "Sincronizando o Vault…" enquanto o sync roda', () => {
  const state = { knowledgeChunks: 0, knowledgeSync: { enabled: true, running: true } };
  assert.equal(kbEmptyView(state).text, 'Sincronizando o Vault…');
  assert.match(kbEmptyView({ ...state, knowledgeSync: { enabled: true, running: false } }).text, /Coloque arquivos/);
  assert.match(kbEmptyView({ knowledgeChunks: 0 }).text, /Coloque arquivos/);
});

test('toast de "Recarregar base" com e sem sincronização', () => {
  assert.equal(reloadMessage({ chunks: 1 }, false), 'Base recarregada: 1 trecho.');
  assert.equal(reloadMessage({ chunks: 0 }, true), 'Ainda não encontrei arquivos .md na pasta da base.');
  assert.equal(reloadMessage({ synced: true, chunks: 9, sources: [{ status: 'ok' }] }, true), 'Base sincronizada: 9 trechos.');
  assert.equal(reloadMessage({ synced: true, chunks: 9, sources: [{ status: 'unavailable' }] }, true), 'Vault indisponível — usando a última cópia (9 trechos).');
  assert.equal(reloadMessage({ synced: false, chunks: 3 }, true), 'Base recarregada: 3 trechos.');
});
