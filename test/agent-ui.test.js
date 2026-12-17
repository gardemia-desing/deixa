import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  AGENT_MISSING_TITLE, addToast, agentButtonView, agentChoices, agentErrorView, agentFormKey, agentIncludeView, agentPayload, agentPreviewButtonView,
  agentPreviewNotes, agentPrimaryView, agentSizeLabel, agentSuccessText, clampMinutes, egressWarning, instructionCounter, isAgentShortcut,
} from '../web/meeting-ui.js';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const agents = { items: [
  { id: 'claude', label: 'Claude Code', available: true, reason: '' },
  { id: 'codex', label: 'Codex', available: false, reason: AGENT_MISSING_TITLE },
  { id: 'antigravity', label: 'Antigravity', available: true, reason: '' },
], error: null };

test('agentes: indisponível desabilitado com a razão; último escolhido vale só se ainda estiver disponível', () => {
  assert.equal(agentChoices(agents, 'antigravity').selected, 'antigravity');
  assert.equal(agentChoices(agents, 'codex').selected, 'claude', 'o salvo está indisponível: cai no primeiro disponível');
  assert.equal(agentChoices(agents, null).selected, 'claude');
  const view = agentChoices(agents, 'claude');
  assert.equal(view.items[1].available, false);
  assert.equal(view.items[1].title, 'não encontrado no seu shell');
  assert.equal(agentChoices({ items: [{ id: 'x', label: 'X', available: false }] }, 'x').selected, '');
  assert.equal(agentChoices(undefined, 'claude').items.length, 0);
});

test('"Levar junto": padrão marca Radar, Respostas e Contexto quando há; Falas fica desmarcado; vazio desabilita', () => {
  const full = agentIncludeView({ insights: { decisions: [{ text: 'a' }] }, answerEntries: 2, transcriptEntries: 9 }, 2);
  assert.deepEqual([full.radar.checked, full.answers.checked, full.transcript.checked, full.context.checked], [true, true, false, true]);
  assert.equal(full.radar.empty, false);
  const empty = agentIncludeView({ insights: {}, answerEntries: 0, transcriptEntries: 0 }, 0);
  for (const key of ['radar', 'answers', 'transcript', 'context']) {
    assert.equal(empty[key].empty, true);
    assert.equal(empty[key].checked, false);
    assert.equal(empty[key].label, '(vazio)');
  }
  assert.equal(agentIncludeView({ insights: { topics: [{ title: 't' }] } }, 0).radar.empty, false, 'só assuntos já contam');
});

test('minutos e contador seguem os limites do servidor', () => {
  assert.equal(clampMinutes('0'), 1);
  assert.equal(clampMinutes(99), 60);
  assert.equal(clampMinutes('abc'), 5);
  assert.equal(clampMinutes(7.4), 7);
  assert.deepEqual(instructionCounter('abc'), { label: '3/4000', over: false });
  assert.equal(instructionCounter('x'.repeat(4001)).over, true);
});

test('qualquer mudança nos campos invalida a prévia (chave muda)', () => {
  const base = { agentId: 'claude', instruction: 'faça a proposta', minutes: 5, workspace: 'new', include: { radar: true, answers: true, transcript: false, context: true } };
  const key = agentFormKey(base);
  assert.equal(agentFormKey({ ...base, instruction: '  faça a proposta  ' }), key, 'espaços nas pontas não mudam');
  assert.equal(agentFormKey({ ...base, minutes: 30 }), key, 'minutos só contam com as falas marcadas');
  assert.notEqual(agentFormKey({ ...base, instruction: 'outra' }), key);
  assert.notEqual(agentFormKey({ ...base, agentId: 'codex' }), key);
  assert.notEqual(agentFormKey({ ...base, workspace: 0 }), key);
  assert.notEqual(agentFormKey({ ...base, include: { ...base.include, radar: false } }), key);
  assert.notEqual(agentFormKey({ ...base, include: { ...base.include, transcript: true }, minutes: 5 }), key);
  assert.notEqual(agentFormKey({ ...base, include: { ...base.include, transcript: true }, minutes: 6 }), agentFormKey({ ...base, include: { ...base.include, transcript: true }, minutes: 5 }));
});

test('pedido da prévia tem os tipos que a rota exige', () => {
  const payload = agentPayload({ agentId: 'codex', instruction: '  ola ', minutes: '12', workspace: 1, include: { radar: 1, answers: 0 } });
  assert.deepEqual(payload, { agentId: 'codex', instruction: 'ola', include: { radar: true, answers: false, transcript: false, context: false }, transcriptMinutes: 12, workspace: 1 });
});

test('botão primário: sem prévia desabilitado; com conteúdo da reunião exige o aceite; enviando mostra Abrindo…', () => {
  const withContent = { egress: { meetingContent: true } };
  assert.deepEqual(agentPrimaryView({ stage: 'form', preview: null, accepted: false }), { label: 'Abrir no Terminal', disabled: true, busy: false });
  assert.equal(agentPrimaryView({ stage: 'form', preview: withContent, accepted: false }).disabled, true);
  assert.equal(agentPrimaryView({ stage: 'form', preview: withContent, accepted: true }).disabled, false);
  assert.equal(agentPrimaryView({ stage: 'form', preview: { egress: { meetingContent: false } }, accepted: false }).disabled, false, 'só a instrução não exige aceite');
  assert.deepEqual(agentPrimaryView({ stage: 'launching', preview: withContent, accepted: true }), { label: 'Abrindo…', disabled: true, busy: true });
});

test('"Ver o que vai" exige agente e instrução dentro do limite', () => {
  assert.equal(agentPreviewButtonView({ stage: 'form', agentId: 'claude', instruction: 'ok' }).disabled, false);
  assert.equal(agentPreviewButtonView({ stage: 'form', agentId: '', instruction: 'ok' }).disabled, true);
  assert.equal(agentPreviewButtonView({ stage: 'form', agentId: 'claude', instruction: '   ' }).disabled, true);
  assert.equal(agentPreviewButtonView({ stage: 'form', agentId: 'claude', instruction: 'x'.repeat(4001) }).disabled, true);
  assert.deepEqual(agentPreviewButtonView({ stage: 'previewing', agentId: 'claude', instruction: 'ok' }), { label: 'Montando…', disabled: true });
});

test('resumo da prévia: tamanho, segredos removidos e cortes', () => {
  assert.equal(agentSizeLabel(512), '512 B');
  assert.equal(agentSizeLabel(1536), '1,5 KB');
  const notes = agentPreviewNotes({ bytes: 2048, redacted: 2, sections: [{ title: 'Últimas falas (5 min)', dropped: 3 }, { title: 'Respostas do copiloto', omittedConfidential: 1 }] });
  assert.deepEqual(notes, ['2,0 KB no total', '2 linhas com cara de senha removidas', 'Últimas falas (5 min): 3 falas mais antigas ficaram de fora (limite de 24 KB)', 'Respostas do copiloto: 1 resposta confidencial ficou de fora']);
  const context = agentPreviewNotes({ bytes: 1024, sections: [{ id: 'context', title: 'Contexto da base', omittedConfidential: 1 }, { id: 'context', title: 'Contexto da base', omittedConfidential: 2 }] });
  assert.deepEqual(context.slice(1), ['Contexto da base: 1 item confidencial ficou de fora', 'Contexto da base: 2 itens confidenciais ficaram de fora']);
  assert.deepEqual(agentPreviewNotes({ bytes: 10, redacted: 1, sections: [] }), ['10 B no total', '1 linha com cara de senha removida']);
  assert.deepEqual(agentPreviewNotes(null), []);
  assert.equal(egressWarning('Codex'), 'Isto vai para o Codex, que usa modelo na nuvem. Inclui conteúdo da reunião.');
});

test('erros do servidor viram texto da tela; prévia expirada refaz a prévia', () => {
  assert.equal(agentErrorView({ code: 'preview_expired', message: 'x' }).repreview, true);
  assert.equal(agentErrorView({ code: 'confirm_required', message: 'x' }).repreview, false);
  assert.match(agentErrorView({ code: 'confirm_required' }).text, /Entendo e quero enviar/);
  assert.match(agentErrorView({ code: 'too_fast' }).text, /alguns segundos/);
  assert.equal(agentErrorView({ code: 'agent_unavailable', message: 'Codex não foi encontrado.' }).text, 'Codex não foi encontrado.');
  assert.equal(agentErrorView({ code: 'launch_failed', message: 'Não consegui abrir o Terminal.' }).text, 'Não consegui abrir o Terminal.');
  assert.match(agentErrorView(new TypeError('Failed to fetch')).text, /Sem conexão/);
  assert.equal(agentSuccessText({ agent: 'Claude Code', folder: 'agentes/2026-12-10-1430-proposta' }), 'Claude Code aberto no Terminal · agentes/2026-12-10-1430-proposta');
});

test('atalho ⌘⇧A abre o diálogo e ignora tecla segurada ou outras combinações', () => {
  assert.equal(isAgentShortcut({ key: 'A', metaKey: true, shiftKey: true }), true);
  assert.equal(isAgentShortcut({ key: 'a', ctrlKey: true, shiftKey: true }), true);
  assert.equal(isAgentShortcut({ key: 'a', metaKey: true, shiftKey: false }), false);
  assert.equal(isAgentShortcut({ key: 'a', metaKey: true, shiftKey: true, repeat: true }), false);
  assert.equal(isAgentShortcut({ key: 'a', metaKey: true, shiftKey: true, altKey: true }), false);
  assert.equal(isAgentShortcut({ key: 'b', metaKey: true, shiftKey: true }), false);
});

test('botão do cabeçalho explica quando nenhum agente foi encontrado', () => {
  assert.match(agentButtonView({ agents }).title, /⌘⇧A/);
  assert.match(agentButtonView({ agents: { items: [] } }).title, /Nenhum agente/);
});

test('toast com ação (Abrir pasta) guarda a ação e continua sem empilhar', () => {
  const run = () => {};
  let list = addToast([], { level: 'info', text: 'ok', action: { label: 'Abrir pasta', run } }, 0);
  assert.equal(list[0].action.label, 'Abrir pasta');
  list = addToast(list, { level: 'info', text: 'ok', action: { label: 'Abrir pasta', run } }, 5);
  assert.equal(list.length, 1);
  assert.equal('action' in addToast([], { level: 'info', text: 'sem' }, 0)[0], false);
});

test('a tela liga o diálogo: ids do HTML existem, é <dialog> nativo e há botão no cabeçalho e no banner', () => {
  const html = read('web/index.html');
  const js = read('web/app.js');
  assert.match(html, /<dialog id="agent-dialog"[^>]*aria-labelledby="agent-title"/);
  assert.match(html, /id="agent-open"[^>]*aria-haspopup="dialog"/);
  assert.match(html, /id="review-agent"[^>]*aria-haspopup="dialog"/);
  const wanted = [...js.matchAll(/getElementById\('(agent-[a-z-]+|review-agent)'\)/g)].map(match => match[1]);
  assert.ok(wanted.length > 15);
  for (const id of wanted) assert.ok(html.includes(`id="${id}"`), `falta #${id} no HTML`);
  for (const key of ['radar', 'answers', 'transcript', 'context']) assert.ok(html.includes(`id="agent-inc-${key}"`));
  assert.match(js, /showModal\(\)/);
  assert.match(js, /\/api\/agent\/preview/);
  assert.match(js, /\/api\/agent\/launch/);
  assert.match(js, /\/api\/agent\/reveal/);
});

test('o CSS do diálogo usa só tokens existentes e cobre 375 px com rodapé visível', () => {
  const css = read('web/styles.css');
  const block = css.slice(css.indexOf('Mandar para agente: diálogo'));
  assert.ok(block.length > 500);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, 'cor fixa fora da tabela de tokens');
  const tokens = new Set([...css.matchAll(/^\s*(--[a-z-]+):/gm)].map(match => match[1]));
  for (const used of block.matchAll(/var\((--[a-z-]+)\)/g)) assert.ok(tokens.has(used[1]), `token ${used[1]} não existe`);
  assert.match(block, /max-width: 600px[\s\S]*100dvh/);
  assert.match(block, /\.dialog-foot/);
  assert.match(block, /\.dialog-body \{[^}]*overflow-y: auto/);
});

test('docs/agents.example.json é válido para a validação rígida e não tem caminho pessoal', async () => {
  const { validateAgentsConfig } = await import('../src/agents.js');
  const raw = read('docs/agents.example.json');
  assert.doesNotMatch(raw, /\/Users\//);
  const result = validateAgentsConfig(JSON.parse(raw), { home: '/tmp/deixa-home-ficticia' });
  assert.equal(result.error ?? null, null);
  assert.deepEqual((result.config?.agents ?? []).map(agent => agent.id), ['claude', 'codex', 'antigravity']);
});

import { agentChoicesSignature, dropRetractedContext, isPreviewCurrent } from '../web/meeting-ui.js';

test('prévia atrasada: só vale na mesma abertura do diálogo e com o mesmo formulário', () => {
  const sent = { generation: 2, key: 'k1' };
  assert.equal(isPreviewCurrent(sent, { generation: 2, key: 'k1' }), true);
  assert.equal(isPreviewCurrent(sent, { generation: 2, key: 'k2' }), false, 'editou durante "Montando…"');
  assert.equal(isPreviewCurrent(sent, { generation: 3, key: 'k1' }), false, 'fechou e reabriu');
});

test('rádios só são redesenhados quando agentes ou pastas mudam; falas retratadas tiram os itens que geraram', () => {
  const base = { items: [{ id: 'claude', label: 'Claude Code', available: true, reason: '' }], workspaces: [{ index: 0, label: 'Site' }], error: null };
  assert.equal(agentChoicesSignature(base), agentChoicesSignature({ ...base, checkedAt: 99 }));
  assert.notEqual(agentChoicesSignature(base), agentChoicesSignature({ ...base, items: [{ ...base.items[0], available: false }] }));
  const list = [{ id: 'a', entryId: 'e1' }, { id: 'b', entryId: 'e2' }];
  assert.deepEqual(dropRetractedContext(list, ['e1']).map(i => i.id), ['b']);
});

test('web: Enter no campo de minutos não fecha o diálogo, Fechar trava no envio e os alvos usam o token', () => {
  const app = read('web/app.js');
  assert.match(app, /agentEls\.form\.addEventListener\('submit', \(event\) => event\.preventDefault\(\)\)/);
  assert.match(app, /agentEls\.close\.disabled = agentState\.stage === 'launching'/);
  const css = read('web/styles.css');
  assert.match(css, /\.seg \{[^}]*min-height: var\(--target-sm\)/);
  assert.match(css, /#agent-minutes \{[^}]*min-height: var\(--target-sm\)/);
  const html = read('web/index.html');
  assert.match(html, /id="agent-persistence"/);
  assert.match(app, /preview\.persistence\?\.note/);
});
