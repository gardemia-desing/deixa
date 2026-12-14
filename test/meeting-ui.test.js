import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  NEW_MEETING_CONFIRM, STOP_GUARD_MS, copyText, createBridge, exportMark, ignoreToggle, isReview, nativeState,
  needsStartConfirm, unsavedEntries,
} from '../web/meeting-ui.js';
import { config } from '../src/config.js';
import { createRuntime } from '../src/runtime.js';
import { createApp } from '../src/http-app.js';

const state = (extra = {}) => ({ sessionId: 's1', phase: 'review', capturing: false, transcriptEntries: 3,
  stats: { segments: 3 }, ...extra });

test('banner de reunião encerrada só aparece em review com falas', () => {
  assert.equal(isReview(state()), true);
  assert.equal(isReview(state({ transcriptEntries: 0 })), false);
  assert.equal(isReview(state({ phase: 'capturing', capturing: true })), false);
  assert.equal(isReview(state({ phase: 'idle' })), false);
  assert.equal(isReview(null), false);
});

test('iniciar por cima de falas existentes exige confirmação; reunião vazia ou ativa não', () => {
  assert.equal(needsStartConfirm(state()), true);
  assert.equal(needsStartConfirm(state({ transcriptEntries: 0 })), false);
  assert.equal(needsStartConfirm(state({ capturing: true, phase: 'capturing' })), false);
  assert.equal(needsStartConfirm(null), false);
  assert.equal(NEW_MEETING_CONFIRM, 'Iniciar uma nova reunião apaga esta. Continuar?');
});

test('clique duplo ou logo após Parar é ignorado; depois da janela e em clique simples passa', () => {
  assert.equal(ignoreToggle({ now: 5000, stoppedAt: 4500, detail: 1 }), true);
  assert.equal(ignoreToggle({ now: 5000, stoppedAt: 5000 - STOP_GUARD_MS, detail: 1 }), false);
  assert.equal(ignoreToggle({ now: 9000, stoppedAt: 1000, detail: 2 }), true);
  assert.equal(ignoreToggle({ now: 9000, stoppedAt: -Infinity, detail: 0 }), false);
});

test('app nativo só é avisado de falas ainda não exportadas', () => {
  const live = state({ phase: 'capturing', capturing: true });
  assert.deepEqual(nativeState(live, null), { capturing: true, entries: 3 });
  assert.deepEqual(nativeState(state({ transcriptEntries: 0 }), null), { capturing: false, entries: 0 });
  const mark = exportMark(state());
  assert.deepEqual(nativeState(state(), mark), { capturing: false, entries: 0 });
  // Fala nova depois de exportar volta a contar; outra sessão também.
  assert.equal(unsavedEntries(state({ stats: { segments: 4 }, transcriptEntries: 4 }), mark), 4);
  assert.equal(unsavedEntries(state({ sessionId: 's2' }), mark), 3);
});

test('ponte nativa: envia quando existe e cai para a área de transferência quando não existe', async () => {
  const posted = [];
  const win = { webkit: { messageHandlers: { deixa: { postMessage: (m) => posted.push(m) } } } };
  const bridge = createBridge(win);
  assert.equal(bridge.available, true);
  const writes = [];
  const clipboard = { writeText: async (t) => writes.push(t) };
  await copyText('ata', { bridge, clipboard });
  assert.deepEqual(posted, [{ type: 'copy', text: 'ata' }]);
  assert.deepEqual(writes, []);

  const plain = createBridge({});
  assert.equal(plain.available, false);
  assert.equal(plain.send('state', {}), false);
  await copyText('ata', { bridge: plain, clipboard });
  assert.deepEqual(writes, ['ata']);

  const broken = createBridge({ webkit: { messageHandlers: { deixa: { postMessage() { throw new Error('x'); } } } } });
  assert.equal(broken.send('copy', { text: 'a' }), false);
});

test('status expõe a fase da reunião que o banner usa: capturing, review e idle', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'deixa-ui-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'facts.md'), '# Base\nO limite é 12 eventos por segundo.');
  const capture = Object.assign(new EventEmitter(), { start() {}, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, async transcribe() { return ''; }, stop() {} };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [dir] },
    copilot: { ...config.copilot, provider: 'ollama', model: 'llama3.1:8b' } }, { capture, whisper });
  t.after(() => runtime.close());

  assert.equal(runtime.status().phase, 'idle');
  await runtime.start();
  assert.equal(runtime.status().phase, 'capturing');
  runtime.session.addTranscript({ id: 'a', sessionId: runtime.session.id, speaker: 'remote', text: 'vamos revisar o contrato', at: 1, durationMs: 800 });
  await runtime.stop();
  const review = runtime.status();
  assert.equal(review.phase, 'review');
  assert.equal(isReview(review), true);
  assert.equal(review.transcriptEntries, 1);
  await runtime.discard();
  assert.equal(isReview(runtime.status()), false);
});

test('o módulo da interface é servido ao navegador e ao app nativo', async (t) => {
  const runtime = Object.assign(new EventEmitter(), { status: () => ({}), transcript: () => ({ transcript: [], answers: [] }),
    getInsights: () => ({ state: {}, briefings: [] }) });
  const { server } = createApp({ runtime, instanceId: 'x', root: new URL('..', import.meta.url).pathname });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const root = await fetch(origin, { headers: { 'x-meetly-instance': 'x' } });
  const cookie = root.headers.get('set-cookie').split(';', 1)[0];
  await root.body.cancel();
  const response = await fetch(`${origin}/meeting-ui.js`, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /javascript/);
  assert.match(await response.text(), /export function isReview/);
});

test('Salvar na base: rótulo por estado (normal, extraindo, salvando, salvo) e radar vazio', async () => {
  const { radarEmpty, saveBaseView, savedMessage, saveErrorMessage } = await import('../web/meeting-ui.js');
  const vazio = state({ confidentialAllowed: true, insights: { topics: [], decisions: [] }, briefings: [] });
  assert.equal(radarEmpty(vazio), true);
  assert.equal(radarEmpty(state({ insights: { decisions: [{ text: 'x' }] } })), false);
  assert.equal(radarEmpty(state({ insights: {}, briefings: [{}] })), false);
  assert.deepEqual(saveBaseView(vazio), { label: 'Salvar na base', busy: false });
  assert.deepEqual(saveBaseView(vazio, { pending: true }), { label: 'Extraindo decisões…', busy: true });
  assert.deepEqual(saveBaseView({ ...vazio, confidentialAllowed: false }, { pending: true }), { label: 'Salvando…', busy: true });
  assert.deepEqual(saveBaseView(state({ insights: { decisions: [{}] } }), { pending: true }), { label: 'Salvando…', busy: true });
  assert.deepEqual(saveBaseView(vazio, { savedSession: 's1' }), { label: 'Salvo na base ✓', busy: false });
  assert.equal(saveBaseView(vazio, { savedSession: 'antiga' }).label, 'Salvar na base', 'reunião nova volta ao normal');
  assert.equal(savedMessage({ file: 'confidencial/reunioes/2026-12-10-1430-migracao.md', extracted: true }), 'Salvo na base: reunioes/2026-12-10-1430-migracao.md');
  assert.match(savedMessage({ file: 'confidencial/reunioes/a.md', extracted: false, reason: 'provider' }), /^Salvo na base: reunioes\/a\.md · Sem modelo local/);
  assert.equal(savedMessage({ file: 'confidencial/reunioes/a.md', extracted: false, reason: 'radar' }), 'Salvo na base: reunioes/a.md');
  assert.match(saveErrorMessage({ code: 'nothing_to_save' }), /Nada para guardar/);
  assert.match(saveErrorMessage(new TypeError('Failed to fetch')), /Sem conexão/);
});

test('salvar na base conta como reunião preservada para a guarda de fechar', () => {
  const s = state();
  assert.equal(nativeState(s, null).entries, 3);
  assert.equal(nativeState(s, exportMark(s)).entries, 0);
});

test('configuração de fontes inválida e falha de sync aparecem no rodapé; toast distingue Vault fora do ar', async () => {
  const { vaultNote, reloadMessage } = await import('../web/meeting-ui.js');
  assert.equal(vaultNote({ enabled: false, error: 'Arquivo de fontes não é um JSON válido.' }), 'Fontes do Vault com erro de configuração');
  assert.equal(vaultNote({ enabled: true, lastRunAt: 1, error: 'Não consegui gravar' }, 2), 'Vault com erro — última cópia');
  assert.equal(vaultNote({ enabled: false }), '');
  assert.equal(reloadMessage({ chunks: 0, sources: [{ name: 'a', status: 'unavailable' }] }, true), 'Vault indisponível e ainda não há cópia local.');
  assert.equal(reloadMessage({ chunks: 0, sources: [{ name: 'a', status: 'ok' }] }, true), 'Ainda não encontrei arquivos .md na pasta da base.');
  assert.match(reloadMessage({ chunks: 0, error: 'Não consegui gravar na pasta da base.' }, true), /^Não consegui sincronizar o Vault/);
});
