import assert from 'node:assert/strict';
import test from 'node:test';
import { InsightEngine } from '../src/insights.js';
import { Copilot } from '../src/copilot.js';

function engine(payload, snippets = []) {
  const value = new InsightEngine({ kbSnippets: 2, maxTokens: 100 },
    { complete: async () => ({ text: JSON.stringify(payload) }) }, { search: () => snippets });
  value.on('error', () => {});
  return value;
}

test('authority sem base é null e número sem suporte nunca chega ao cartão', async () => {
  const value = engine({ headline: 'Garantia de 99%', points: ['SLA 99 horas'], authority: '99 horas', grounded: true });
  const card = await value.brief({ label: 'Fixture', kind: 'tecnico' });
  assert.equal(card.authority, null);
  assert.equal(card.grounded, false);
  assert.doesNotMatch(JSON.stringify({ ...card, at: 0 }), /99/); // `at` e timestamp: pode conter "99"
});

test('citar nome de arquivo e dizer grounded não comprova afirmação inventada', async () => {
  const value = engine({ headline: 'SLA de 99 horas [facts.md]', points: ['SLA de 99 horas [facts.md]'], authority: '99 horas [facts.md]', grounded: true },
    [{ source: 'facts.md', text: 'O limite é 12 eventos por segundo.', id: 'chunk-1', revision: 'rev-1' }]);
  const card = await value.brief({ label: 'Fixture' });
  assert.equal(card.grounded, false);
  assert.equal(card.authority, null);
  assert.deepEqual(card.sources, []);
  assert.doesNotMatch(JSON.stringify({ ...card, at: 0 }), /99/); // `at` e timestamp: pode conter "99"
});

test('trecho literal citado mantém número e referência ao chunk/revisão', async () => {
  // A mesma frase em dois campos aparece uma vez so (0.2.7), entao ela vem so em authority.
  const value = engine({ headline: 'Fixture', points: [], authority: 'O limite é 12 eventos por segundo. [facts.md]' },
    [{ source: 'facts.md', text: 'O limite é 12 eventos por segundo.', id: 'chunk-1', revision: 'rev-1' }]);
  // 0.2.7: o cartao so mostra frase que fala do assunto, entao o rotulo e o do assunto real.
  const card = await value.brief({ label: 'limite de eventos' });
  assert.equal(card.grounded, true);
  assert.match(card.authority, /12/);
  assert.deepEqual(card.evidence[0], { source: 'facts.md', chunkId: 'chunk-1', revision: 'rev-1', quote: 'O limite é 12 eventos por segundo.' });
});

test('copiloto não transmite deltas inventados nem remove a negação da fonte', async () => {
  const deltas = [];
  const kb = { search: () => [{ source: 'facts.md', text: 'Não suporta 12 conexões simultâneas.', id: 'one', revision: 'rev' }] };
  const provider = { stream: async (_prompt, delta) => { delta('Suporta 12 conexões simultâneas. [facts.md]'); return { text: 'Suporta 12 conexões simultâneas. [facts.md]', usage: {} }; } };
  const copilot = new Copilot({ kbSnippets: 1, transcriptWindow: 10 }, kb, { provider });
  const result = await copilot.answer({ question: 'limite?', transcript: [] }, text => deltas.push(text));
  assert.match(result.text, /Não suporta/);
  assert.doesNotMatch(deltas.join(''), /^Suporta/);
  assert.equal(result.evidence[0].quote, 'Não suporta 12 conexões simultâneas.');
});

test('copiloto com promptOrder transcript manda a transcricao antes da base (prefixo estavel, 0.2.11)', async () => {
  const prompts = [];
  const kb = { search: () => [{ source: 'facts.md', text: 'O limite é 12 eventos por segundo.', id: 'one', revision: 'rev' }] };
  const provider = { stream: async (prompt) => { prompts.push(prompt); return { text: 'S1', usage: {} }; } };
  const transcript = [{ speaker: 'remote', text: 'qual o limite de eventos?' }];
  await new Copilot({ kbSnippets: 1, transcriptWindow: 10, promptOrder: 'transcript' }, kb, { provider }).answer({ question: 'limite?', transcript }, () => {});
  await new Copilot({ kbSnippets: 1, transcriptWindow: 10 }, kb, { provider }).answer({ question: 'limite?', transcript }, () => {});
  assert.match(prompts[0].user, /^## TRANSCRICAO RECENTE/);
  assert.match(prompts[1].user, /^## BASE/, 'sem a opcao segue base primeiro');
  assert.equal(prompts[0].system, prompts[1].system, 'o sistema nao muda');
});

test('copiloto com transcriptStep mantem o comeco da transcricao entre perguntas proximas', async () => {
  const prompts = [];
  const kb = { search: () => [{ source: 'facts.md', text: 'O limite é 12 eventos por segundo.', id: 'one', revision: 'rev' }] };
  const provider = { stream: async (prompt) => { prompts.push(prompt.user); return { text: 'S1', usage: {} }; } };
  const meeting = Array.from({ length: 45 }, (_, i) => ({ id: `f${i}`, speaker: 'remote', text: `fala ${i}` }));
  const ancorado = new Copilot({ kbSnippets: 1, transcriptWindow: 40, transcriptStep: 20, promptOrder: 'transcript' }, kb, { provider });
  await ancorado.answer({ question: 'limite?', transcript: meeting }, () => {});
  meeting.push({ id: 'f45', speaker: 'remote', text: 'fala 45' }, { id: 'f46', speaker: 'remote', text: 'fala 46' });
  await ancorado.answer({ question: 'limite?', transcript: meeting }, () => {});
  const primeira = p => p.split('\n')[1];
  assert.equal(primeira(prompts[0]), 'eles: fala 5');
  assert.equal(primeira(prompts[1]), 'eles: fala 5', 'ancorada: mesmo comeco');
  assert.match(prompts[1], /eles: fala 46\n\n## BASE/);
  const deslizante = new Copilot({ kbSnippets: 1, transcriptWindow: 40, promptOrder: 'transcript' }, kb, { provider });
  await deslizante.answer({ question: 'limite?', transcript: meeting }, () => {});
  assert.equal(primeira(prompts[2]), 'eles: fala 7', 'sem step continua deslizando');
});

test('sem base o copiloto recusa sem chamar IA nem divulgar transcrição', async () => {
  let requests = 0;
  const provider = { stream: async () => { requests++; return { text: '99%', usage: {} }; } };
  const copilot = new Copilot({ kbSnippets: 1, transcriptWindow: 10 }, { search: () => [] }, { provider });
  const result = await copilot.answer({ question: 'fixture', transcript: [{ text: 'fixture' }] }, () => {});
  assert.equal(requests, 0);
  assert.match(result.text, /Sem base:/);
});

test('reset cancela briefing e ignora resultado atrasado mesmo se o provedor não cancelar', async () => {
  let release, sentSignal;
  const value = new InsightEngine({ kbSnippets: 1, maxTokens: 100 }, { complete: async (_prompt, options) => {
    sentSignal = options.signal;
    return new Promise(resolve => { release = resolve; });
  } }, { search: () => [{ source: 'facts.md', text: 'Frase literal válida.' }] });
  const pending = value.brief({ label: 'Fixture' });
  value.reset();
  assert.equal(sentSignal.aborted, true);
  release({ text: JSON.stringify({ points: ['Frase literal válida. [facts.md]'] }) });
  assert.equal(await pending, null);
  assert.equal(value.briefings.length, 0);
});

test('radar só acumula afirmações literais da transcrição, com referência ao segmento', async () => {
  const value = engine({ decisions: ['Decisão inventada com 99 horas.', 'Fechado, vamos manter o piloto local.'], commitments: [{ text: 'Fechado, vamos manter o piloto local.', owner: 'eu', due: 'amanhã' }] });
  await value.run([{ id: 'seg-1', speaker: 'remote', text: 'Fechado, vamos manter o piloto local.' }]);
  assert.deepEqual(value.state.decisions.map(x => x.text), ['Fechado, vamos manter o piloto local.']);
  assert.equal(value.state.commitments[0].owner, undefined, 'Vamos não identifica qual parte assumiu o compromisso');
  assert.equal(value.state.commitments[0].due, undefined);
  assert.equal(value.state.decisions[0].evidence[0].chunkId, 'seg-1');
});

test('primeira pessoa no áudio remoto não vira identidade de participante ou owner confirmado', async () => {
  const value = engine({ commitments: [{ text: 'Eu vou enviar a ata.', owner: 'eu' }] });
  await value.run([{ id: 'seg-2', speaker: 'remote', text: 'Eu vou enviar a ata.' }]);
  assert.equal(value.state.commitments[0].owner, undefined);
});
