import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { KnowledgeBase, isConfidential, splitMarkdown, tokenize } from '../src/kb.js';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'meetly-kb-'));
  writeFileSync(
    join(dir, 'cmdb.md'),
    '# Plateaus do CMDB\nO programa de CMDB tem quatro plateaus: fundacao, fonte unica, conexao negocio e excelencia.\n',
  );
  writeFileSync(
    join(dir, 'precos.md'),
    '# Modelo de cobranca\nO setup e cobrado uma vez e a mensalidade cobre suporte e evolucao.\n',
  );
  mkdirSync(join(dir, 'processo'));
  writeFileSync(
    join(dir, 'processo', 'suporte.md'),
    '# SLA\nO SLA de resposta para incidente critico e de quatro horas uteis.\n',
  );
  return dir;
}

test('tokenize tira palavras de função e mantém o assunto', () => {
  assert.deepEqual(tokenize('Como fica a governança e quem aprova isso antes, então?'), ['governanca', 'aprova']);
  assert.deepEqual(tokenize('What is the CMDB health and how does Discovery work with it?'), ['cmdb', 'health', 'discovery', 'work']);
});

test('tokenize não apaga termo que pode ser assunto (nome do produto, RH "Gente", SEM, out-of-box)', () => {
  const tokens = tokenize('O que a Deixa faz? Gente e Gestão no SEM; can we run Discovery out of the box, like before?');
  for (const term of ['deixa', 'gente', 'gestao', 'sem', 'run', 'discovery', 'out', 'box', 'like']) assert.ok(tokens.includes(term), term);
  assert.deepEqual(tokenize('datacenter em São Paulo'), ['datacenter', 'sao', 'paulo']);
});

test('pergunta só com palavra de função (auxiliar, modal, sim/não) não vira termo de busca', () => {
  assert.deepEqual(tokenize('Can you? Will it, not just all from here. Sim, vamos ver, pode ser.'), ['here']);
  assert.deepEqual(tokenize('sim, a gente vai ver isso'), ['gente']);
});

test('tokenize remove acento, stopword e token curto', () => {
  const tokens = tokenize('A implantação do CMDB e da governança');
  assert.ok(tokens.includes('implantacao'));
  assert.ok(tokens.includes('cmdb'));
  assert.ok(tokens.includes('governanca'));
  assert.ok(!tokens.includes('a'));
  assert.ok(!tokens.includes('do'));
});

test('splitMarkdown separa por cabecalho e preserva o titulo', () => {
  const chunks = splitMarkdown('# Um\ncorpo um\n\n## Dois\ncorpo dois', 5000);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].heading, 'Um');
  assert.equal(chunks[1].heading, 'Dois');
  assert.match(chunks[1].text, /corpo dois/);
});

test('splitMarkdown quebra secao longa mantendo o cabecalho', () => {
  const paragraph = 'x'.repeat(300);
  const section = `# Grande\n${Array.from({ length: 10 }, () => paragraph).join('\n\n')}`;
  const chunks = splitMarkdown(section, 700);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.equal(chunk.heading, 'Grande');
    assert.ok(chunk.text.length <= 1200, `chunk grande demais: ${chunk.text.length}`);
  }
});

test('load varre subdiretorios e indexa todos os arquivos', () => {
  const base = new KnowledgeBase([fixture()], 1400);
  const count = base.load();
  assert.equal(count, 3);
});

test('search ranqueia o trecho certo para a pergunta', () => {
  const base = new KnowledgeBase([fixture()], 1400);
  base.load();

  const plateaus = base.search('quantos plateaus tem o programa de CMDB?', 3);
  assert.ok(plateaus.length > 0);
  assert.equal(plateaus[0].source, 'cmdb.md');

  const sla = base.search('qual o SLA de incidente critico?', 3);
  assert.equal(sla[0].source, join('processo', 'suporte.md'));
});

test('search respeita o limite e ignora consulta sem termo util', () => {
  const base = new KnowledgeBase([fixture()], 1400);
  base.load();
  assert.ok(base.search('cmdb suporte cobranca', 1).length <= 1);
  assert.deepEqual(base.search('de e a', 3), []);
});

test('base vazia nao quebra a busca', () => {
  const base = new KnowledgeBase([join(tmpdir(), 'meetly-inexistente')], 1400);
  assert.equal(base.load(), 0);
  assert.deepEqual(base.search('qualquer coisa', 3), []);
});

test('material confidencial fica fora do indice por padrao', () => {
  const dir = fixture();
  mkdirSync(join(dir, 'confidencial'));
  // Termo exclusivo: se aparecer na busca, veio mesmo do arquivo confidencial.
  writeFileSync(join(dir, 'confidencial', 'conta.md'), '# Ambiente\nO gargalo esta no processo Sayumi.\n');

  const bloqueado = new KnowledgeBase([dir], 1400, false);
  bloqueado.load();
  assert.equal(bloqueado.skippedConfidential, 1);
  assert.deepEqual(bloqueado.search('qual o gargalo do Sayumi', 3), [], 'nao indexa, logo nao recupera');

  const liberado = new KnowledgeBase([dir], 1400, true);
  liberado.load();
  assert.equal(liberado.skippedConfidential, 0);
  assert.equal(liberado.search('qual o gargalo do Sayumi', 3)[0].source, join('confidencial', 'conta.md'));
});

test('confidencial em subpasta aninhada tambem e barrado', () => {
  const dir = fixture();
  mkdirSync(join(dir, 'confidencial'), { recursive: true });
  mkdirSync(join(dir, 'confidencial', 'cliente'), { recursive: true });
  writeFileSync(join(dir, 'confidencial', 'cliente', 'x.md'), '# Segredo\nvalor sensivel.\n');

  const base = new KnowledgeBase([dir], 1400, false);
  base.load();
  assert.equal(base.skippedConfidential, 1);
});

test('isConfidential olha o caminho, nao o nome do arquivo', () => {
  assert.equal(isConfidential('confidencial/conta.md'), true);
  assert.equal(isConfidential('confidencial/cliente/x.md'), true);
  assert.equal(isConfidential('produto/confidencial/y.md'), true);
  assert.equal(isConfidential('meu-confidencial.md'), false, 'nome parecido nao conta');
  assert.equal(isConfidential('publico.md'), false);
});

test('KB não segue symlinks de arquivo, diretório, ciclo ou raiz', () => {
  const root = fixture();
  const outside = mkdtempSync(join(tmpdir(), 'meetly-outside-'));
  writeFileSync(join(outside, 'secret.md'), '# Fixture\ncanarioforadaraiz');
  symlinkSync(join(outside, 'secret.md'), join(root, 'alias.md'));
  symlinkSync(outside, join(root, 'alias-dir'));
  // The previous implementation follows the external directory, proving the leak.
  const kb = new KnowledgeBase([root], 1400, false);
  kb.load();
  assert.deepEqual(kb.search('canarioforadaraiz'), []);
  symlinkSync(root, join(root, 'cycle'));
  assert.equal(kb.load(), 3);
  const rootAlias = join(outside, 'root');
  symlinkSync(root, rootAlias);
  assert.equal(new KnowledgeBase([rootAlias], 1400).load(), 0);
});

test('KB rejeita hardlink, arquivo grande e UTF-8 inválido e preserva revisão da fonte', () => {
  const root = fixture();
  const outside = mkdtempSync(join(tmpdir(), 'meetly-outside-'));
  writeFileSync(join(outside, 'secret.md'), 'canariolink');
  linkSync(join(outside, 'secret.md'), join(root, 'alias.md'));
  writeFileSync(join(root, 'huge.md'), 'canariogrande '.repeat(100));
  writeFileSync(join(root, 'invalid.md'), Buffer.from([0xff, 0xfe, 0x61]));
  const kb = new KnowledgeBase([root], 1400, false, { maxFileBytes: 512 });
  kb.load();
  assert.deepEqual(kb.search('canariolink canariogrande'), []);
  assert.equal(kb.chunks.length, 3);
  const first = kb.search('CMDB')[0];
  assert.match(first.revision, /^[a-f0-9]{64}$/);
  assert.ok(first.id);
});

test('um parágrafo sem quebras respeita o limite de chunk e pasta confidencial ignora caixa', () => {
  assert.ok(splitMarkdown('x'.repeat(10000), 1400).every(x => x.text.length <= 1400));
  assert.equal(isConfidential('Confidencial/cliente.md'), true);
});
