import assert from 'node:assert/strict';
import test from 'node:test';

import { buildUserPrompt, looksLikeQuestion, transcriptWindow } from '../src/copilot.js';

test('reconhece pergunta com interrogacao', () => {
  assert.ok(looksLikeQuestion('Voces suportam integracao com o ERP legado?'));
});

test('reconhece pergunta sem pontuacao (ASR raramente pontua)', () => {
  const perguntas = [
    'qual o prazo de implantacao disso',
    'como funciona a cobranca no primeiro ano',
    'quantos plateaus tem o programa',
    'da pra integrar com o nosso ITSM atual',
    'me explica como isso conversa com o CSDM',
    'how does the licensing work for this',
  ];
  for (const pergunta of perguntas) {
    assert.ok(looksLikeQuestion(pergunta), `deveria detectar: ${pergunta}`);
  }
});

test('nao confunde afirmacao com pergunta', () => {
  const afirmacoes = [
    'entao a gente fechou o escopo da fase um',
    'perfeito',
    'vou mandar a ata depois da call',
    'ok',
  ];
  for (const frase of afirmacoes) {
    assert.equal(looksLikeQuestion(frase), false, `nao deveria detectar: ${frase}`);
  }
});

test('buildUserPrompt monta base, transcricao e pergunta nessa ordem', () => {
  const prompt = buildUserPrompt({
    question: 'qual o SLA?',
    transcript: [
      { speaker: 'remote', text: 'boa tarde' },
      { speaker: 'me', text: 'boa tarde, vamos comecar' },
    ],
    snippets: [{ source: 'suporte.md', heading: 'SLA', text: 'quatro horas uteis' }],
  });

  const baseIndex = prompt.indexOf('## BASE');
  const transcriptIndex = prompt.indexOf('## TRANSCRICAO RECENTE');
  const questionIndex = prompt.indexOf('## PERGUNTA A RESPONDER AGORA');

  assert.ok(baseIndex >= 0 && transcriptIndex > baseIndex && questionIndex > transcriptIndex);
  assert.match(prompt, /\[suporte\.md\] SLA/);
  assert.match(prompt, /eles: boa tarde/);
  assert.match(prompt, /eu: boa tarde, vamos comecar/);
  assert.ok(prompt.trimEnd().endsWith('qual o SLA?'), 'a pergunta fica por ultimo (delta dinamico)');
});

test('buildUserPrompt com order transcript poe a transcricao antes da base e a pergunta no fim', () => {
  const input = {
    question: 'qual o SLA?',
    transcript: [{ speaker: 'remote', text: 'boa tarde' }],
    snippets: [{ source: 'suporte.md', heading: 'SLA', text: 'quatro horas uteis' }],
  };
  const prompt = buildUserPrompt({ ...input, order: 'transcript' });
  const transcriptIndex = prompt.indexOf('## TRANSCRICAO RECENTE');
  const baseIndex = prompt.indexOf('## BASE');
  assert.ok(transcriptIndex === 0 && baseIndex > transcriptIndex, 'transcricao abre o prompt');
  assert.ok(prompt.trimEnd().endsWith('qual o SLA?'));
  assert.equal(buildUserPrompt({ ...input, transcript: [], order: 'transcript' }).indexOf('## BASE'), 0, 'sem transcricao a base abre');
  assert.equal(buildUserPrompt(input), buildUserPrompt({ ...input, order: 'base' }), 'padrao continua base primeiro');
  const semBase = buildUserPrompt({ ...input, snippets: [], order: 'transcript' });
  assert.match(semBase, /Sem base:/, 'sem base o aviso continua');
  assert.ok(semBase.indexOf('## TRANSCRICAO RECENTE') < semBase.indexOf('## BASE') && semBase.trimEnd().endsWith('qual o SLA?'));
  const vazio = buildUserPrompt({ question: 'x?', transcript: [], snippets: [], order: 'transcript' });
  assert.match(vazio, /^## BASE\n.*Sem base:/);
  assert.ok(vazio.trimEnd().endsWith('x?'));
});

test('buildUserPrompt avisa quando a base nao cobre a pergunta', () => {
  const prompt = buildUserPrompt({ question: 'e o roadmap de 2027?', transcript: [], snippets: [] });
  assert.match(prompt, /Sem base:/);
});

test('recall de pergunta sem "?" contra o corpus de falas', async () => {
  const { readFile } = await import('node:fs/promises');
  const { falas } = JSON.parse(await readFile(new URL('./fixtures/falas-reuniao.json', import.meta.url), 'utf8'));
  const perguntas = falas.filter((fala) => fala.esperado === 'question');
  const perdidas = perguntas.filter((fala) => !looksLikeQuestion(fala.texto)).map((fala) => fala.texto);
  assert.deepEqual(perdidas, []);
  // Fala social / objecao nao pode virar pergunta (resposta paga a toa).
  const falsos = falas.filter((fala) => fala.esperado === 'none' && looksLikeQuestion(fala.texto));
  assert.deepEqual(falsos.map((fala) => fala.texto), []);
});

test('fala sobre a propria reuniao nao dispara pergunta', () => {
  for (const frase of [
    'pode ser na sexta sem problema',
    'como combinamos eu mando a ata depois da call',
    'nao rola hoje eu tenho outra call',
  ]) {
    assert.equal(looksLikeQuestion(frase), false, frase);
  }
  assert.ok(looksLikeQuestion('podemos remarcar essa reuniao?'));
});

const falas = n => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, speaker: 'remote', text: `fala ${i}` }));

test('transcriptWindow com step 0 desliza como antes', () => {
  const entries = falas(50);
  const out = transcriptWindow(entries, { window: 40, step: 0, anchor: entries[3] });
  assert.deepEqual(out.entries, entries.slice(-40));
  assert.equal(out.anchor, null);
});

test('transcriptWindow ancorada: o inicio so anda de step em step e a janela fica entre window e window + step - 1', () => {
  const all = falas(130);
  let anchor = null;
  const starts = [];
  for (let n = 1; n <= all.length; n++) {
    const entries = all.slice(0, n);
    const out = transcriptWindow(entries, { window: 40, step: 20, anchor });
    anchor = out.anchor;
    const start = entries.indexOf(out.entries[0]);
    assert.equal(out.entries.at(-1), entries.at(-1), 'a ultima fala sempre entra');
    assert.ok(out.entries.length >= Math.min(n, 40) && out.entries.length <= 59, `n=${n} tamanho ${out.entries.length}`);
    if (starts.at(-1) !== start) starts.push(start);
  }
  assert.deepEqual(starts, [0, 20, 40, 60, 80], 'inicio anda em saltos de 20');
});

test('transcriptWindow reancora quando a fala ancora some e funciona sem id', () => {
  const all = falas(60);
  const first = transcriptWindow(all, { window: 40, step: 20, anchor: null });
  assert.equal(first.anchor, all[20]);
  const pruned = all.slice(25); // sessao cortou o comeco, a ancora saiu
  const second = transcriptWindow(pruned, { window: 40, step: 20, anchor: first.anchor });
  assert.equal(second.anchor, pruned[0], 'com 35 falas a janela comeca na primeira');
  assert.equal(second.entries.length, 35);
  const semId = all.map(({ speaker, text }) => ({ speaker, text }));
  const a = transcriptWindow(semId.slice(0, 45), { window: 40, step: 20, anchor: null });
  const b = transcriptWindow(semId.slice(0, 50), { window: 40, step: 20, anchor: a.anchor });
  assert.equal(b.entries[0], a.entries[0], 'sem id ancora pelo proprio objeto');
  const outraSessao = transcriptWindow(falas(3).map(e => ({ ...e, id: `novo-${e.id}` })), { window: 40, step: 20, anchor: a.anchor });
  assert.equal(outraSessao.entries.length, 3);
});

test('transcriptWindow: bordas da ancora (limite exato, retract, vazia, janela maior que a lista, id duplicado)', () => {
  const opts = { window: 40, step: 20 };
  const all = falas(80);
  const a = transcriptWindow(all.slice(0, 41), { ...opts, anchor: null });
  assert.equal(a.anchor, all[1]);
  assert.equal(transcriptWindow(all.slice(0, 59), { ...opts, anchor: a.anchor }).anchor, all[1], '58 falas: mantem');
  const salto = transcriptWindow(all.slice(0, 61), { ...opts, anchor: a.anchor });
  assert.equal(salto.entries.length, 40, 'window + step falas: reancora nas ultimas 40');
  assert.equal(salto.anchor, all[21]);
  const semAncora = all.slice(0, 50).filter(e => e !== all[21]);
  assert.equal(transcriptWindow(semAncora, { ...opts, anchor: salto.anchor }).entries.length, 40, 'retract da propria ancora reancora');
  const encolheu = all.slice(0, 50).filter((e, i) => i <= 21 || i >= 45);
  const out = transcriptWindow(encolheu, { ...opts, anchor: all[21] });
  assert.equal(out.entries.length, 27, 'ancora no meio com menos de window falas reancora em length - window');
  assert.equal(out.anchor, encolheu[0]);
  assert.deepEqual(transcriptWindow([], { ...opts, anchor: all[3] }), { entries: [], anchor: null });
  const curta = falas(5);
  assert.equal(transcriptWindow(curta, { window: 40, step: 20, anchor: null }).entries.length, 5);
  const dup = [{ id: 'x', text: '1' }, { id: 'x', text: '2' }, ...falas(3)];
  assert.equal(transcriptWindow(dup, { window: 40, step: 20, anchor: { id: 'x' } }).entries.length, 5, 'id duplicado: primeira ocorrencia');
});
