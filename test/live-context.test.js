import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { config } from '../src/config.js';
import { KnowledgeBase } from '../src/kb.js';
import { LIVE_CONTEXT_DEFAULTS, LiveContext, domainTermsOf } from '../src/live-context.js';
import { createRuntime } from '../src/runtime.js';

const exampleKnowledge = new URL('../knowledge', import.meta.url).pathname;

/** Relógio manual: avança o tempo e dispara timers na mão (nenhum teste espera de verdade). */
function manualClock(start = 1_000_000) {
  let now = start;
  const timers = new Map();
  let nextId = 1;
  return {
    now: () => now,
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: id => timers.delete(id),
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); }
    },
    get pending() { return timers.size; },
  };
}

function base(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'meetly-live-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const knowledge = new KnowledgeBase([dir], 1200, true);
  knowledge.load();
  return { dir, knowledge };
}

const FILES = {
  'produto/streaming.md': '# Streaming de eventos\nO conector de streaming entrega eventos por segundo com latência baixa e fila durável.\n\n| Plano | Limite |\n| --- | --- |\n| Pro | 12 eventos |\n',
  'produto/preco.md': '# Preço do plano enterprise\nO plano enterprise custa mensalidade fixa com suporte dedicado e SSO obrigatório.',
  'confidencial/estrategia.md': '# Estratégia comercial\nA meta trimestral de pipeline depende da renovação da conta principal e do desconto aprovado.',
};

function make(t, { files = FILES, limits = {}, vocabulary = '' } = {}) {
  const { knowledge } = base(t, files);
  const clock = manualClock();
  const emitted = [];
  const live = new LiveContext({ knowledge, emit: payload => emitted.push(payload), sessionId: () => 's1', limits, clock, vocabulary });
  const say = (text, extra = {}) => live.onEntry({ id: `e${emitted.length}-${Math.random()}`, speaker: 'remote', text, at: clock.now(), ...extra });
  return { live, clock, emitted, say, knowledge };
}

const SAMPLE_KB_FILES = {
  'produto/n8n.md': '# n8n enterprise setup\nO n8n enterprise setup self-hosted com SSO roda em containers dedicados com fila Redis e alta disponibilidade.\n\n# SOAR em n8n para telecom\nFluxos SOAR em n8n para telecom automatizam triagem de incidentes e reduzem tempo de resposta.\n',
  'produto/crm.md': '# GoHighLevel deployment\nO GoHighLevel deployment inclui onboarding mensal, webhooks e monitoramento de funis.\n\n# Diagnostic automation audit\nO diagnostic automation audit mapeia gargalos de operação e estima o ROI esperado em 90 dias.\n',
  'produto/geral.md': '# Guia de engenharia\nBoas práticas de versionamento, revisão de código e acompanhamento semanal com o time.\n',
};

test('KnowledgeBase.search com explain devolve termos casados e não muda quem não pede', t => {
  const { knowledge: kb } = base(t, SAMPLE_KB_FILES);
  const plain = kb.search('n8n enterprise setup', 2);
  assert.equal('matched' in plain[0], false);
  const rich = kb.search('n8n enterprise setup', 2, { explain: true });
  assert.equal(rich[0].matched, 3);
  assert.deepEqual(rich[0].matchedTerms.sort(), ['enterprise', 'n8n', 'setup']);
  assert.equal(rich[0].score, plain[0].score);
});

test('calibração: assunto da base passa do minScore padrão; conversa genérica não', t => {
  const { knowledge: kb } = base(t, SAMPLE_KB_FILES);
  const best = text => kb.search(text, 1, { explain: true })[0];
  const min = LIVE_CONTEXT_DEFAULTS.minScore;
  assert.equal(min, 3.5, 'valor documentado no README e no código');
  for (const text of ['quanto custa o n8n enterprise setup self-hosted com SSO', 'qual o preco do GoHighLevel deployment por mes',
    'precisamos falar do diagnostic automation audit e do roi esperado', 'o SOAR em n8n para telecom economizou quanto']) {
    const hit = best(text);
    assert.ok(hit && hit.matched >= 2 && hit.score >= min, `${text}: ${hit?.score}`);
  }
  for (const text of ['vamos marcar a reuniao na semana que vem com o time', 'o cliente quer saber o preco e o prazo do projeto']) {
    const hit = best(text);
    assert.ok(!hit || hit.matched < 2 || hit.score < min, `${text} não deveria passar: ${hit?.score}`);
  }
});

test('fala sobre assunto da base emite item com termos, fonte, trecho curto e sem linhas de tabela', t => {
  const { say, emitted } = make(t);
  say('o conector de streaming entrega quantos eventos por segundo');
  assert.equal(emitted.length, 1);
  const [event] = emitted;
  assert.equal(event.sessionId, 's1');
  assert.ok(event.entryId && Number.isFinite(event.at));
  const item = event.items[0];
  assert.equal(item.source, join('produto', 'streaming.md'));
  assert.equal(item.heading, 'Streaming de eventos');
  assert.equal(item.confidential, false);
  assert.ok(item.matched.length >= 2 && item.matched.length <= 5);
  assert.ok(item.snippet.length <= 280);
  assert.doesNotMatch(item.snippet, /^\s*\|/m);
  assert.deepEqual(Object.keys(item).sort(), ['confidential', 'heading', 'id', 'matched', 'snippet', 'source']);
});

test('trecho confidencial vem marcado; o evento não carrega texto de outras fontes', t => {
  const { say, emitted } = make(t);
  say('a meta trimestral de pipeline depende da renovação da conta principal');
  const item = emitted[0].items[0];
  assert.equal(item.confidential, true);
  const json = JSON.stringify(emitted[0]);
  assert.doesNotMatch(json, /suporte dedicado|fila durável/, 'só o trecho que casou');
});

test('exige 2+ termos distintos e score mínimo', t => {
  const one = make(t);
  one.say('conversa sobre mensalidade apenas hoje'); // só 1 termo da base
  assert.equal(one.emitted.length, 0);
  const strict = make(t, { limits: { minScore: 999 } });
  strict.say('o conector de streaming entrega quantos eventos por segundo');
  assert.equal(strict.emitted.length, 0);
  const loose = make(t, { limits: { minScore: 0.1 } });
  loose.say('o conector de streaming entrega quantos eventos por segundo');
  assert.equal(loose.emitted.length, 1);
});

test('fala com menos de 2 termos de assunto não consulta', t => {
  const f = make(t);
  const original = f.knowledge.search.bind(f.knowledge);
  let calls = 0;
  f.knowledge.search = (...args) => { calls++; return original(...args); };
  f.say('e o streaming?');
  assert.equal(calls, 0);
  assert.equal(f.emitted.length, 0);
});

test('fala atual + anterior (até 30 s) formam a consulta; anterior velha é ignorada', t => {
  const near = make(t);
  const seen = [];
  const original = near.knowledge.search.bind(near.knowledge);
  near.knowledge.search = (query, ...rest) => { seen.push(query); return original(query, ...rest); };
  near.say('vamos falar do plano enterprise agora', { at: 1_000_000 });
  near.clock.advance(2000);
  near.say('quanto custa a mensalidade fixa', { at: 1_010_000 });
  assert.match(seen.at(-1), /plano enterprise custa mensalidade/);
  near.clock.advance(2000);
  near.say('depois disso falamos de outra coisa totalmente', { at: 1_100_000 });
  assert.doesNotMatch(seen.at(-1), /enterprise/);
  assert.ok(seen.at(-1).length <= LIVE_CONTEXT_DEFAULTS.maxQueryChars);
});

test('dedup: o mesmo trecho não volta em 5 minutos, mas volta depois', t => {
  const { say, emitted, clock } = make(t);
  const phrase = 'o conector de streaming entrega quantos eventos por segundo';
  say(phrase);
  clock.advance(2000);
  say(phrase);
  assert.equal(emitted.length, 1);
  clock.advance(5 * 60_000 + 1);
  say(phrase);
  assert.equal(emitted.length, 2);
});

test('logística de reunião (dia, agenda, e-mail) não dispara contexto; assunto com logística no meio dispara', t => {
  const files = { ...FILES, 'rotina/agenda.md': '# Agenda da semana\nReunião de quinta-feira com o pessoal: mandar o resumo por email depois da call.' };
  const { say, emitted, clock, knowledge } = make(t, { files });
  say('Vamos marcar a próxima reunião para quinta-feira e mandar o resumo por email pro pessoal.');
  assert.equal(emitted.length, 0);
  clock.advance(60_000);
  say('Na reunião de quinta quero ver o conector de streaming e quantos eventos por segundo ele entrega.');
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].items[0].heading, 'Streaming de eventos');
  assert.ok(emitted[0].items.every(item => item.heading !== 'Agenda da semana'));
  // A busca das respostas do copiloto não muda: lá essas palavras continuam valendo.
  assert.ok(knowledge.search('reunião quinta-feira resumo email', 3).some(hit => hit.heading === 'Agenda da semana'));
});

test('palavra de logística conta quando a fala tem assunto: resumo e email casam com Now Assist', t => {
  const files = { ...FILES, 'produto/resumo.md': '# Resumo de caso\nO Now Assist gera o resumo de caso e envia por email ao cliente final.' };
  const { say, emitted } = make(t, { files });
  say('o resumo de caso do Now Assist vai por email para o cliente?');
  assert.equal(emitted.length, 1);
  const item = emitted[0].items.find(entry => entry.heading === 'Resumo de caso');
  assert.ok(item);
  assert.ok(item.matched.includes('resumo') && item.matched.includes('email'), item.matched.join(','));
});

/** Base com volume (idf realista): 40 notas de enchimento sobre outros assuntos + as do teste. */
function withFiller(files) {
  const filler = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`enchimento/n${i}.md`,
    `# Nota ${i}\nRegistro operacional ${i} sobre faturamento, contratos de fornecedores, frota de veículos e manutenção predial.`]));
  return { ...filler, ...files };
}
const IRM = { 'grc/irm.md': '# IRM\nO IRM cobre registro de riscos, controles e avaliação de terceiros com evidências para auditoria.' };

test('pergunta curta com sigla busca a seção cujo título é a sigla (padrões reais, sem "funciona" no trecho)', t => {
  const { say, emitted } = make(t, { files: withFiller(IRM) });
  say('Como funciona o IRM?');
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].items[0].heading, 'IRM');
  assert.deepEqual(emitted[0].items[0].matched, ['irm']);
});

test('termo do vocabulário curado vale como forte mesmo em minúscula; sem seção com o termo no título, nada aparece', t => {
  const files = withFiller({ 'cmdb/saude.md': '# Saúde do CMDB\nCompletude e correção dos itens de configuração.',
    'outro/menciona.md': '# Planejamento\nO cmdb aparece de passagem nesta nota de planejamento.' });
  const { knowledge } = base(t, files);
  const emitted = [];
  const live = new LiveContext({ knowledge, emit: payload => emitted.push(payload), clock: manualClock(), vocabulary: 'Reunião sobre Kubernetes, CMDB, CSDM' });
  live.onEntry({ id: 'a', text: 'e o cmdb?', at: 1 });
  assert.equal(emitted.length, 1);
  assert.deepEqual(emitted[0].items.map(item => item.heading), ['Saúde do CMDB']);
  const none = [];
  const other = new LiveContext({ knowledge, emit: payload => none.push(payload), clock: manualClock(), vocabulary: 'CSDM' });
  other.onEntry({ id: 'b', text: 'e o CSDM?', at: 1 });
  assert.equal(none.length, 0, 'nenhuma seção tem CSDM no título');
});

test('fala de uma palavra sem sigla nem termo do vocabulário não consulta', t => {
  const f = make(t, { files: withFiller(IRM) });
  let calls = 0;
  const original = f.knowledge.search.bind(f.knowledge);
  f.knowledge.search = (...args) => { calls++; return original(...args); };
  f.say('e a governança?');
  assert.equal(calls, 0);
});

test('logística da fala anterior não vaza para a próxima consulta (filtro fala a fala)', t => {
  const f = make(t, { files: withFiller(FILES) });
  const queries = [];
  const original = f.knowledge.search.bind(f.knowledge);
  f.knowledge.search = (query, ...rest) => { queries.push(query); return original(query, ...rest); };
  f.say('mando o resumo por email', { at: 1_000_000 });
  f.clock.advance(2000);
  f.say('o conector de streaming entrega quantos eventos', { at: 1_002_000 });
  assert.equal(queries.length, 1, 'a fala de logística nem consultou');
  assert.doesNotMatch(queries[0], /resumo|email/);
});

test('fala de muleta depois de um assunto não refaz a busca do assunto anterior', t => {
  const f = make(t, { files: withFiller(FILES) });
  let calls = 0;
  const original = f.knowledge.search.bind(f.knowledge);
  f.knowledge.search = (...args) => { calls++; return original(...args); };
  f.say('o conector de streaming entrega quantos eventos', { at: 1_000_000 });
  f.clock.advance(2000);
  f.say('podemos começar então, pessoal?', { at: 1_002_000 });
  assert.equal(calls, 1);
});

test('todo item casa algum termo da fala atual: a anterior só ajuda a ordenar', t => {
  const f = make(t, { files: withFiller(FILES), limits: { minScore: 0.5 } });
  f.say('vamos falar do plano enterprise e do suporte dedicado', { at: 1_000_000 });
  f.clock.advance(2000);
  f.say('o conector de streaming entrega quantos eventos', { at: 1_002_000 });
  const last = f.emitted.at(-1);
  assert.ok(last);
  for (const item of last.items) assert.ok(item.matched.some(term => ['conector', 'streaming', 'entrega', 'quantos', 'eventos'].includes(term)), item.heading);
});

test('README da base nunca vira item de contexto', t => {
  const files = withFiller({ 'README.md': '# Como usar esta base\nO conector de streaming e os eventos por segundo ficam documentados aqui.', ...FILES });
  const { say, emitted } = make(t, { files, limits: { minScore: 0.5 } });
  say('o conector de streaming entrega quantos eventos por segundo');
  assert.ok(emitted.length === 1 && emitted[0].items.every(item => item.source !== 'README.md'));
});

test('rascunho de post nunca vira item: a seção útil do mesmo assunto aparece no lugar', t => {
  const files = withFiller({
    'growth/brief.md': '# Draft 1: CMDB como fundação de governança\nPost: a saúde e a completude do CMDB são a base da governança.',
    'growth/canal.md': '# LinkedIn — CMDB e governança\nThread sobre saúde do CMDB, completude e governança.',
    'growth/r2.md': '# Rascunho 2: governança começa no CMDB\nSaúde, completude e governança do CMDB em texto curto.',
    'growth/r3.md': '# 1. Rascunhos: saúde do CMDB\nSaúde, completude e governança do CMDB, CMDB, CMDB.',
    'growth/r4.md': '# ✍️ Drafts — completude do CMDB\nCompletude, saúde e governança do CMDB, CMDB, CMDB.',
    'growth/ws.md': '# WhatsApp Status — saúde do CMDB\nSaúde, completude e governança do CMDB, CMDB, CMDB.',
    'growth/bp.md': '# Blog posts — governança do CMDB\nSaúde, completude e governança do CMDB, CMDB, CMDB.',
    'growth/car.md': '# Carrosséis: completude do CMDB\nCompletude, saúde e governança do CMDB, CMDB, CMDB.',
    'growth/bold.md': '# **Draft 6** — saúde do CMDB\nSaúde, completude e governança do CMDB, CMDB, CMDB.',
    'cmdb/saude.md': '# Saúde do CMDB\nCompletude e correção dos itens de configuração do CMDB sustentam a governança.' });
  const { say, emitted } = make(t, { files, limits: { minScore: 0.5 } });
  say('como está a saúde e a completude do CMDB para a governança');
  assert.equal(emitted.length, 1);
  const headings = emitted[0].items.map(item => item.heading);
  assert.ok(headings.includes('Saúde do CMDB'), headings.join(' | '));
  assert.ok(headings.every(heading => !/draft|rascunho|linkedin|whatsapp|blog|carross/i.test(heading)), headings.join(' | '));
});

test('filtro de rascunho não esconde título técnico com "post" ou "draft" no meio', t => {
  const files = withFiller({ 'itsm/pir.md': '# Post-incident review do CMDB\nA revisão pós-incidente avalia a saúde do CMDB e a causa raiz.',
    'itsm/sow.md': '# Revisão do draft do SOW de CMDB\nO SOW de saúde do CMDB foi revisado com a causa raiz.' });
  const { say, emitted } = make(t, { files, limits: { minScore: 0.5 } });
  say('a revisão pós-incidente avalia a saúde do CMDB e a causa raiz');
  assert.equal(emitted.length, 1);
  const headings = emitted[0].items.map(item => item.heading);
  assert.ok(headings.includes('Post-incident review do CMDB'), headings.join(' | '));
  assert.ok(headings.includes('Revisão do draft do SOW de CMDB'), headings.join(' | '));
});

test('canal de atendimento (WhatsApp no Virtual Agent) e post-mortem continuam aparecendo', t => {
  const files = withFiller({ 'csm/whatsapp.md': '# Integração WhatsApp no Virtual Agent\nO Virtual Agent atende pelo WhatsApp com integração ao CSM.',
    'itsm/pm.md': '# Blog post-mortem do incidente\nO post-mortem do incidente registra a causa raiz e a integração afetada.' });
  const { say, emitted } = make(t, { files, limits: { minScore: 0.5 } });
  say('a integração do Virtual Agent com WhatsApp e o post-mortem do incidente');
  assert.equal(emitted.length, 1);
  const headings = emitted[0].items.map(item => item.heading);
  assert.ok(headings.includes('Integração WhatsApp no Virtual Agent'), headings.join(' | '));
  assert.ok(headings.includes('Blog post-mortem do incidente'), headings.join(' | '));
});

test('rascunhos que lotam o topo da busca não tiram a vaga da seção útil (busca com folga)', t => {
  const drafts = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`growth/d${i}.md`,
    `# Draft ${i}: Service Mapping e CMDB\nService Mapping alimenta o CMDB. Service Mapping, CMDB, Service Mapping, CMDB.`]));
  const files = withFiller({ ...drafts, 'cmdb/mapa.md': '# Mapa de serviços\nRelações entre serviços: o Service Mapping alimenta o CMDB com dependências descobertas, aplicações, servidores e bancos.' });
  const { say, emitted, knowledge } = make(t, { files, limits: { minScore: 0.5 } });
  const query = 'o Service Mapping alimenta o CMDB';
  const top = knowledge.search(query, LIVE_CONTEXT_DEFAULTS.searchLimit);
  assert.equal(top.length, LIVE_CONTEXT_DEFAULTS.searchLimit);
  assert.ok(top.every(hit => hit.heading.startsWith('Draft')), 'pré-condição: sem folga, só rascunho no topo');
  assert.ok(knowledge.search(query, LIVE_CONTEXT_DEFAULTS.searchLimit * 2).every(hit => hit.heading.startsWith('Draft')),
    'pré-condição: folga de 2× ainda seria só rascunho (40 > 32)');
  say(query);
  assert.equal(emitted.length, 1);
  assert.deepEqual(emitted[0].items.map(item => item.heading), ['Mapa de serviços']);
});

test('palavra de logística sozinha nunca sustenta um item: precisa casar um termo de assunto da fala atual', t => {
  const files = withFiller({ 'rotina/envio.md': '# Envio do resumo\nO resumo vai por email depois de cada reunião, sem exceção.',
    'produto/resumo.md': '# Resumo de caso\nO Now Assist gera o resumo de caso para o atendente.' });
  const { say, emitted } = make(t, { files, limits: { minScore: 0.1 } });
  say('o resumo de caso do Now Assist vai por email para o cliente?');
  assert.equal(emitted.length, 1);
  const headings = emitted[0].items.map(item => item.heading);
  assert.ok(headings.includes('Resumo de caso'), headings.join(' | '));
  assert.ok(!headings.includes('Envio do resumo'), 'casou só resumo + email (logística)');
});

test('vocabulário do transcritor (asr-vocabulary.txt) nunca vira item de contexto', t => {
  const files = withFiller({ 'asr-vocabulary.txt': '# Vocabulario do whisper\nNow Platform, Workflow Data Fabric, Integration Hub',
    'produto/wdf.md': '# Workflow Data Fabric\nO Workflow Data Fabric conecta dados externos sem cópia.' });
  const { say, emitted } = make(t, { files, limits: { minScore: 0.1 } });
  say('e o Workflow Data Fabric conecta com o Integration Hub?');
  assert.equal(emitted.length, 1);
  assert.ok(emitted[0].items.every(item => item.source !== 'asr-vocabulary.txt'));
});

test('sigla vale como termo forte só se o título tem a mesma grafia: "NOW" não puxa "Now Assist"; "SecOps" puxa "SecOps"', t => {
  const files = withFiller({ 'na.md': '# Como conectar Now Assist a receita\nModelo de expansão.',
    'sec.md': '# SecOps\nResposta a vulnerabilidades e exposição.' });
  const shout = make(t, { files });
  shout.say('NOW eu preciso disso');
  assert.equal(shout.emitted.length, 0);
  const acronym = make(t, { files });
  acronym.say('e o SecOps?');
  assert.deepEqual(acronym.emitted[0]?.items.map(item => item.heading), ['SecOps']);
});

test('domainTermsOf: só entrada de uma palavra; frase e entrada cortada pelo teto ficam de fora', () => {
  const real = 'Reunião sobre Kubernetes, OpenTelemetry, Cloud Platform, AI Agents, CMDB, CSDM, Workflow Data Fabric, n8n, roadmap';
  assert.deepEqual([...domainTermsOf(real)].sort(), ['cmdb', 'csdm', 'kubernetes', 'n8n', 'opentelemetry', 'roadmap']);
  const cut = `${'x'.repeat(790)}, CMDB, HRS`;
  assert.equal(cut.length >= 800, true);
  assert.deepEqual([...domainTermsOf(cut.slice(0, 800))].includes('hrs'), false);
  assert.deepEqual([...domainTermsOf('')], []);
});

test('termo forte presente em mais da metade da base não vale sozinho', t => {
  const files = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`n${i}.md`, `# CMDB nota ${i}\nO CMDB aparece aqui ${i}.`]));
  const { say, emitted } = make(t, { files, vocabulary: 'CMDB' });
  say('e o CMDB?');
  assert.equal(emitted.length, 0);
});

test('busca de reserva: seção com a sigla no título aparece mesmo fora do topo da busca principal', t => {
  const long = `# Programa de riscos\n${'O programa cobre a parte de riscos e o IRM junto com outras frentes de trabalho. '.repeat(12)}`;
  const files = withFiller({ 'riscos/programa.md': long, 'grc/irm.md': '# IRM\nCobertura do módulo.' });
  const { say, emitted } = make(t, { files, limits: { searchLimit: 1, minScore: 100 } });
  say('E o IRM, como fica a parte de riscos?');
  assert.deepEqual(emitted[0]?.items.map(item => item.heading), ['IRM']);
});

test('palavra repetida conta uma vez: "cmdb cmdb" não deixa a logística entrar na consulta', t => {
  const f = make(t, { files: withFiller({ 'cmdb.md': '# CMDB\nSaúde do CMDB.' }), vocabulary: 'CMDB' });
  const queries = [];
  const original = f.knowledge.search.bind(f.knowledge);
  f.knowledge.search = (query, ...rest) => { queries.push(query); return original(query, ...rest); };
  f.say('cmdb cmdb email');
  assert.equal(queries[0], 'cmdb');
});

test('sigla dita em maiúsculas é assunto mesmo quando a palavra minúscula é muleta ("SEM" sim, "sem" não)', t => {
  const files = withFiller({ 'mkt/sem.md': '# SEM\nCampanhas de busca paga e orçamento por palavra-chave.' });
  const upper = make(t, { files });
  upper.say('como está o SEM da conta?');
  assert.deepEqual(upper.emitted[0]?.items.map(item => item.heading), ['SEM']);
  const lower = make(t, { files });
  lower.say('sem problema nenhum, pode seguir');
  assert.equal(lower.emitted.length, 0);
});

test('plural falado de sigla casa o título no singular ("SLAs" → SLA, "CMDBs" → CMDB) e nome composto vale como sigla', t => {
  const files = withFiller({ 'itsm/sla.md': '# SLA\nMetas de atendimento por prioridade.', 'cmdb.md': '# CMDB\nSaúde e completude.',
    'int/hub.md': '# IntegrationHub e MID Server\nSpokes e conexões com sistemas legados.' });
  const sla = make(t, { files });
  sla.say('e os SLAs?');
  assert.deepEqual(sla.emitted[0]?.items.map(item => item.heading), ['SLA']);
  const cmdb = make(t, { files, vocabulary: 'CMDB' });
  cmdb.say('e as CMDBs?');
  assert.deepEqual(cmdb.emitted[0]?.items.map(item => item.heading), ['CMDB']);
  const hub = make(t, { files });
  hub.say('e o IntegrationHub?');
  assert.deepEqual(hub.emitted[0]?.items.map(item => item.heading), ['IntegrationHub e MID Server']);
});

test('trechos com o mesmo título e começo igual (130+ caracteres) mas fim diferente continuam aparecendo', t => {
  const lead = 'O conector de streaming entrega eventos com fila durável, reprocessamento automático, ordenação por partição e retenção configurável de sete dias';
  assert.ok(lead.length > 130);
  const a = `# Resumo\n${lead}; no plano Pro o limite é por conta.`;
  const b = `# Resumo\n${lead}; no plano Enterprise o limite é por região.`;
  const { say, emitted } = make(t, { files: { 'a.md': a, 'b.md': b, ...FILES }, limits: { minScore: 0.1 } });
  say('o conector de streaming entrega eventos com fila durável e reprocessamento');
  assert.equal(emitted[0].items.filter(item => item.heading === 'Resumo').length, 2);
});


test('a mesma seção em duas versões da nota aparece uma vez só', t => {
  const section = '# Saúde do CMDB\nO índice de saúde do CMDB mede completude e correção dos itens de configuração antes do Service Mapping.';
  const { say, emitted } = make(t, { files: { 'sintese/sintese.md': section, 'sintese/sintese v3.md': section, ...FILES } });
  say('qual é o índice de saúde do CMDB antes do Service Mapping');
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].items.filter(item => item.heading === 'Saúde do CMDB').length, 1);
});

test('no máximo 3 itens por evento', t => {
  const files = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`n${i}.md`, `# Tema ${i}\nO roteador de mensagens processa pedidos de faturamento com auditoria completa número ${i}.`]));
  const { say, emitted } = make(t, { files, limits: { minScore: 0.1 } });
  say('roteador de mensagens processa pedidos de faturamento com auditoria');
  assert.equal(emitted[0].items.length, 3);
});

test('cumprimento e logística nem consultam a base (menos de 2 termos de assunto)', t => {
  const f = make(t);
  let calls = 0;
  const original = f.knowledge.search.bind(f.knowledge);
  f.knowledge.search = (...args) => { calls++; return original(...args); };
  f.say('bom dia pessoal, vamos começar agora?');
  f.clock.advance(2000);
  f.say('alguém consegue compartilhar a tela?');
  assert.equal(calls, 0);
  assert.equal(f.emitted.length, 0);
});

test('throttle de 1,5 s: a fala que chega no intervalo é agrupada na próxima consulta', t => {
  const f = make(t);
  let calls = 0;
  const original = f.knowledge.search.bind(f.knowledge);
  const queries = [];
  f.knowledge.search = (query, ...rest) => { calls++; queries.push(query); return original(query, ...rest); };
  f.say('vamos revisar o cronograma geral do projeto', { at: 1_000_000 });
  assert.equal(calls, 1);
  f.clock.advance(300);
  f.say('o conector de streaming entrega', { at: 1_000_300 });
  f.clock.advance(300);
  f.say('quantos eventos por segundo exatamente', { at: 1_000_600 });
  assert.equal(calls, 1, 'nada antes de 1,5 s');
  assert.equal(f.clock.pending, 1);
  f.clock.advance(1000);
  assert.equal(calls, 2);
  assert.match(queries[1], /conector streaming entrega eventos segundo exatamente/);
  assert.equal(f.emitted.length, 1);
});

test('reset limpa dedup, timer e histórico', t => {
  const f = make(t);
  const phrase = 'o conector de streaming entrega quantos eventos por segundo';
  f.say(phrase);
  f.live.reset();
  f.clock.advance(2000);
  f.say(phrase);
  assert.equal(f.emitted.length, 2, 'dedup esquecido');
  f.clock.advance(100);
  f.say('plano enterprise mensalidade fixa suporte');
  assert.equal(f.clock.pending, 1);
  f.live.reset();
  assert.equal(f.clock.pending, 0);
  f.clock.advance(5000);
  assert.equal(f.emitted.length, 2, 'consulta agendada não roda depois do reset');
});

test('base vazia nunca emite nem consulta', t => {
  const f = make(t, { files: { 'vazio.md': '' } });
  f.say('o conector de streaming entrega quantos eventos por segundo');
  assert.equal(f.emitted.length, 0);
  assert.equal(f.clock.pending, 0);
});

test('trecho com cara de senha nunca vira item', t => {
  const fakeKey = `${'sk-ant'}-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345`;
  const f = make(t, { files: { 'x.md': `# Acesso ao painel\nUse a chave ${fakeKey} para o painel de acesso remoto.` }, limits: { minScore: 0.1 } });
  f.say('como é o acesso ao painel de acesso remoto');
  assert.equal(f.emitted.length, 0);
});

test('3000 trechos sintéticos: uma consulta fica muito abaixo do teto (tempo registrado)', t => {
  const words = ['alfa', 'bravo', 'charlie', 'delta', 'eco', 'foxtrote', 'golfe', 'hotel', 'india', 'julieta', 'kilo', 'lima', 'mike', 'novembro'];
  const files = {};
  for (let i = 0; i < 3000; i++) {
    const body = Array.from({ length: 40 }, (_, k) => `${words[(i + k * 7) % words.length]}${(i * 31 + k) % 97}`).join(' ');
    files[`d${Math.floor(i / 100)}/a${i}.md`] = `# Seção ${i}\n${body}`;
  }
  const dir = mkdtempSync(join(tmpdir(), 'meetly-live-big-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) { mkdirSync(join(dir, name, '..'), { recursive: true }); writeFileSync(join(dir, name), text); }
  const knowledge = new KnowledgeBase([dir], 1200, true, { maxFiles: 4000, maxEntries: 8000, maxTotalBytes: 16_000_000 });
  knowledge.load();
  assert.ok(knowledge.chunks.length >= 3000);
  const live = new LiveContext({ knowledge, emit() {}, clock: manualClock() });
  live.onEntry({ id: 'x', text: 'alfa12 bravo44 charlie60 delta33 consulta com vários termos distintos', at: 1 });
  const started = performance.now();
  for (let i = 0; i < 5; i++) knowledge.search('alfa12 bravo44 charlie60 delta33 eco70 hotel11', 6, { explain: true });
  const perQuery = (performance.now() - started) / 5;
  t.diagnostic(`consulta com ${knowledge.chunks.length} trechos: ${perQuery.toFixed(2)} ms`);
  assert.ok(perQuery < 200, `${perQuery} ms`);
  assert.ok(live.lastQueryMs < 200);
});

function runtimeFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'meetly-live-rt-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'streaming.md'), FILES['produto/streaming.md']);
  // O BM25 pesa pela raridade do termo: com poucos trechos nada passa do minScore, então a base de teste tem volume.
  for (let i = 0; i < 12; i++) writeFileSync(join(dir, `outro${i}.md`), `# Assunto ${i}\nNota sem relação número ${i} sobre rotinas administrativas e calendário interno.`);
  const capture = Object.assign(new EventEmitter(), { start() {}, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, async transcribe() { return ''; }, stop() {} };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [dir], sourcesFile: '' }, copilot: { ...config.copilot, provider: 'ollama', model: 'llama3.1:8b' } },
    { capture, whisper });
  t.after(() => runtime.close());
  const events = [];
  runtime.on('event', (event, data) => events.push({ event, data }));
  return { runtime, events, dir };
}

const speak = (runtime, text) => runtime.session.addTranscript({ id: `t-${Math.random()}`, sessionId: runtime.session.id, speaker: 'remote',
  text, at: Date.now(), durationMs: 1000 });

test('runtime: interruptor liga por padrão, vale só na captura, desliga e volta ao padrão ao parar; nada vai ao disco', async t => {
  const { runtime, events, dir } = runtimeFixture(t);
  const antes = readdirSync(dir).sort();
  assert.equal(runtime.status().config.liveContext, true);
  assert.equal(runtime.status().liveContext.enabled, true);
  await runtime.start();
  speak(runtime, 'o conector de streaming entrega quantos eventos por segundo');
  const first = events.filter(e => e.event === 'context');
  assert.equal(first.length, 1);
  assert.equal(first[0].data.sessionId, runtime.session.id);

  assert.deepEqual(runtime.setFeatures({ liveContext: false }).features.liveContext, false);
  assert.equal(runtime.status().liveContext.enabled, false);
  speak(runtime, 'o conector de streaming entrega quantos eventos por segundo outra vez');
  assert.equal(events.filter(e => e.event === 'context').length, 1, 'desligado não emite');

  runtime.setFeatures({ liveContext: true });
  await runtime.stop();
  assert.equal(runtime.status().liveContext.enabled, true, 'volta ao padrão');
  assert.doesNotMatch(JSON.stringify(runtime.minutes('ata')), /fila durável/);
  assert.deepEqual(readdirSync(dir).sort(), antes);
});

test('runtime: com a base vazia o contexto não emite', async t => {
  const { runtime, events, dir } = runtimeFixture(t);
  for (const name of readdirSync(dir)) rmSync(join(dir, name));
  runtime.reloadKnowledge();
  await runtime.start();
  speak(runtime, 'o conector de streaming entrega quantos eventos por segundo');
  assert.equal(events.filter(e => e.event === 'context').length, 0);
});

test('runtime: nova sessão esquece o dedup', async t => {
  const { runtime, events } = runtimeFixture(t);
  await runtime.start();
  const phrase = 'o conector de streaming entrega quantos eventos por segundo';
  speak(runtime, phrase);
  await runtime.discard();
  await runtime.start();
  await new Promise(resolve => setTimeout(resolve, 1600));
  speak(runtime, phrase);
  assert.equal(events.filter(e => e.event === 'context').length, 2);
});

test('retract: fala de eco sai do histórico, da consulta agendada, das referências e libera o dedup', t => {
  const { live, clock, emitted, say } = make(t);
  say('o conector de streaming entrega quantos eventos por segundo', { id: 'a' });
  assert.equal(emitted.length, 1);
  assert.equal(live.recentRefs().length, 1);
  live.retract(['a']);
  assert.equal(live.recentRefs().length, 0, 'o item gerado pela fala retratada não vai ao agente');
  clock.advance(1600);
  say('o conector de streaming entrega quantos eventos por segundo', { id: 'b' });
  assert.equal(emitted.length, 2, 'dedup liberado: o assunto pode aparecer de novo');
  // consulta agendada pelo throttle que só tinha a fala retratada não roda
  say('precisamos revisar o preço do plano enterprise com suporte dedicado', { id: 'c' });
  assert.equal(live.timer !== null, true);
  live.retract(['c']);
  assert.equal(live.timer, null);
  clock.advance(2000);
  assert.equal(emitted.length, 2);
});

test('runtime: retract da sessão chega ao contexto e desligar o interruptor esquece as referências', async t => {
  const { runtime } = runtimeFixture(t);
  await runtime.start();
  speak(runtime, 'o conector de streaming entrega quantos eventos por segundo');
  assert.equal(runtime.liveContext.recentRefs().length, 1);
  const id = runtime.liveContext.recentRefs()[0].entryId;
  runtime.session.retract([id]);
  assert.equal(runtime.liveContext.recentRefs().length, 0);
  await new Promise(resolve => setTimeout(resolve, 1600));
  speak(runtime, 'o conector de streaming entrega quantos eventos por segundo');
  assert.equal(runtime.liveContext.recentRefs().length, 1);
  runtime.setFeatures({ liveContext: false });
  assert.equal(runtime.liveContext.recentRefs().length, 0, 'itens antigos não voltam nem vão para o agente');
});
