import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { config } from '../src/config.js';
import { createApp } from '../src/http-app.js';
import { buildMeetingNote, meetingNoteFilename, slugify } from '../src/minutes.js';
import { createRuntime } from '../src/runtime.js';

const AT = new Date(2026, 11, 10, 14, 30).getTime();
const FALA_DECISAO = 'Decidimos migrar o cluster em janeiro.';
const FALA_PRIVADA = 'O diretor Fulano ganha um salário absurdo e ninguém deve saber.';

function setup(t, { provider, trusted = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'meetly-save-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const fake = provider ?? { label: 'fake', stream: async () => ({ text: '', usage: {} }), async complete(prompt) {
    calls.push(prompt);
    return { text: JSON.stringify({ topics: [{ label: 'cluster' }], decisions: [FALA_DECISAO] }), usage: {} };
  } };
  const capture = Object.assign(new EventEmitter(), { start() {}, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, async transcribe() { return ''; }, stop() {} };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [root], sourcesFile: '' },
    copilot: { ...config.copilot, provider: trusted ? 'ollama' : 'anthropic', model: 'm' } }, { capture, whisper, provider: fake });
  t.after(() => runtime.close());
  return { runtime, root, calls };
}

/** Reunião encerrada (fase review) com falas fixas, sem tocar em captura nem rede. */
async function meeting(runtime, lines = [FALA_DECISAO, FALA_PRIVADA]) {
  const { session } = runtime;
  session.begin();
  session.activate();
  lines.forEach((text, i) => session.addTranscript({ id: `seg-${i}`, sessionId: session.id, speaker: 'remote', text, at: AT + i * 1000, durationMs: 900 }));
  await runtime.stop();
  assert.equal(session.phase, 'review');
  return session.id;
}

const notes = (root) => readdirSync(join(root, 'confidencial', 'reunioes')).filter(name => !name.startsWith('.'));
const read = (root, file) => readFileSync(join(root, file), 'utf8');

test('buildMeetingNote: seções buscáveis, só as não vazias, sem transcrição nem ids', () => {
  const { markdown, sections, redacted } = buildMeetingNote({ at: AT,
    state: { topics: [{ label: 'Migração de dados', mentions: 3 }, { label: 'Custos', mentions: 1 }],
      decisions: [{ text: 'Migrar em janeiro.', key: 'k1', evidence: [{ chunkId: 'segment:abc', quote: 'x' }] }],
      commitments: [{ text: 'Enviar proposta.', owner: 'eu', due: 'sexta' }], openQuestions: [], risks: [], actions: [] },
    answers: [{ id: 'resp-1', question: 'Qual o prazo?', text: '\nPrazo é janeiro [guia.md]\nSegunda linha', sources: ['guia.md'] }],
    briefings: [{ topic: 'CDC', headline: 'Captura de mudanças', grounded: true, key: 'cdc', points: ['p'] },
      { topic: 'Sem fonte', headline: 'Sem base para sustentar este assunto.', grounded: false }] });
  assert.match(markdown, /^# Reunião 2026-12-10 14:30 — Migração de dados\n/);
  for (const titulo of ['## Decisões', '## Compromissos', '## Assuntos discutidos', '## Respostas do copiloto', '## Cartões de assunto']) assert.ok(markdown.includes(titulo), titulo);
  for (const vazio of ['## Em aberto', '## Riscos e objeções', '## Ações']) assert.equal(markdown.includes(vazio), false, vazio);
  assert.ok(markdown.includes('- Enviar proposta. _(dono: eu · prazo: sexta)_'));
  assert.ok(markdown.includes('- Prazo é janeiro'));
  assert.equal(markdown.includes('Qual o prazo?'), false, 'a pergunta (fala) nunca entra na nota');
  assert.equal(markdown.includes('guia.md'), false, 'sem marcas de arquivo');
  assert.equal(markdown.includes('Segunda linha'), false, 'só a primeira linha da resposta');
  assert.equal(markdown.includes('Sem fonte'), false, 'cartão sem base não vira conhecimento');
  for (const interno of ['segment:abc', 'resp-1', 'k1', 'evidence']) assert.equal(markdown.includes(interno), false, interno);
  assert.equal(sections, 5);
  assert.equal(redacted, 0);
});

test('buildMeetingNote: sem conteúdo não há seção; linha com credencial é descartada', () => {
  assert.equal(buildMeetingNote({ at: AT }).sections, 0);
  const segredo = buildMeetingNote({ at: AT, state: { decisions: [{ text: 'Usar a senha: Abcdef123456 no deploy.' }, { text: 'Revisar o deploy.' }] } });
  assert.equal(segredo.redacted, 1);
  assert.ok(segredo.markdown.includes('Revisar o deploy.'));
  assert.equal(segredo.markdown.includes('Abcdef123456'), false);
});

test('nome do arquivo: data, hora e slug ASCII de até 40 caracteres', () => {
  assert.equal(meetingNoteFilename(AT, { topics: [{ label: 'Migração de Dados — Fase 2', mentions: 1 }] }), '2026-12-10-1430-migracao-de-dados-fase-2.md');
  assert.equal(meetingNoteFilename(AT, {}), '2026-12-10-1430-sem-assunto.md');
  assert.ok(slugify('a'.repeat(80)).length <= 40);
  assert.equal(slugify('  ¡¿?! '), 'sem-assunto');
});

test('save-meeting recusa fora de review, reunião trocada e reunião sem falas (409 com code)', async (t) => {
  const { runtime } = setup(t);
  await assert.rejects(runtime.saveMeeting(runtime.session.id), { status: 409, code: 'not_review' });
  const id = await meeting(runtime);
  await assert.rejects(runtime.saveMeeting('outra'), { status: 409, code: 'session_changed' });
  assert.ok(id);
  runtime.session.transcript = [];
  await assert.rejects(runtime.saveMeeting(id), { status: 409, code: 'empty_meeting' });
});

test('nota salva: sem transcrição, em confidencial/reunioes, 0600/0700, e achável na busca', async (t) => {
  const { runtime, root, calls } = setup(t);
  const id = await meeting(runtime);
  const result = await runtime.saveMeeting(id);
  assert.equal(result.extracted, true);
  assert.ok(calls.length >= 1, 'extraiu com o provedor local');
  assert.match(result.file, /^confidencial\/reunioes\/2026-12-10-1430-cluster\.md$/);
  const note = read(root, result.file);
  assert.ok(note.includes(FALA_DECISAO), 'a decisão extraída entra');
  // Invariante de privacidade: fala que o Radar não registrou nunca chega à nota.
  assert.equal(note.includes(FALA_PRIVADA), false);
  assert.equal(note.includes('salário'), false);
  assert.equal(/\b(eu|eles|remote|me):/.test(note), false, 'sem prefixo de falante');
  assert.equal(statSync(join(root, result.file)).mode & 0o777, 0o600);
  assert.equal(statSync(join(root, 'confidencial', 'reunioes')).mode & 0o777, 0o700);
  assert.equal(statSync(join(root, 'confidencial')).mode & 0o777, 0o700);
  assert.ok(result.chunks > 0);
  assert.ok(runtime.knowledge.search('migrar cluster janeiro').some(hit => hit.source.endsWith('cluster.md')));
  assert.equal(runtime.status().knowledgeChunks, result.chunks);
});

test('nota nunca contém nenhuma fala da transcrição que o Radar não tenha registrado (provedor fiel ao contrato)', async (t) => {
  const { runtime, root } = setup(t, { trusted: false });
  const id = await meeting(runtime, ['Primeira fala qualquer do cliente.', FALA_PRIVADA, 'Terceira fala sobre preços internos.']);
  runtime.session.recordAnswer({ id: 'a1', question: 'Como funciona o CDC?', text: 'Captura de mudanças. [guia.md]', sources: ['guia.md'], at: AT });
  const result = await runtime.saveMeeting(id);
  const note = read(root, result.file);
  for (const fala of runtime.session.transcript) assert.equal(note.includes(fala.text), false, fala.text);
  assert.equal(note.includes('Como funciona o CDC?'), false);
  assert.ok(note.includes('Captura de mudanças.'));
});

test('re-salvar a mesma reunião sobrescreve o mesmo arquivo', async (t) => {
  const { runtime, root } = setup(t);
  const id = await meeting(runtime);
  const first = await runtime.saveMeeting(id);
  runtime.insights.state.decisions.push({ key: 'novo', text: 'Decisão nova depois do primeiro salvar.', evidence: [], at: AT });
  runtime.insights.state.topics[0].label = 'outro assunto principal';
  runtime.insights.state.topics[0].mentions = 9;
  assert.equal(readdirSync(join(root, 'confidencial', 'reunioes')).length, 1);
  const second = await runtime.saveMeeting(id);
  assert.equal(second.file, first.file);
  assert.deepEqual(notes(root), [first.file.split('/').pop()]);
  assert.equal(second.extracted, false);
  assert.equal(second.reason, 'radar');
  assert.ok(read(root, second.file).includes('Decisão nova depois'));
  assert.equal(readdirSync(join(root, 'confidencial', 'reunioes')).some(name => name.startsWith('.tmp')), false);
});

test('provedor não confiável não extrai: salva só o que existe e diz por quê', async (t) => {
  const { runtime, root, calls } = setup(t, { trusted: false });
  const id = await meeting(runtime);
  runtime.session.recordAnswer({ id: 'a1', question: 'Qual o prazo?', text: 'Janeiro.', sources: [], at: AT });
  const result = await runtime.saveMeeting(id);
  assert.equal(calls.length, 0, 'nenhuma chamada ao modelo');
  assert.equal(result.extracted, false);
  assert.equal(result.reason, 'provider');
  const saved = read(root, result.file);
  assert.equal(saved.includes('Qual o prazo?'), false);
  assert.ok(saved.includes('- Janeiro.'));
});

test('erro na extração: salva o que houver e informa, sem perder o clique', async (t) => {
  const provider = { label: 'fake', stream: async () => ({ text: '', usage: {} }), async complete() { throw new Error('modelo fora do ar'); } };
  const { runtime, root } = setup(t, { provider });
  const id = await meeting(runtime);
  runtime.session.recordAnswer({ id: 'a1', question: 'Qual o prazo?', text: 'Janeiro.', sources: [], at: AT });
  const result = await runtime.saveMeeting(id);
  assert.equal(result.extracted, false);
  assert.equal(result.reason, 'error');
  assert.ok(existsSync(join(root, result.file)));
});

test('nada para guardar: sem Radar nem respostas não grava nota vazia', async (t) => {
  const provider = { label: 'fake', stream: async () => ({ text: '', usage: {} }), async complete() { return { text: '{}', usage: {} }; } };
  const { runtime, root } = setup(t, { provider });
  const id = await meeting(runtime);
  await assert.rejects(runtime.saveMeeting(id), { status: 409, code: 'nothing_to_save' });
  assert.equal(existsSync(join(root, 'confidencial', 'reunioes')), false);
});

test('timeout da extração salva o que houver (teto de tempo)', async (t) => {
  const provider = { label: 'fake', stream: async () => ({ text: '', usage: {} }), complete: (_p, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) };
  const { runtime } = setup(t, { provider });
  const { extractInsights } = await import('../src/knowledge-meeting.js');
  const id = await meeting(runtime);
  const result = await extractInsights(runtime.insights, runtime.session.transcript, { maxCycles: 4, timeoutMs: 30 });
  assert.deepEqual(result, { ok: false, reason: 'timeout' });
  assert.ok(id);
});

test('dois salvamentos simultâneos: o segundo recebe busy', async (t) => {
  let release;
  const provider = { label: 'fake', stream: async () => ({ text: '', usage: {} }), complete: () => new Promise((resolve) => {
    release = () => resolve({ text: JSON.stringify({ topics: [], decisions: [FALA_DECISAO] }), usage: {} });
  }) };
  const { runtime } = setup(t, { provider });
  const id = await meeting(runtime);
  const first = runtime.saveMeeting(id);
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(runtime.saveMeeting(id), { status: 409, code: 'busy' });
  release();
  assert.equal((await first).extracted, true);
});

test('reunião trocada durante a extração: nada é gravado', async (t) => {
  let release;
  const provider = { label: 'fake', stream: async () => ({ text: '', usage: {} }), complete: () => new Promise((resolve) => {
    release = () => resolve({ text: JSON.stringify({ decisions: [FALA_DECISAO] }), usage: {} });
  }) };
  const { runtime, root } = setup(t, { provider });
  const id = await meeting(runtime);
  const pending = runtime.saveMeeting(id);
  await new Promise(resolve => setImmediate(resolve));
  runtime.session.begin();
  release();
  await assert.rejects(pending, { status: 409, code: 'session_changed' });
  assert.equal(existsSync(join(root, 'confidencial')), false);
});

test('pasta de destino que é symlink é recusada', async (t) => {
  const { runtime, root } = setup(t);
  const fora = mkdtempSync(join(tmpdir(), 'meetly-save-out-'));
  t.after(() => rmSync(fora, { recursive: true, force: true }));
  mkdirSync(join(root, 'confidencial'));
  symlinkSync(fora, join(root, 'confidencial', 'reunioes'));
  const id = await meeting(runtime);
  await assert.rejects(runtime.saveMeeting(id), { status: 500, code: 'write_failed' });
  assert.deepEqual(readdirSync(fora), []);
});

test('rota POST /api/knowledge/save-meeting exige autenticação e devolve 409 com code', async (t) => {
  const { runtime } = setup(t);
  const { server } = createApp({ runtime, instanceId: 'x', root: new URL('..', import.meta.url).pathname });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const send = (headers, body) => fetch(`${origin}/api/knowledge/save-meeting`, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await send({}, { sessionId: runtime.session.id })).status, 401);
  const boot = await fetch(origin, { headers: { 'x-meetly-instance': 'x' } });
  const cookie = boot.headers.get('set-cookie').split(';', 1)[0];
  await boot.body.cancel();
  const bad = await send({ cookie }, {});
  assert.equal(bad.status, 400);
  const early = await send({ cookie }, { sessionId: runtime.session.id });
  assert.equal(early.status, 409);
  assert.equal((await early.json()).code, 'not_review');
});

test('auto-resposta com fala de reunião: a fala crua não vai para a nota, só a resposta', async (t) => {
  const { runtime, root } = setup(t, { trusted: false });
  const id = await meeting(runtime);
  const fala = 'Quanto vocês pagam hoje de licença para o cliente Zeta?';
  runtime.session.recordAnswer({ id: 'a2', question: fala, text: 'Consulte a tabela interna. [guia.md]', sources: [], at: AT });
  const note = read(root, (await runtime.saveMeeting(id)).file);
  assert.equal(note.includes('Zeta'), false);
  assert.equal(note.includes('licença'), false);
  assert.ok(note.includes('- Consulte a tabela interna.'));
});

test('nota cortada pelo limite do índice avisa em vez de dizer só "salvo"', async (t) => {
  const { runtime, root } = setup(t);
  writeFileSync(join(root, 'manual.md'), '# Manual\nTexto qualquer da base manual.');
  runtime.knowledge.limits.maxFiles = 1;
  const id = await meeting(runtime);
  const result = await runtime.saveMeeting(id);
  assert.equal(result.indexed, false);
  assert.equal(result.indexReason, 'limit');
  assert.ok(existsSync(join(root, result.file)), 'a nota foi gravada mesmo assim');
  const { savedMessage } = await import('../web/meeting-ui.js');
  assert.match(savedMessage(result), /ainda não aparece na busca/);
});

test('nota dentro do limite é indexada e não carrega aviso', async (t) => {
  const { runtime } = setup(t);
  const result = await runtime.saveMeeting(await meeting(runtime));
  assert.equal(result.indexed, undefined);
  assert.equal(runtime.knowledge.chunks.some(chunk => chunk.source === result.file), true);
});
