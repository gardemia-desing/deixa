import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionContext, evaluateReadiness, formatStableContext } from '../src/session-context.js';

test('SessionContext avalia prontidao frio -> parcial -> calibrado e gera pergunta de abertura', () => {
  const ctx = new SessionContext();
  assert.equal(evaluateReadiness(ctx, { transcriptCount: 0 }).level, 'cold');
  const opening = ctx.ensureOpeningQuestion({ transcriptCount: 0 });
  assert.ok(opening);
  assert.equal(opening.id, 'opening-focus');
  assert.ok(opening.options.length >= 3);

  ctx.answerClarification({ id: 'opening-focus', answer: 'Alinhar arquitetura' });
  assert.equal(ctx.goal, 'Alinhar arquitetura');
  assert.equal(ctx.pendingClarification, null);
  assert.equal(evaluateReadiness(ctx, { transcriptCount: 5 }).level, 'ready');
});

test('SessionContext respeita limite de 3 perguntas e silenciar/dispensar nao repete pergunta', () => {
  const ctx = new SessionContext();
  const q1 = ctx.proposeClarification({ question: 'Qual lado voce defende?', options: ['A', 'B'] });
  assert.ok(q1);
  // Nao empilha segunda pergunta enquanto ha uma aberta.
  assert.equal(ctx.proposeClarification({ question: 'Outra pergunta?' }), null);

  ctx.dismissClarification({ id: q1.id });
  assert.equal(ctx.pendingClarification, null);
  // Pergunta dispensada nao volta.
  assert.equal(ctx.proposeClarification({ question: 'Qual lado voce defende?' }), null);

  ctx.update({ mutedClarifications: true });
  assert.equal(ctx.proposeClarification({ question: 'Mais uma pergunta valida?' }), null);
});

test('formatStableContext monta bloco estavel para prompt caching com tema, pauta e calibracoes', () => {
  const ctx = new SessionContext();
  ctx.update({ theme: 'Migracao Postgres', goal: 'Definir janela', mode: 'cliente', agenda: ['Latencia', 'Rollback'], focusTopic: 'Rollback' });
  ctx.answerClarification({ answer: 'Preferimos corte gradual' });
  const text = formatStableContext(ctx.snapshot());
  assert.match(text, /Cliente/);
  assert.match(text, /Migracao Postgres/);
  assert.match(text, /Rollback/);
  assert.match(text, /corte gradual/);
});

test('InsightEngine.mutate permite adicionar, fixar, editar e dispensar itens sem recriar', async () => {
  const { InsightEngine, mergeInsights, emptyState } = await import('../src/insights.js');
  const engine = new InsightEngine({ windowSegments: 20, maxTokens: 300, kbSnippets: 4 }, { complete: async () => ({ text: '{}' }) }, { search: () => [] });
  const added = engine.mutate({ action: 'add', field: 'topics', text: 'Arquitetura Zero Trust', kind: 'tecnico' });
  assert.equal(added.topics.length, 1);
  assert.equal(added.topics[0].pinned, true);

  const id = added.topics[0].id;
  engine.mutate({ action: 'edit', field: 'topics', id, text: 'Arquitetura Zero Trust v2' });
  assert.equal(engine.state.topics[0].label, 'Arquitetura Zero Trust v2');

  engine.mutate({ action: 'dismiss', field: 'topics', id });
  assert.equal(engine.state.topics.length, 0);

  // Ciclo futuro tentando recriar o mesmo assunto dispensado deve ignorar.
  const merged = mergeInsights(engine.state, { topics: [{ label: 'Arquitetura Zero Trust v2' }] }, Date.now(), { dismissed: engine.dismissed });
  assert.equal(merged.state.topics.length, 0);
});
