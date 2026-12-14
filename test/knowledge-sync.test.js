import assert from 'node:assert/strict';
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync,
  symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { KnowledgeBase } from '../src/kb.js';
import { MARKER, containsSecret, loadSourcesConfig, normalizeObsidian, syncSources } from '../src/knowledge-sync.js';
import { run } from '../scripts/knowledge-sync.js';

function env() {
  const dir = mkdtempSync(join(tmpdir(), 'meetly-ks-'));
  const home = join(dir, 'home');
  const root = join(dir, 'base');
  const vault = join(home, 'Vault', 'Area');
  mkdirSync(vault, { recursive: true });
  mkdirSync(root, { recursive: true });
  return { dir, home, root, vault, configFile: join(dir, 'sources.json') };
}

const put = (file, text, ageSeconds = 0) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
  const when = new Date(Date.now() - ageSeconds * 1000);
  utimesSync(file, when, when);
};

function load(e, sources, extra = {}) {
  writeFileSync(e.configFile, JSON.stringify({ version: 1, ...extra, sources }));
  return loadSourcesConfig(e.configFile, { home: e.home, knowledgeRoot: e.root });
}

const source = (e, overrides = {}) => ({ name: 'area', path: e.vault, ...overrides });
const sync = (e, sources, extra) => {
  const loaded = load(e, sources, extra);
  assert.ok(loaded.enabled, loaded.error);
  return syncSources(loaded.config, { knowledgeRoot: e.root });
};
const mirror = (e, name = 'area', confidential = true) => join(e.root, ...(confidential ? ['confidencial'] : []), 'vault', name);

/* --------------------------------------------------------- normalização */

test('normaliza frontmatter, wikilinks, embeds, comentários e dataview', () => {
  const raw = [
    '---', 'tags: [a]', 'aliases: x', '---',
    'Texto com [[Nota Um|apelido]] e [[Plano#Riscos]] e [[Simples]] e [[pasta/Outra]].',
    '![[imagem.png]] e ![alt](img/a.png) ficam fora.',
    '%%comentario\nmultilinha%% visível <!-- oculto --> fim',
    '```dataview', 'TABLE file.name', '```',
    '```js', 'const a = "[[nao-mexe]]"; // <!-- fica -->', '```',
    '', '', '', '', 'depois',
  ].join('\r\n');
  const out = normalizeObsidian(raw, 'Minha Nota');
  assert.ok(out.startsWith('# Minha Nota\n\n'));
  assert.ok(!out.includes('tags:') && !out.includes('---'));
  assert.ok(out.includes('Texto com apelido e Plano — Riscos e Simples e Outra.'));
  assert.ok(!out.includes('imagem.png') && !out.includes('img/a.png'));
  assert.ok(!out.includes('comentario') && !out.includes('oculto'));
  assert.ok(out.includes('visível  fim'));
  assert.ok(!out.includes('dataview') && !out.includes('TABLE'));
  assert.ok(out.includes('const a = "[[nao-mexe]]"; // <!-- fica -->'));
  assert.ok(!out.includes('\r'));
  assert.ok(!/\n{4,}/.test(out));
  assert.ok(/depois\n$/.test(out));
});

test('mantém o H1 existente, não duplica e trata bloco de seção e bloco com ^', () => {
  assert.equal(normalizeObsidian('# Título\n\ncorpo', 'arquivo'), '# Título\n\ncorpo\n');
  assert.equal(normalizeObsidian('---\na: 1\n---\n# Já tem\ncorpo', 'x'), '# Já tem\ncorpo\n');
  assert.equal(normalizeObsidian('## Sub\ncorpo', 'arq').split('\n')[0], '# arq');
  assert.equal(normalizeObsidian('ver [[Nota#^bloco]] e [[#Seção local]]', 'n').split('\n')[2], 'ver Nota e Seção local');
  assert.equal(normalizeObsidian('', 'vazio'), '# vazio\n');
});

/* --------------------------------------------------------------- segredo */

test('containsSecret acerta credenciais e ignora texto comum', () => {
  const positives = [
    `chave ${'sk-ant'}-api03-abcdef`, `${'sk'}-${'a'.repeat(24)}`, `${'ghp'}_abcdefghijklmnop`, `${'github_pat'}_11ABC`, `${'xoxb'}-123-456`,
    `${'AKIA'}${'A1'.repeat(8)}`, `-----${'BEGIN RSA PRIVATE KEY'}-----`, 'password: hunter2hunter2', 'API_KEY=abcdefgh1234', 'Senha = 12345678x',
  ];
  for (const text of positives) assert.equal(containsSecret(text), true, text.slice(0, 12));
  const negatives = [
    'O token de acesso é renovado todo mês', 'senha forte é recomendada', 'secret: curto', 'sk-curto', 'a api key fica no cofre',
  ];
  for (const text of negatives) assert.equal(containsSecret(text), false, text);
});

/* ---------------------------------------------------------------- config */

test('config: ausente desliga sem erro; padrões e normalização', () => {
  const e = env();
  const missing = loadSourcesConfig(join(e.dir, 'nao-existe.json'), { home: e.home, knowledgeRoot: e.root });
  assert.deepEqual([missing.enabled, missing.missing, missing.error], [false, true, undefined]);
  const ok = load(e, [{ name: 'a-1', path: '~/Vault/Area' }]);
  assert.equal(ok.enabled, true);
  assert.equal(ok.config.sources[0].path, e.vault);
  assert.equal(ok.config.sources[0].confidential, true);
  assert.deepEqual([ok.config.maxFiles, ok.config.maxBytes, ok.config.intervalMinutes], [400, 3_000_000, 5]);
});

test('config inválida desliga com mensagem em português', () => {
  const e = env();
  const cases = [
    [[{ name: 'Maiusculo', path: e.vault }], {}, /Nome de fonte/],
    [[{ name: 'a', path: e.vault }, { name: 'a', path: e.vault }], {}, /repetido/],
    [[{ name: 'a', path: 'relativo/x' }], {}, /absoluto/],
    [[{ name: 'a', path: e.vault, confidential: 'sim' }], {}, /verdadeiro ou falso/],
    [[{ name: 'a', path: e.vault, include: ['a/b'] }], {}, /include/],
    [[{ name: 'a', path: e.vault, maxFiles: 0 }], {}, /maxFiles/],
    [[{ name: 'a', path: e.vault }], { maxFiles: 451 }, /maxFiles/],
    [[{ name: 'a', path: e.vault }], { maxBytes: 3_200_001 }, /maxBytes/],
    [[{ name: 'a', path: e.vault }], { intervalMinutes: 61 }, /intervalMinutes/],
    [[{ name: 'a', path: e.vault }], { intervalMinutes: 0 }, /intervalMinutes/],
    [[], {}, /sources/],
  ];
  for (const [sources, extra, pattern] of cases) {
    const result = load(e, sources, extra);
    assert.equal(result.enabled, false);
    assert.match(result.error, pattern);
  }
  writeFileSync(e.configFile, '{nao json');
  assert.match(loadSourcesConfig(e.configFile, { home: e.home, knowledgeRoot: e.root }).error, /JSON/);
  writeFileSync(e.configFile, JSON.stringify({ version: 2, sources: [] }));
  assert.match(loadSourcesConfig(e.configFile, { home: e.home, knowledgeRoot: e.root }).error, /version/);
});

test('config recusa caminho dentro da base, que contém a base, symlink e arquivo', () => {
  const e = env();
  mkdirSync(join(e.root, 'interno'));
  assert.match(load(e, [{ name: 'a', path: join(e.root, 'interno') }]).error, /dentro da base/);
  assert.match(load(e, [{ name: 'a', path: e.root }]).error, /dentro da base/);
  assert.match(load(e, [{ name: 'a', path: e.dir }]).error, /dentro da base/);
  const link = join(e.dir, 'link');
  symlinkSync(e.vault, link);
  assert.match(load(e, [{ name: 'a', path: link }]).error, /link simbólico/);
  put(join(e.dir, 'arquivo.md'), 'x');
  assert.match(load(e, [{ name: 'a', path: join(e.dir, 'arquivo.md') }]).error, /pasta/);
  const viaLink = join(e.dir, 'rootlink');
  symlinkSync(e.root, viaLink);
  assert.match(load(e, [{ name: 'a', path: join(viaLink, 'interno') }]).error, /dentro da base/);
});

/* --------------------------------------------------------------- seleção */

test('seleção: include, exclude, dotdirs, anexos, extensões e symlink', () => {
  const e = env();
  put(join(e.vault, 'Projetos', 'plano.md'), '# Plano\nalvo');
  put(join(e.vault, 'Projetos', 'LinkedIn Content', 'post.md'), 'fora');
  put(join(e.vault, 'Outros', 'x.md'), 'nao entra por include');
  put(join(e.vault, 'Projetos', '.obsidian', 'cfg.md'), 'oculto');
  put(join(e.vault, 'Projetos', 'attachments', 'a.md'), 'anexo');
  put(join(e.vault, 'Projetos', '_attachments', 'a.md'), 'anexo');
  put(join(e.vault, 'Projetos', 'img.png'), 'binario');
  put(join(e.vault, 'Projetos', 'nota.txt'), 'texto');
  put(join(e.vault, 'Projetos', 'DRAFT-1.md'), 'rascunho');
  put(join(e.dir, 'segredo-fora.md'), 'fora do vault');
  symlinkSync(join(e.dir, 'segredo-fora.md'), join(e.vault, 'Projetos', 'link.md'));
  symlinkSync(join(e.dir, 'home'), join(e.vault, 'Projetos', 'pasta-link'));
  const report = sync(e, [source(e, { include: ['proj*'], exclude: ['linkedin content', 'draft-*'] })]);
  const dest = mirror(e);
  assert.ok(existsSync(join(dest, 'Projetos', 'plano.md')));
  assert.ok(existsSync(join(dest, 'Projetos', 'nota.txt')));
  for (const rel of ['Outros/x.md', 'Projetos/LinkedIn Content/post.md', 'Projetos/.obsidian/cfg.md', 'Projetos/attachments/a.md',
    'Projetos/_attachments/a.md', 'Projetos/img.png', 'Projetos/link.md', 'Projetos/DRAFT-1.md']) {
    assert.equal(existsSync(join(dest, rel)), false, rel);
  }
  assert.equal(report.files, 2);
  assert.ok(report.skipped.excluded >= 4);
});

test('seleção: arquivo grande, hardlink e segredo são pulados e contados', () => {
  const e = env();
  put(join(e.vault, 'grande.md'), 'x'.repeat(262145));
  put(join(e.vault, 'ok.md'), '# Ok\ncorpo');
  put(join(e.vault, 'cred.md'), `# Cred\nANTHROPIC ${'sk-ant-'}api03-segredo-valor`);
  put(join(e.dir, 'original.md'), 'hardlink');
  linkSync(join(e.dir, 'original.md'), join(e.vault, 'hard.md'));
  const report = sync(e, [source(e)]);
  assert.equal(report.skipped.tooLarge, 1);
  assert.equal(report.skipped.secret, 1);
  assert.equal(report.files, 1);
  assert.ok(!existsSync(join(mirror(e), 'cred.md')));
  assert.ok(!JSON.stringify(report).includes('segredo-valor'));
});

test('seleção: mais recente primeiro dentro do orçamento da fonte e global', () => {
  const e = env();
  put(join(e.vault, 'velho.md'), '# Velho\nconteudo', 300);
  put(join(e.vault, 'meio.md'), '# Meio\nconteudo', 200);
  put(join(e.vault, 'novo.md'), '# Novo\nconteudo', 100);
  const bySource = sync(e, [source(e, { maxFiles: 2 })]);
  assert.equal(bySource.skipped.budget, 1);
  assert.ok(existsSync(join(mirror(e), 'novo.md')) && existsSync(join(mirror(e), 'meio.md')));
  assert.ok(!existsSync(join(mirror(e), 'velho.md')), 'o mais antigo sai quando o orçamento estoura');
  const byBytes = sync(e, [source(e, { maxBytes: 20 })]);
  assert.equal(byBytes.files, 1);
  assert.ok(existsSync(join(mirror(e), 'novo.md')));
  assert.ok(!existsSync(join(mirror(e), 'meio.md')), 'desselecionado é removido do destino');
  const global = sync(e, [source(e, { name: 'um' }), source(e, { name: 'dois' })], { maxFiles: 4 });
  assert.equal(global.files, 4);
  assert.equal(global.sources[1].files, 1);
});

/* --------------------------------------------------------------- espelho */

test('espelho: adiciona, atualiza, remove e não reescreve o que não mudou', () => {
  const e = env();
  put(join(e.vault, 'a.md'), '# A\num');
  put(join(e.vault, 'sub', 'b.md'), '[[Alvo|Rótulo]] dois');
  const first = sync(e, [source(e)]);
  assert.deepEqual([first.added, first.updated, first.removed, first.changed, first.ok], [2, 0, 0, true, true]);
  assert.equal(readFileSync(join(mirror(e), 'sub', 'b.md'), 'utf8'), '# b\n\nRótulo dois\n');
  const untouched = lstatSync(join(mirror(e), 'a.md')).ino;
  const again = sync(e, [source(e)]);
  assert.deepEqual([again.added, again.updated, again.removed, again.changed], [0, 0, 0, false]);
  assert.equal(lstatSync(join(mirror(e), 'a.md')).ino, untouched);
  put(join(e.vault, 'a.md'), '# A\nalterado e maior');
  rmSync(join(e.vault, 'sub'), { recursive: true });
  put(join(e.vault, 'c.md'), '# C\nnovo');
  const third = sync(e, [source(e)]);
  assert.deepEqual([third.added, third.updated, third.removed], [1, 1, 1]);
  assert.ok(!existsSync(join(mirror(e), 'sub')), 'pasta vazia é podada');
  assert.match(readFileSync(join(mirror(e), 'a.md'), 'utf8'), /alterado e maior/);
  const marker = JSON.parse(readFileSync(join(mirror(e), MARKER), 'utf8'));
  assert.deepEqual(Object.keys(marker.files).sort(), ['a.md', 'c.md']);
  assert.equal(marker.files['a.md'].sha256.length, 64);
});

test('espelho: cópia apagada por fora é restaurada', () => {
  const e = env();
  put(join(e.vault, 'a.md'), '# A\num');
  sync(e, [source(e)]);
  rmSync(join(mirror(e), 'a.md'));
  const report = sync(e, [source(e)]);
  assert.equal(existsSync(join(mirror(e), 'a.md')), true);
  assert.equal(report.updated, 1);
});

test('espelho: destino público vs confidencial e permissões 0600/0700', () => {
  const e = env();
  put(join(e.vault, 'sub', 'a.md'), '# A\num');
  sync(e, [source(e, { name: 'priv' }), source(e, { name: 'pub', confidential: false })]);
  assert.ok(existsSync(join(e.root, 'confidencial', 'vault', 'priv', 'sub', 'a.md')));
  assert.ok(existsSync(join(e.root, 'vault', 'pub', 'sub', 'a.md')));
  for (const path of [join(e.root, 'confidencial'), join(e.root, 'confidencial', 'vault', 'priv'), join(e.root, 'confidencial', 'vault', 'priv', 'sub'), join(e.root, 'vault', 'pub')]) {
    assert.equal(lstatSync(path).mode & 0o777, 0o700, path);
  }
  for (const path of [join(e.root, 'confidencial', 'vault', 'priv', 'sub', 'a.md'), join(e.root, 'vault', 'pub', MARKER)]) {
    assert.equal(lstatSync(path).mode & 0o777, 0o600, path);
    assert.equal(lstatSync(path).nlink, 1);
  }
});

test('espelho: o índice enxerga a cópia e respeita confidencialidade', () => {
  const e = env();
  put(join(e.vault, 'cmdb.md'), '# CMDB\nplateaus de fundação do programa');
  sync(e, [source(e)]);
  const closed = new KnowledgeBase([e.root], 800, false);
  closed.load();
  assert.equal(closed.search('plateaus fundação').length, 0);
  const open = new KnowledgeBase([e.root], 800, true);
  assert.ok(open.load() >= 1);
  assert.match(open.search('plateaus fundação')[0].source, /vault[/\\]area[/\\]cmdb\.md$/);
});

test('espelho: destino sem marcador não é tocado; as outras fontes seguem', () => {
  const e = env();
  put(join(e.vault, 'a.md'), '# A\num');
  const foreign = mirror(e, 'area');
  mkdirSync(foreign, { recursive: true });
  put(join(foreign, 'meu.md'), 'material do usuário');
  const other = join(e.dir, 'outra');
  put(join(other, 'z.md'), '# Z\nok');
  const report = sync(e, [source(e), { name: 'outra', path: other }]);
  assert.equal(report.sources[0].status, 'error');
  assert.match(report.sources[0].error, /não pertence/);
  assert.equal(report.sources[1].status, 'ok');
  assert.equal(readFileSync(join(foreign, 'meu.md'), 'utf8'), 'material do usuário');
  assert.equal(existsSync(join(foreign, 'a.md')), false);
  assert.equal(existsSync(join(foreign, MARKER)), false);
  assert.equal(report.ok, false);
});

test('espelho: marcador adulterado com caminho fora não apaga nada e vira erro', () => {
  const e = env();
  put(join(e.vault, 'a.md'), '# A\num');
  sync(e, [source(e)]);
  put(join(e.root, 'precioso.md'), 'não apague');
  const marker = JSON.parse(readFileSync(join(mirror(e), MARKER), 'utf8'));
  marker.files['../../../precioso.md'] = { mtimeMs: 1, size: 1, bytes: 1, sha256: 'x' };
  writeFileSync(join(mirror(e), MARKER), JSON.stringify(marker));
  const report = sync(e, [source(e)]);
  assert.equal(report.sources[0].status, 'error');
  assert.equal(readFileSync(join(e.root, 'precioso.md'), 'utf8'), 'não apague');
});

test('espelho: fonte indisponível mantém a última cópia e se recupera depois', () => {
  const e = env();
  put(join(e.vault, 'a.md'), '# A\num');
  sync(e, [source(e)]);
  const hidden = `${e.vault}-oculto`;
  renameSync(e.vault, hidden);
  const gone = sync(e, [source(e)]);
  assert.equal(gone.sources[0].status, 'unavailable');
  assert.equal(gone.files, 1);
  assert.equal(gone.removed, 0);
  assert.equal(gone.changed, false);
  assert.ok(existsSync(join(mirror(e), 'a.md')));
  mkdirSync(e.vault);
  const empty = sync(e, [source(e)]);
  assert.equal(empty.sources[0].status, 'unavailable', 'ponto de montagem vazio não apaga a cópia');
  assert.ok(existsSync(join(mirror(e), 'a.md')));
  rmSync(e.vault, { recursive: true });
  renameSync(hidden, e.vault);
  assert.equal(sync(e, [source(e)]).sources[0].status, 'ok');
});


test('espelho: pasta ilegível mantém a cópia (nada de remoção por leitura parcial)', { skip: process.getuid?.() === 0 }, () => {
  const e = env();
  put(join(e.vault, 'sub', 'b.md'), '# B\num');
  put(join(e.vault, 'a.md'), '# A\num');
  sync(e, [source(e)]);
  chmodSync(join(e.vault, 'sub'), 0o000);
  try {
    const report = sync(e, [source(e)]);
    assert.equal(report.sources[0].status, 'unavailable');
    assert.equal(report.removed, 0);
    assert.ok(existsSync(join(mirror(e), 'sub', 'b.md')));
  } finally { chmodSync(join(e.vault, 'sub'), 0o700); }
});

test('espelho: fonte removida da config apaga só diretório com marcador', () => {
  const e = env();
  put(join(e.vault, 'a.md'), '# A\num');
  const other = join(e.dir, 'outra');
  put(join(other, 'z.md'), '# Z\nok');
  sync(e, [source(e), { name: 'outra', path: other, confidential: false }]);
  const manual = join(e.root, 'confidencial', 'vault', 'manual');
  mkdirSync(manual, { recursive: true });
  put(join(manual, 'meu.md'), 'sem marcador');
  put(join(e.root, 'notas.md'), 'manual na raiz');
  const report = sync(e, [source(e)]);
  assert.equal(existsSync(join(e.root, 'vault', 'outra')), false);
  assert.equal(report.removed, 1);
  assert.equal(existsSync(manual), true);
  assert.equal(existsSync(join(e.root, 'notas.md')), true);
  assert.equal(existsSync(mirror(e)), true);
});

test('espelho: mudar confidencial move a cópia e remove a antiga', () => {
  const e = env();
  put(join(e.vault, 'a.md'), '# A\num');
  sync(e, [source(e)]);
  sync(e, [source(e, { confidential: false })]);
  assert.equal(existsSync(mirror(e, 'area', true)), false);
  assert.equal(existsSync(join(mirror(e, 'area', false), 'a.md')), true);
});

test('config inválida não apaga nada (loadSourcesConfig falha antes do sync)', () => {
  const e = env();
  put(join(e.vault, 'a.md'), '# A\num');
  sync(e, [source(e)]);
  const bad = load(e, [source(e, { path: join(e.root, 'x') })]);
  assert.equal(bad.enabled, false);
  assert.equal(existsSync(join(mirror(e), 'a.md')), true);
});

test('espelho: destino com symlink no caminho é recusado', () => {
  const e = env();
  put(join(e.vault, 'a.md'), '# A\num');
  const outside = join(e.dir, 'fora');
  mkdirSync(outside);
  symlinkSync(outside, join(e.root, 'confidencial'));
  const report = sync(e, [source(e)]);
  assert.equal(report.sources[0].status, 'error');
  assert.deepEqual(readdirSync(outside), []);
});

test('syncSources dry-run não escreve e lista o que entraria', () => {
  const e = env();
  put(join(e.vault, 'a.md'), '# A\num');
  const loaded = load(e, [source(e)]);
  const report = syncSources(loaded.config, { knowledgeRoot: join(e.dir, 'base-nova'), dryRun: true });
  assert.equal(report.dryRun, true);
  assert.deepEqual(report.sources[0].listing.map(item => item.path), ['a.md']);
  assert.equal(existsSync(join(e.dir, 'base-nova')), false);
});

/* ------------------------------------------------------------------- CLI */

test('CLI: relatório, dry-run e exit 2 em config inválida', () => {
  const e = env();
  put(join(e.vault, 'a.md'), '# A\num');
  writeFileSync(e.configFile, JSON.stringify({ version: 1, sources: [{ name: 'area', path: e.vault }] }));
  let output = '';
  const out = text => { output += text; };
  assert.equal(run(['--config', e.configFile, '--root', e.root, '--dry-run'], { home: e.home, out }), 0);
  assert.equal(JSON.parse(output).sources[0].listing[0].path, 'a.md');
  assert.equal(existsSync(mirror(e)), false);
  output = '';
  assert.equal(run(['--config', e.configFile, '--root', e.root], { home: e.home, out }), 0);
  assert.equal(JSON.parse(output).added, 1);
  writeFileSync(e.configFile, '{ruim');
  output = '';
  assert.equal(run(['--config', e.configFile, '--root', e.root], { home: e.home, out }), 2);
  assert.match(JSON.parse(output).error, /JSON/);
  assert.equal(run(['--config', e.configFile], { home: e.home, out }), 2);
  assert.equal(existsSync(join(mirror(e), 'a.md')), true);
});

/* ------------------------------------------- revisão independente */

const size = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && !entry.name.startsWith('.'))
  .reduce((sum, entry) => sum + lstatSync(join(entry.parentPath, entry.name)).size, 0);

test('credenciais realistas (JSON, negrito, sufixo, Bearer, JWT, tokens de provedores, URL) são pegas', () => {
  const positives = [
    '"password": "hunter2hunter2"', '**Senha**: Abc12345xyz', 'SECRET_KEY=abcd1234efgh5678', 'senha do banco: Abcd1234xyz',
    'Authorization: Bearer abcdef1234567890', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc', `sk_live_${'a1'.repeat(10)}`,
    `gho_${'a1'.repeat(10)}`, `ghs_${'a1'.repeat(10)}`, `AIza${'a1B'.repeat(12)}`, `glpat-${'a1'.repeat(12)}`,
    'postgres://admin:S3cretPass99@host/app',
  ];
  for (const text of positives) assert.equal(containsSecret(text), true, text.slice(0, 14));
});

test('texto comum sobre campos não vira falso positivo de segredo', () => {
  const negatives = [
    'Token: obrigatório no header', 'Senha: obrigatória', 'secret: not-needed-here', 'password: required',
    'risk-assessmentframeworkdocumentation', 'https://exemplo.com/docs', 'Bearer authentication',
  ];
  for (const text of negatives) assert.equal(containsSecret(text), false, text);
});

test('orçamento global: cópia mantida de fonte indisponível é reservada antes das outras fontes', () => {
  const e = env();
  const other = join(e.dir, 'outra');
  const sources = [source(e, { name: 'a' }), source(e, { name: 'b', path: other })];
  for (let i = 0; i < 3; i++) put(join(e.vault, `a${i}.md`), 'x'.repeat(300));
  for (let i = 0; i < 2; i++) put(join(other, `b${i}.md`), 'y'.repeat(300));
  const first = sync(e, sources, { maxBytes: 2000 });
  assert.equal(first.files, 5);
  renameSync(other, join(e.dir, 'sumiu'));
  for (let i = 3; i < 9; i++) put(join(e.vault, `a${i}.md`), 'x'.repeat(300));
  const second = sync(e, sources, { maxBytes: 2000 });
  const byName = Object.fromEntries(second.sources.map(entry => [entry.name, entry]));
  assert.equal(byName.b.status, 'unavailable');
  assert.equal(byName.b.files, 2, 'cópia retida de B continua inteira');
  assert.ok(second.bytes <= 2000, `total ${second.bytes}`);
  assert.ok(size(join(e.root, 'confidencial', 'vault')) <= 2000, 'o disco também respeita o teto');
  assert.ok(byName.a.skipped.budget > 0);
});

test('fonte que só tem dotfiles não apaga a cópia inteira', () => {
  const e = env();
  for (const name of ['a', 'b', 'c']) put(join(e.vault, `${name}.md`), `# ${name}\ntexto ${name}`);
  assert.equal(sync(e, [source(e)]).files, 3);
  for (const name of readdirSync(e.vault)) rmSync(join(e.vault, name));
  writeFileSync(join(e.vault, '.stfolder'), '');
  writeFileSync(join(e.vault, '.DS_Store'), '');
  const report = sync(e, [source(e)]);
  assert.equal(report.sources[0].status, 'unavailable');
  assert.equal(report.removed, 0);
  assert.equal(readdirSync(mirror(e)).filter(name => name.endsWith('.md')).length, 3);
});

test('falha no meio da gravação: o arquivo novo já consta no manifesto e é removido depois; erro não vaza caminho', (t) => {
  if (process.getuid?.() === 0) return t.skip('root ignora permissões');
  const e = env();
  put(join(e.vault, 'sub', 'velho.md'), '# velho\ntexto velho', 100);
  sync(e, [source(e)]);
  const sub = join(mirror(e), 'sub');
  put(join(e.vault, 'novo.md'), '# novo\ntexto novo', 5);
  put(join(e.vault, 'sub', 'outro.md'), '# outro\ntexto outro', 10);
  chmodSync(sub, 0o500);
  let report;
  try { report = sync(e, [source(e)]); } finally { chmodSync(sub, 0o700); }
  assert.equal(report.sources[0].status, 'error');
  assert.equal(report.sources[0].error, 'Sem permissão para gravar a cópia; a última cópia foi mantida.');
  assert.equal(report.sources[0].error.includes(e.dir), false);
  assert.ok(existsSync(join(mirror(e), 'novo.md')), 'gravado antes da falha');
  const marker = JSON.parse(readFileSync(join(mirror(e), MARKER), 'utf8'));
  assert.ok('novo.md' in marker.files, 'manifesto conhece o arquivo já gravado');
  rmSync(join(e.vault, 'novo.md'));
  sync(e, [source(e)]);
  assert.equal(existsSync(join(mirror(e), 'novo.md')), false, 'cópia órfã não fica para trás');
});
