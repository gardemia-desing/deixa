import assert from 'node:assert/strict';
import test from 'node:test';

import {
  InsightEngine,
  analysisWindow,
  citedSources,
  dedupeKey,
  emptyState,
  extractJson,
  mergeInsights,
  publicState,
  sameTopic,
  shouldAnalyze,
} from '../src/insights.js';

test('extractJson aceita JSON puro', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
});

test('extractJson aceita cerca de codigo e prosa em volta', () => {
  assert.deepEqual(extractJson('Segue o resultado:\n```json\n{"a":1}\n```\nabraco'), { a: 1 });
  assert.deepEqual(extractJson('```\n{"b":2}\n```'), { b: 2 });
  assert.deepEqual(extractJson('blá blá {"c":3} fim'), { c: 3 });
});

test('extractJson devolve null em vez de explodir com lixo', () => {
  assert.equal(extractJson(''), null);
  assert.equal(extractJson('sem json aqui'), null);
  assert.equal(extractJson('{"quebrado": '), null);
});

test('dedupeKey colapsa a mesma ideia escrita diferente', () => {
  assert.equal(
    dedupeKey('Quem paga a infraestrutura do piloto?'),
    dedupeKey('quem paga  a  INFRAESTRUTURA do piloto'),
  );
  assert.notEqual(dedupeKey('quem paga a infra'), dedupeKey('quando entrega a infra'));
});

test('merge registra topicos novos e acumula mencoes dos repetidos', () => {
  const first = mergeInsights(emptyState(), {
    topics: [{ label: 'streaming de dados', kind: 'tecnico', why: 'volume de eventos' }],
  });
  assert.equal(first.newTopics.length, 1);
  assert.equal(first.state.topics[0].kind, 'tecnico');

  const second = mergeInsights(first.state, { topics: [{ label: 'Streaming de Dados' }] });
  assert.equal(second.newTopics.length, 0, 'topico repetido nao e novidade');
  assert.equal(second.state.topics.length, 1);
  assert.equal(second.state.topics[0].mentions, 2);
});

test('merge aceita topico como string (modelos formatam diferente)', () => {
  const { state, newTopics } = mergeInsights(emptyState(), { topics: ['ingestao de eventos'] });
  assert.equal(newTopics.length, 1);
  assert.equal(state.topics[0].label, 'ingestao de eventos');
  assert.equal(state.topics[0].kind, 'processo', 'sem kind declarado, cai no padrao');
});

test('merge acumula decisoes e compromissos sem duplicar', () => {
  const first = mergeInsights(emptyState(), {
    decisions: ['fase um fica so com ingestao'],
    commitments: [{ text: 'liberar homologacao', owner: 'eles', due: 'sexta' }],
  });
  const second = mergeInsights(first.state, {
    decisions: ['Fase um fica so com ingestao.'],
    commitments: [{ text: 'mandar a proposta', owner: 'eu' }],
  });

  assert.equal(second.state.decisions.length, 1, 'decisao repetida nao duplica');
  assert.equal(second.state.commitments.length, 2);
  assert.equal(second.state.commitments[0].owner, 'eles');
  assert.equal(second.state.commitments[0].due, 'sexta');
});

test('perguntas em aberto somem quando o ciclo deixa de lista-las', () => {
  const first = mergeInsights(emptyState(), { openQuestions: ['quem paga a infra do piloto'] });
  assert.equal(first.state.openQuestions.length, 1);

  const second = mergeInsights(first.state, { openQuestions: [] });
  assert.equal(second.state.openQuestions.length, 0, 'foi respondida, sai da lista');

  // Ja decisoes permanecem: sairam da janela, mas continuam verdade.
  const third = mergeInsights(
    mergeInsights(emptyState(), { decisions: ['vamos de streaming'] }).state,
    { decisions: [] },
  );
  assert.equal(third.state.decisions.length, 1);
});

test('merge ignora entrada malformada sem quebrar', () => {
  const { state } = mergeInsights(emptyState(), {
    topics: [{ label: '   ' }, null, 'ok'],
    decisions: ['', '   ', 'decisao real'],
    risks: 'isto nao e array',
  });
  assert.equal(state.topics.length, 1);
  assert.equal(state.decisions.length, 1);
  assert.equal(state.risks.length, 0);
});

test('owner invalido e descartado em vez de vazar para a UI', () => {
  const { state } = mergeInsights(emptyState(), {
    commitments: [{ text: 'algo', owner: 'terceiro' }],
  });
  assert.equal(state.commitments[0].owner, undefined);
});

test('publicState remove a chave interna de deduplicacao', () => {
  const { state } = mergeInsights(emptyState(), {
    topics: [{ label: 'ingestao' }],
    decisions: ['manter o lote noturno'],
  });
  const view = publicState(state);
  assert.ok(!('key' in view.topics[0]));
  assert.ok(!('key' in view.decisions[0]));
  assert.equal(view.decisions[0].text, 'manter o lote noturno');
});

test('item curto legitimo nao e descartado pela deduplicacao', () => {
  // "CI/CD" vira chave vazia se so palavras longas contarem — e sumiria da lista.
  const { state } = mergeInsights(emptyState(), { decisions: ['CI/CD'], topics: ['BI'] });
  assert.equal(state.decisions.length, 1, 'decisao curta sobrevive');
  assert.equal(state.decisions[0].text, 'CI/CD');
  assert.equal(state.topics.length, 1);

  // E continua deduplicando.
  const again = mergeInsights(state, { decisions: ['ci/cd'] });
  assert.equal(again.state.decisions.length, 1);
});

test('shouldAnalyze dispara por volume ou por tempo, e nunca em paralelo', () => {
  const base = { newSegments: 0, msSinceLast: 0, minSegments: 6, intervalMs: 25_000, running: false };

  assert.equal(shouldAnalyze(base), false, 'sem fala nova, nao roda');
  assert.equal(shouldAnalyze({ ...base, newSegments: 6 }), true, 'volume suficiente dispara');
  assert.equal(shouldAnalyze({ ...base, newSegments: 1, msSinceLast: 30_000 }), true, 'tempo estourou');
  assert.equal(shouldAnalyze({ ...base, newSegments: 1, msSinceLast: 1000 }), false, 'pouco de tudo, espera');
  assert.equal(
    shouldAnalyze({ ...base, newSegments: 50, msSinceLast: 99_999, running: true }),
    false,
    'ciclo em andamento bloqueia outro',
  );
});

test('briefing manual regenera e substitui em vez de duplicar', async () => {
  // Provider falso: nao ha rede aqui, so o contrato de complete().
  let calls = 0;
  const provider = {
    async complete() {
      calls += 1;
      return {
        text: JSON.stringify({ headline: calls === 1 ? 'S1' : 'S2', points: [] }),
        usage: {},
      };
    },
  };
  const knowledge = { search: () => [{ source: 'fixture.md', text: 'Primeira versão sobre streaming de dados.\nSegunda versão sobre streaming de dados.' }] };
  const engine = new InsightEngine(
    { kbSnippets: 2, maxTokens: 100 },
    provider,
    knowledge,
  );

  const topic = { label: 'streaming de dados', kind: 'tecnico', why: '' };

  await engine.brief(topic);
  assert.equal(engine.briefings.length, 1);

  // Sem force: assunto ja preparado, nao gasta chamada nem duplica.
  await engine.brief(topic);
  assert.equal(engine.briefings.length, 1);
  assert.equal(calls, 1, 'segunda chamada automatica e ignorada');

  // Com force (pedido manual): regenera e troca o cartao.
  await engine.brief(topic, [], { force: true });
  assert.equal(engine.briefings.length, 1, 'substitui, nao empilha');
  assert.equal(engine.briefings[0].headline, 'Segunda versão sobre streaming de dados. [fixture.md]');
  assert.equal(calls, 2);
});

test('citedSources conta so a fonte realmente citada no texto', () => {
  const snippets = [
    { source: 'produto-ingestao.md' },
    { source: 'processo/suporte.md' },
    { source: 'nao-usado.md' },
  ];

  const texto = 'O limite e 12 mil eventos/s [produto-ingestao.md] e o SLA e 4h [processo/suporte.md].';
  assert.deepEqual(citedSources(texto, snippets).sort(), ['processo/suporte.md', 'produto-ingestao.md']);

  assert.deepEqual(citedSources('resposta sem nenhuma citacao', snippets), []);
});

test('citedSources sobrevive a citacao quebrada por linha', () => {
  // O modelo quebra a linha no meio do nome do arquivo com frequencia.
  const texto = 'suporta 12 mil eventos [produto-\ningestao.md]';
  assert.deepEqual(citedSources(texto, [{ source: 'produto-ingestao.md' }]), ['produto-ingestao.md']);
});

test('a janela do ciclo manda so o que e novo, com overlap de contexto', () => {
  const transcript = Array.from({ length: 20 }, (_, i) => ({ speaker: 'remote', text: `fala ${i}` }));
  const janela = analysisWindow(transcript, 14, { overlap: 4, max: 30 });
  assert.equal(janela.length, 10);
  assert.equal(janela[0].text, 'fala 10');
  assert.equal(janela.at(-1).text, 'fala 19');
  assert.equal(analysisWindow(transcript, 20, { overlap: 4, max: 30 }).length, 4);
});

test('o primeiro ciclo respeita o teto e a janela sobrevive a reset da transcricao', () => {
  const longa = Array.from({ length: 50 }, (_, i) => ({ speaker: 'remote', text: `fala ${i}` }));
  const primeiro = analysisWindow(longa, 0, { overlap: 4, max: 30 });
  assert.equal(primeiro.length, 30);
  assert.equal(primeiro.at(-1).text, 'fala 49');
  const curta = [{ speaker: 'remote', text: 'fala nova' }];
  assert.deepEqual(analysisWindow(curta, 40, { overlap: 4, max: 30 }).map((f) => f.text), ['fala nova']);
});

test('sameTopic colapsa rotulo que e recorte de outro, sem juntar so por uma palavra', () => {
  assert.equal(sameTopic(dedupeKey('streaming'), dedupeKey('streaming de dados')), true);
  assert.equal(sameTopic(dedupeKey('custo'), dedupeKey('custo de infraestrutura')), true);
  assert.equal(sameTopic(dedupeKey('dados do cliente'), dedupeKey('dados de telemetria')), false);
  assert.equal(sameTopic(dedupeKey('IRM'), dedupeKey('CMDB')), false);
});

test('o assunto recortado funde no existente, fica o rotulo mais especifico e nao gera cartao novo', () => {
  const { state: primeiro } = mergeInsights(emptyState(), { topics: [{ label: 'streaming' }] }, 1000);
  const { state, newTopics } = mergeInsights(primeiro, { topics: [{ label: 'streaming de dados' }] }, 2000);
  assert.equal(state.topics.length, 1);
  assert.equal(state.topics[0].label, 'streaming de dados');
  assert.equal(state.topics[0].mentions, 2);
  assert.equal(newTopics.length, 0);
});
