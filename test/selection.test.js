import assert from 'node:assert/strict';
import test from 'node:test';
import { declinedAnswer, groundClaim, numberSentences, selectedSentences } from '../src/grounding.js';
import { Copilot, onQuestion } from '../src/copilot.js';
import { DECISION_CUE, InsightEngine, buildBriefingPrompt, buildInsightPrompt, cardFields } from '../src/insights.js';

// 0.2.5: o modelo escolhe frases numeradas e a tela mostra a frase como esta na nota.

const NOTES = [
  { source: 'cmdb.md', heading: 'Saude', id: 'c1', revision: 'r1',
    text: '## Saude do CMDB\nA completude mede atributos obrigatorios por classe. Duplicidade vem de integracao fora do IRE.\nok\nVer [guia](http://x) antes.' },
  { source: 'now-assist.md', heading: 'Consumo', id: 'n1', revision: 'r2', text: 'Cada geracao de resumo conta como um assist.' },
];

function copilot(reply, snippets = NOTES, seen = {}, extra = {}) {
  return new Copilot({ kbSnippets: 6, transcriptWindow: 10, ...extra }, { search: () => snippets },
    { provider: { label: 'fake', stream: async (prompt) => { seen.prompt = prompt; seen.calls = (seen.calls ?? 0) + 1; return { text: reply, usage: {} }; } } });
}

test('numberSentences numera so frases que passam no grounding, sem titulo, fragmento ou colchete', () => {
  const { sentences, body } = numberSentences(NOTES);
  assert.deepEqual(sentences.map(s => s.id), ['S1', 'S2', 'S3']);
  assert.deepEqual(sentences.map(s => s.claim.evidence.quote), [
    'A completude mede atributos obrigatorios por classe.',
    'Duplicidade vem de integracao fora do IRE.',
    'Cada geracao de resumo conta como um assist.',
  ]);
  assert.match(body, /^\[cmdb\.md\] Saude\nS1: A completude/);
  assert.match(body, /\[now-assist\.md\] Consumo\nS3: Cada geracao/);
  assert.doesNotMatch(body, /## Saude|ok$|guia/m);
  for (const s of sentences) assert.ok(groundClaim(s.claim.text, NOTES), `${s.id} precisa passar no grounding como vai para a tela`);
});

test('numberSentences respeita o teto de frases', () => {
  const many = [{ source: 'a.md', text: Array.from({ length: 30 }, (_, i) => `Frase numero ${i} da nota.`).join(' ') }];
  assert.equal(numberSentences(many, { max: 5 }).sentences.length, 5);
});

test('selectedSentences segue a ordem do modelo, ignora ID inexistente e repetido, no maximo 3', () => {
  const { sentences } = numberSentences(NOTES);
  assert.deepEqual(selectedSentences('S3, s1, S1, S9, S2, S 1', sentences).map(s => s.id), ['S3', 'S1', 'S2']);
  assert.deepEqual(selectedSentences('S 2', sentences).map(s => s.id), ['S2']);
  assert.deepEqual(selectedSentences('S99, nada', sentences), []);
  assert.deepEqual(selectedSentences('Suporta 12 conexoes', sentences), []);
  assert.deepEqual(selectedSentences('s1', sentences).map(s => s.id), ['S1'], 'minuscula sozinha vale');
  assert.deepEqual(selectedSentences('s 2', sentences).map(s => s.id), ['S2']);
  assert.deepEqual(selectedSentences('NENHUMA, mês 2, às 3, país 1', sentences), [], 'fronteira Unicode: s depois de letra acentuada nao e ID');
  assert.deepEqual(selectedSentences('XS1, S1a, S2_', sentences), []);
});

test('declinedAnswer reconhece NENHUMA e o "Sem base" antigo', () => {
  assert.equal(declinedAnswer('NENHUMA. A S2 fala de outro assunto', { leading: true }), true);
  assert.equal(declinedAnswer('S2; nenhuma outra serve', { leading: true }), false, 'leading: so recusa que abre a resposta');
  assert.equal(declinedAnswer('S2; nenhuma outra serve'), true);
  assert.equal(declinedAnswer('NENHUMA'), true);
  assert.equal(declinedAnswer('**Sem base:** falta a nota'), true);
  assert.equal(declinedAnswer('S2, S1'), false);
  assert.equal(declinedAnswer(''), false);
});

test('chat mostra as frases escolhidas, na ordem, com a fonte e sem texto do modelo', async () => {
  const seen = {};
  const question = 'o que conta como assist e como a completude mede atributos?';
  const result = await copilot('S3, S1\nObs: o limite e 99% garantido.', NOTES, seen).answer({ question, transcript: [] }, () => {});
  assert.equal(result.mode, 'selected');
  assert.equal(result.text, 'Cada geracao de resumo conta como um assist. [now-assist.md]\nA completude mede atributos obrigatorios por classe. [cmdb.md]');
  assert.deepEqual(result.sources, ['now-assist.md', 'cmdb.md']);
  assert.equal(result.evidence[0].chunkId, 'n1');
  assert.doesNotMatch(result.text, /99/);
  assert.match(seen.prompt.user, /S1: A completude mede/);
  assert.match(seen.prompt.system, /NENHUMA/);
  assert.doesNotMatch(seen.prompt.system, /S\d/, 'exemplo com ID concreto enviesa modelo pequeno');
});

test('chat: NENHUMA vira "Sem base" sem empurrar trecho fora do assunto', async () => {
  const result = await copilot('NENHUMA').answer({ question: 'qual o horario do almoco?', transcript: [] }, () => {});
  assert.equal(result.mode, 'declined');
  assert.equal(result.coverage, 'none');
  assert.match(result.text, /^Sem base:/);
  assert.deepEqual(result.sources, []);
});

test('chat: frase escolhida que nao fala da pergunta sai da tela; nenhuma sobrando vira "Sem base"', async () => {
  // llama 8B escolhe frase para toda pergunta: o corte por palavras da pergunta e o que mede melhor.
  const only = await copilot('S1, S3').answer({ question: 'o que conta como assist?', transcript: [] }, () => {});
  assert.equal(only.mode, 'selected');
  assert.deepEqual(only.evidence.map(e => e.chunkId), ['n1'], 'S1 (completude) nao divide palavra com a pergunta');
  const none = await copilot('S1').answer({ question: 'quanto custa o licenciamento por usuario?', transcript: [] }, () => {});
  assert.equal(none.mode, 'declined');
  assert.equal(none.coverage, 'none');
  const literal = await copilot('A completude mede atributos obrigatorios por classe. [cmdb.md]').answer({ question: 'qual o horario do almoco?', transcript: [] }, () => {});
  assert.equal(literal.mode, 'declined', 'contrato literal antigo passa pelo mesmo corte');
  const off = await copilot('S1', NOTES, {}, { minOverlap: 0 }).answer({ question: 'quanto custa?', transcript: [] }, () => {});
  assert.equal(off.mode, 'selected', 'minOverlap 0 desliga o corte');
});

test('chat: recusa no inicio vence ID citado na explicacao, mesmo com palavras da pergunta', async () => {
  // Revisao adversarial da 0.2.5: "NENHUMA. A S3 nao responde." mostrava a S3.
  for (const reply of ['NENHUMA. A frase S3 nao responde.', 'NENHUMA (S3 fala de outro assunto)', 'Sem base: S3 nao serve']) {
    const result = await copilot(reply).answer({ question: 'o que conta como assist?', transcript: [] }, () => {});
    assert.equal(result.mode, 'declined', reply);
    assert.deepEqual(result.sources, []);
  }
  const kept = await copilot('S3; nenhuma outra frase serve').answer({ question: 'o que conta como assist?', transcript: [] }, () => {});
  assert.equal(kept.mode, 'selected', 'escolha seguida de "nenhuma outra" continua valendo');
});

test('chat: pergunta so com sigla curta passa no corte; pergunta sem palavra de assunto vale a escolha', async () => {
  const sla = [{ source: 'sla.md', id: 's1', revision: 'r1', text: 'O SLA de resposta e de quatro horas uteis.' }];
  const result = await copilot('S1', sla).answer({ question: 'e o SLA?', transcript: [] }, () => {});
  assert.equal(result.mode, 'selected', 'SLA em maiuscula conta como palavra de assunto');
  const vague = await copilot('S1', sla).answer({ question: 'e isso?', transcript: [] }, () => {});
  assert.equal(vague.mode, 'selected', 'sem palavra de assunto nao ha o que conferir');
  const other = await copilot('S1', sla).answer({ question: 'e o RPO do backup?', transcript: [] }, () => {});
  assert.equal(other.mode, 'declined', 'sigla diferente nao ancora');
});

test('onQuestion: pergunta curta exige so o que ela tem; palavra curta e stopword nao contam', () => {
  const claim = quote => ({ evidence: { quote } });
  assert.equal(onQuestion(claim('Cada geracao de resumo conta como um assist.'), 'e o assist?', 2), true, 'pergunta com 1 palavra util exige 1');
  assert.equal(onQuestion(claim('Cada geracao de resumo conta como um assist.'), 'qual o SLA do resumo mensal?', 2), false, 'so 1 de 2 exigidas');
  assert.equal(onQuestion(claim('O SLA e de um dia.'), 'qual o SLA?', 2), true, 'sigla em maiuscula ancora');
  assert.equal(onQuestion(claim('O prazo e de um dia.'), 'qual o SLA?', 2), false);
  assert.equal(onQuestion(claim('Integração fora do IRE gera duplicidade.'), 'de onde vem a duplicidade da integracao?', 2), true, 'acento nao muda a palavra');
  assert.equal(onQuestion(claim('qualquer coisa'), 'x', 0), true);
});

test('chat: resposta sem ID valido nem frase literal cai no trecho de sempre', async () => {
  const result = await copilot('S99 talvez').answer({ question: 'x?', transcript: [] }, () => {});
  assert.equal(result.mode, 'fallback');
  assert.match(result.text, /^Trecho da base:/);
});

test('chat: base sem frase numeravel nao chama o modelo', async () => {
  const seen = {};
  const only = [{ source: 't.md', text: '## Titulo da nota\nok' }];
  const result = await copilot('S1', only, seen).answer({ question: 'x?', transcript: [] }, () => {});
  assert.equal(seen.calls, undefined);
  assert.equal(result.mode, 'fallback');
});

function radar(payload, seen = {}) {
  const engine = new InsightEngine({ kbSnippets: 2, maxTokens: 100 },
    { complete: async (prompt) => { seen.prompt = prompt; return { text: JSON.stringify(payload) }; } }, { search: () => [] });
  engine.on('error', (error) => { seen.error = error; });
  return engine;
}

const FALAS = [
  { id: 'seg-1', speaker: 'remote', text: 'A gente decidiu tratar duplicidade antes da completude.' },
  { id: 'seg-2', speaker: 'me', text: 'Eu preparo o desenho de referencia e te mando ate quarta.' },
  { id: 'seg-3', speaker: 'remote', text: 'O risco e a seguranca nao liberar as credenciais.' },
];

test('radar aponta falas por ID e mostra a fala como foi transcrita', async () => {
  const seen = {};
  // Modelo local escreve texto depois do ID e copia a descricao do campo: vale so o ID.
  const engine = radar({ decisions: ['G1 da fala com uma decisao efetivamente tomada'], commitments: [{ id: 'G2', owner: 'eu' }],
    risks: ['G3 (eles): risco de 99 horas inventado', 'texto inventado com 99 horas'], openQuestions: ['G9', 2], actions: ['G1'] }, seen);
  await engine.run(FALAS);
  assert.equal(seen.error, undefined);
  assert.deepEqual(engine.state.decisions.map(x => x.text), [FALAS[0].text]);
  assert.deepEqual(engine.state.commitments.map(x => x.text), [FALAS[1].text]);
  assert.equal(engine.state.commitments[0].owner, undefined, 'dono nao vem do modelo');
  assert.deepEqual(engine.state.risks.map(x => x.text), [FALAS[2].text]);
  assert.equal(engine.state.risks[0].evidence[0].chunkId, 'seg-3');
  assert.deepEqual(engine.state.openQuestions.map(x => x.text), [FALAS[1].text], 'numero puro aponta a fala; ID fora da janela e ignorado');
  assert.equal(engine.state.actions, undefined, '"acoes" saiu do Radar na 0.2.6: chave antiga do modelo e ignorada');
  assert.doesNotMatch(JSON.stringify(engine.state.risks.concat(engine.state.decisions).map(x => x.text)), /99|da fala com/, 'texto solto do modelo nunca entra');
  assert.doesNotMatch(seen.prompt.system, /actions/, 'o prompt nao pede mais acoes');
  assert.match(seen.prompt.user, /G2 \(eu\): Eu preparo/);
  assert.doesNotMatch(seen.prompt.system, /G\d/, 'exemplo com ID concreto enviesa modelo pequeno');
});

test('radar 0.2.9: Decisoes so aceita fala com linguagem de decisao; outros campos nao mudam', async () => {
  const falas = [
    { id: 'd-1', speaker: 'remote', text: 'O IRE usa regras de identificacao por classe, com serial e nome.' },
    { id: 'd-2', speaker: 'me', text: 'Fechado, vamos migrar primeiro o conector como piloto.' },
    { id: 'd-3', speaker: 'remote', text: 'Eu mando a lista dos fornecedores criticos ate quarta.' },
    { id: 'd-4', speaker: 'remote', text: 'Então fica decidido: acesso só temporário com aprovação.' },
    { id: 'd-5', speaker: 'me', text: 'Combinamos que a decisão de retenção é do jurídico.' },
    { id: 'd-6', speaker: 'remote', text: 'Isso é uma indecisão antiga do time.' },
  ];
  const engine = radar({ decisions: ['G1', 'G2', 'G3', 'G4', 'G5', 'G6'], commitments: ['G3'] });
  await engine.run(falas);
  assert.deepEqual(engine.state.decisions.map(x => x.text), [falas[1].text, falas[3].text, falas[4].text],
    'explicacao, compromisso e "indecisao" saem de Decisoes');
  assert.deepEqual(engine.state.commitments.map(x => x.text), [falas[2].text], 'compromisso continua no campo dele');
  assert.ok(DECISION_CUE.test('A gente decidiu tratar duplicidade antes.'));
  assert.ok(!DECISION_CUE.test('Vamos ver isso depois.'));
});

test('buildInsightPrompt numera a janela a partir de G1', () => {
  const prompt = buildInsightPrompt(FALAS.slice(1), { topics: [] });
  assert.match(prompt, /G1 \(eu\): Eu preparo/);
  assert.match(prompt, /G2 \(eles\): O risco/);
});

// 0.2.7: cartao de assunto tambem escolhe frases da BASE pelo ID.

function cardEngine(reply, snippets = NOTES, seen = {}, extra = {}) {
  const value = new InsightEngine({ kbSnippets: 4, maxTokens: 100, ...extra },
    { complete: async (prompt) => { seen.prompt = prompt; seen.calls = (seen.calls ?? 0) + 1; return { text: typeof reply === 'string' ? reply : JSON.stringify(reply) }; } },
    { search: () => snippets });
  value.on('error', () => {});
  return value;
}

test('cartao mostra a frase escolhida pelo ID, com fonte e chunk, sem texto do modelo', async () => {
  const seen = {};
  const card = await cardEngine({ headline: 'S2: texto inventado com 99 horas', points: ['S1', 2, 'S2'], authority: { id: 'S1' }, trap: 'S2', askBack: 'S1' },
    NOTES, seen).brief({ label: 'saude do CMDB', why: 'completude e duplicidade' });
  assert.equal(card.headline, 'Duplicidade vem de integracao fora do IRE. [cmdb.md]');
  assert.deepEqual(card.points, ['A completude mede atributos obrigatorios por classe. [cmdb.md]']);
  assert.equal(card.authority, null, 'S1 ja foi usado nos pontos');
  assert.ok(!('trap' in card) && !('askBack' in card), 'trap e askBack sairam na 0.2.8; chave antiga do modelo e ignorada');
  assert.doesNotMatch(seen.prompt.system, /trap|askBack/);
  assert.equal(card.grounded, true);
  assert.deepEqual(card.sources, ['cmdb.md']);
  assert.deepEqual(card.evidence[0], { source: 'cmdb.md', chunkId: 'c1', revision: 'r1', quote: 'A completude mede atributos obrigatorios por classe.' });
  assert.doesNotMatch(JSON.stringify({ ...card, at: 0 }), /99|inventado/);
  assert.match(seen.prompt.user, /S1: A completude/);
  assert.doesNotMatch(seen.prompt.system, /S\d/, 'exemplo com ID concreto enviesa o modelo');
});

test('cartao: frase de outro assunto sai; nenhuma sobrando vira "Sem base"', async () => {
  const card = await cardEngine({ headline: 'S3', points: ['S3'] }).brief({ label: 'saude do CMDB', why: 'completude' });
  assert.equal(card.grounded, false);
  assert.equal(card.headline, 'Sem base para sustentar este assunto.');
  assert.deepEqual(card.points, []);
  const solto = await cardEngine({ headline: 'S3' }, NOTES, {}, { cardMinOverlap: 0 }).brief({ label: 'saude do CMDB', why: 'completude' });
  assert.equal(solto.headline, 'Cada geracao de resumo conta como um assist. [now-assist.md]', 'corte 0 desliga');
});

test('cartao: base sem frase numeravel nao chama o modelo', async () => {
  const seen = {};
  const card = await cardEngine({ headline: 'S1' }, [{ source: 'x.md', text: '## Titulo\nok' }], seen).brief({ label: 'qualquer coisa' });
  assert.equal(seen.calls, undefined);
  assert.equal(card.grounded, false);
  assert.match(buildBriefingPrompt({ label: 'x' }, [], []), /Nada nas notas/);
});

test('cardFields: frase literal antiga ainda vale e frase que comeca com numero nao vira ID', () => {
  const notes = [{ source: 'q.md', text: '3 regras definem a fila do CMDB. A fila do CMDB tem prioridade alta.' }];
  const { sentences } = numberSentences(notes);
  const fields = cardFields({ headline: '3 regras definem a fila do CMDB. [q.md]', points: ['S2', 's1'] }, sentences, notes, 'fila do CMDB', 1);
  assert.equal(fields.headline.text, '3 regras definem a fila do CMDB. [q.md]');
  assert.deepEqual(fields.points.map(p => p.text), ['A fila do CMDB tem prioridade alta. [q.md]']);
});

test('cartao: corte pelo rotulo conta titulo da secao e nome da nota, nao o porque', () => {
  const notes = [{ source: 'notas/saude-cmdb.md', heading: 'Completude', text: 'A completude mede atributos obrigatorios por classe.' },
    { source: 'geral.md', heading: 'Cliente', text: 'O cliente perguntou sobre prazos de entrega ontem.' }];
  const { sentences } = numberSentences(notes);
  const fields = cardFields({ headline: 'S1', points: ['S2'] }, sentences, notes, 'saude do CMDB', 2);
  assert.equal(fields.headline.text, 'A completude mede atributos obrigatorios por classe. [notas/saude-cmdb.md]', 'saude e cmdb vem do nome da nota');
  assert.deepEqual(fields.points, [], 'frase de outra nota sem as palavras do assunto sai');
});

test('cardFields: 4o ponto nao gasta frase de outro campo; points como texto; [S1] e rotulo curto', () => {
  const notes = [{ source: 'cmdb.md', heading: 'CMDB', text: 'O CMDB tem classe base. O CMDB tem relacionamento. O CMDB tem dono. O CMDB tem duplicidade. O CMDB tem saude.' }];
  const { sentences } = numberSentences(notes);
  const over = cardFields({ points: ['S1', 'S2', 'S3', 'S4'], authority: 'S4' }, sentences, notes, 'CMDB', 2);
  assert.equal(over.points.length, 3);
  assert.equal(over.authority?.text, 'O CMDB tem duplicidade. [cmdb.md]');
  const text = cardFields({ points: 'S2, S5', headline: '[S1]', authority: '#S3' }, sentences, notes, 'CMDB', 2);
  assert.deepEqual(text.points.map(p => p.text), ['O CMDB tem relacionamento. [cmdb.md]', 'O CMDB tem saude. [cmdb.md]']);
  assert.equal(text.headline?.text, 'O CMDB tem classe base. [cmdb.md]');
  assert.equal(text.authority?.text, 'O CMDB tem dono. [cmdb.md]');
  const sla = [{ source: 'x.md', text: 'O SLA de resposta e de quatro horas. O almoco de hoje foi otimo demais.' }];
  const n = numberSentences(sla);
  const short = cardFields({ headline: 'S2', points: ['S1'] }, n.sentences, sla, 'sla', 2);
  assert.equal(short.headline, null, 'rotulo "sla" ainda corta frase fora do assunto');
  assert.deepEqual(short.points.map(p => p.text), ['O SLA de resposta e de quatro horas. [x.md]']);
});

test('radar 0.2.9: pergunta cancela o ciclo em andamento e as falas voltam para o proximo ciclo', async () => {
  const prompts = [];
  let release;
  const engine = new InsightEngine({ kbSnippets: 2, maxTokens: 100, minSegments: 1, intervalMs: 0 }, {
    complete: (prompt, { signal }) => {
      prompts.push(prompt.user);
      if (prompts.length === 1) return new Promise((resolve, reject) => { release = resolve; signal.addEventListener('abort', () => reject(new Error('aborted'))); });
      return Promise.resolve({ text: JSON.stringify({ decisions: ['G1'] }) });
    },
  }, { search: () => [] });
  const errors = [];
  engine.on('error', error => errors.push(error));
  const falas = [{ id: 'y-1', speaker: 'remote', text: 'Fechado, o piloto começa por ITSM.' }];
  const first = engine.run(falas);
  assert.equal(engine.yieldToAnswer(), true);
  await first;
  assert.equal(engine.running, false);
  assert.deepEqual(errors, [], 'ceder a vez nao e falha');
  assert.equal(engine.consumedCount(falas), 0, 'as falas do ciclo cancelado voltam para a fila');
  assert.equal(engine.yieldToAnswer(), false, 'sem ciclo em andamento, nada a cancelar');
  await engine.run(falas);
  assert.match(prompts[1], /Fechado, o piloto/);
  assert.deepEqual(engine.state.decisions.map(x => x.text), [falas[0].text]);
  release?.({ text: '{}' });
});

test('radar 0.2.9: com decisionCue desligado (gemma4) Decisoes aceita a escolha do modelo', async () => {
  const engine = new InsightEngine({ kbSnippets: 2, maxTokens: 100, decisionCue: false },
    { complete: async () => ({ text: JSON.stringify({ decisions: ['G1'] }) }) }, { search: () => [] });
  engine.on('error', () => {});
  const falas = [{ id: 'z-1', speaker: 'remote', text: 'Proposta: piloto só em cartões, com três intenções.' }];
  await engine.run(falas);
  assert.deepEqual(engine.state.decisions.map(x => x.text), [falas[0].text]);
});

test('radar 0.2.9 revisao: depois de ceder, nenhum ciclo novo ate a resposta acabar', async () => {
  let calls = 0;
  const engine = new InsightEngine({ kbSnippets: 2, maxTokens: 100, minSegments: 1, intervalMs: 0 },
    { complete: async () => { calls += 1; return { text: '{}' }; } }, { search: () => [] });
  engine.on('error', () => {});
  const falas = [{ id: 'h-1', speaker: 'remote', text: 'Fechado, piloto em ITSM.' }];
  engine.getTranscript = () => falas;
  engine.yieldToAnswer();
  await engine.maybeRun();
  assert.equal(calls, 0, 'resposta em andamento: Radar espera');
  engine.resumeAfterAnswer();
  await engine.maybeRun();
  assert.equal(calls, 1, 'resposta acabou: Radar volta');
});
