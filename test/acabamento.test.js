// Bloco 4: acabamento — tokens e contraste, acentos, controles, rolagem do radar, acessibilidade e app nativo.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

import {
  anchoredScrollTop, collapseLabel, count, exportView, insightsSummary, isNearEnd, plural, radarMetaLine, resumeLabel,
  showNewCardNotice, statusLine, stripCitations, transcriptEmptyText,
} from '../web/meeting-ui.js';

const raiz = new URL('..', import.meta.url);
const ler = (caminho) => readFileSync(new URL(caminho, raiz), 'utf8');
const css = ler('web/styles.css');
const html = ler('web/index.html');
const app = ler('web/app.js');
const design = ler('DESIGN.md');

// --- tokens: o CSS só usa o que o DESIGN.md declara, e o contraste é medido sobre os valores reais ---

function block(text, abre) {
  const inicio = text.indexOf(abre);
  assert.notEqual(inicio, -1, abre);
  let nivel = 0;
  for (let i = text.indexOf('{', inicio); i < text.length; i += 1) {
    if (text[i] === '{') nivel += 1;
    if (text[i] === '}' && --nivel === 0) return { corpo: text.slice(text.indexOf('{', inicio) + 1, i), fim: i + 1, inicio };
  }
  throw new Error(`bloco sem fim: ${abre}`);
}
const declaracoes = (corpo) => Object.fromEntries([...corpo.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));

const escuro = declaracoes(block(css, ':root {').corpo);
const claroMedia = block(css, '@media (prefers-color-scheme: light)');
const claro = { ...escuro, ...declaracoes(claroMedia.corpo) };

function luminancia(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contraste(a, b) {
  const [x, y] = [luminancia(a), luminancia(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

test('DESIGN.md é a fonte dos tokens novos e o CSS os declara nos dois temas', () => {
  for (const token of ['--border-strong', '--on-accent', '--on-danger', '--warning', '--motion-fast', '--target-sm']) {
    assert.ok(escuro[token], `${token} em :root`);
    assert.ok(design.includes(`\`${token}\``), `${token} no DESIGN.md`);
  }
  assert.equal(escuro['--motion-fast'], '150ms');
  for (const tema of [escuro, claro]) {
    for (const [nome, valor] of Object.entries(tema)) {
      if (!/^#[0-9a-f]{6}$/i.test(valor)) continue;
      assert.ok(design.includes(`\`${valor}\``), `${nome} ${valor} precisa estar no DESIGN.md`);
    }
  }
});

test('nenhuma cor fixa fora dos blocos de tokens e um só bloco claro', () => {
  const semTokens = css.replace(block(css, ':root {').corpo, '').replace(claroMedia.corpo, '');
  assert.deepEqual(semTokens.match(/:[^;{}]*#[0-9a-f]{3,8}\b/gi) ?? [], [], 'hex fora de :root');
  assert.deepEqual(semTokens.match(/rgba?\(|hsla?\(/g) ?? [], [], 'rgb/hsl fora de :root');
  assert.equal(css.split('@media (prefers-color-scheme: light)').length - 1, 1, 'bloco claro duplicado');
});

test('contraste: borda de controle 3:1, texto sobre ação e erro 4,5:1, secundário e aviso legíveis', () => {
  for (const [nome, tema] of [['escuro', escuro], ['claro', claro]]) {
    for (const fundo of ['--panel', '--bg']) {
      assert.ok(contraste(tema['--border-strong'], tema[fundo]) >= 3, `${nome}: borda de controle sobre ${fundo}`);
    }
    assert.ok(contraste(tema['--on-accent'], tema['--accent']) >= 4.5, `${nome}: texto sobre ação`);
    assert.ok(contraste(tema['--on-danger'], tema['--danger']) >= 4.5, `${nome}: texto sobre erro`);
    for (const fundo of ['--panel', '--panel-soft']) {
      assert.ok(contraste(tema['--muted'], tema[fundo]) >= 4.5, `${nome}: secundário sobre ${fundo}`);
      assert.ok(contraste(tema['--warning'], tema[fundo]) >= 4.5, `${nome}: aviso sobre ${fundo}`);
      assert.ok(contraste(tema['--accent'], tema[fundo]) >= 4.5, `${nome}: ação sobre ${fundo} (chip técnico)`);
      assert.ok(contraste(tema['--remote'], tema[fundo]) >= 4.5, `${nome}: rótulo "eles" sobre ${fundo}`);
      assert.ok(contraste(tema['--me'], tema[fundo]) >= 4.5, `${nome}: rótulo "eu" sobre ${fundo}`);
    }
  }
});

test('escala tipográfica: nada abaixo de 12 px e só os degraus 12, 14, 16, 20, 24', () => {
  const tamanhos = [...css.matchAll(/font(?:-size)?:\s*(?:[\w-]+\s+)?(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
  assert.ok(tamanhos.length > 20);
  for (const tamanho of tamanhos) assert.ok([12, 14, 16, 20, 24].includes(tamanho), `${tamanho}px fora da escala`);
  assert.match(css, /\.brand h1 \{ font-size: 20px/);
  assert.match(css, /\.answer \.headline \{ font-size: 20px; font-weight: 600/);
  assert.match(css, /\.card \.headline \{ font-size: 14px; font-weight: 600/);
});

test('A8: rascunho é .line.draft sem opacidade; A9: chip técnico usa o token de ação', () => {
  assert.match(app, /className = `line draft \$\{partial\.speaker\}`/);
  for (const [seletor, corpo] of [...css.matchAll(/([^{}]*\.draft[^{}]*)\{([^}]*)\}/g)].map((m) => [m[1], m[2]])) {
    assert.match(seletor, /\.line\.draft/, 'rascunho sempre como modificador de .line');
    assert.doesNotMatch(corpo, /opacity/, seletor);
  }
  assert.match(css, /\.line\.draft \.text \{[^}]*color: var\(--muted\)[^}]*font-style: italic/);
  assert.match(css, /\.chip\.tecnico \{ color: var\(--accent\)/);
  assert.doesNotMatch(css, /7aa2f7/i);
});

test('A10/B1/B2: cartão sem "Armadilha"/"Devolva" (0.2.8), foco nunca é apagado e botão tem todos os estados', () => {
  assert.doesNotMatch(app, /Armadilha|Devolva|askBack|'trap'/);
  assert.doesNotMatch(css, /\.row\.(ask|trap)/);
  assert.match(css, /\.card \.row\.authority \.tag/);
  assert.doesNotMatch(css, /outline:\s*none/);
  assert.match(css, /:focus-visible \{ outline: 3px solid var\(--accent\)/);
  for (const estado of ['button:disabled', 'button:enabled:hover', 'button:enabled:active', 'button.primary:enabled:hover']) {
    assert.ok(css.includes(estado), estado);
  }
});

test('B3/B5/B10: uma variante de controle pequeno (32/44 px, 12 px) e borda de controle nos campos e botões', () => {
  const variante = /\.panel-head button[^{]*\.chip \{([^}]*)\}/.exec(css);
  assert.ok(variante, 'grupo do controle pequeno');
  for (const seletor of ['a.ghost', 'button.ghost', '.card .copy', '.chip']) assert.ok(variante[0].includes(seletor), seletor);
  assert.match(variante[1], /min-height: var\(--target-sm\)/);
  assert.match(variante[1], /font-size: 12px/);
  assert.match(css, /--target-sm: 32px/);
  assert.match(css, /@media \(max-width: 900px\) \{\s*:root \{ --target-sm: 44px; \}/);
  assert.match(css, /\.checkbox \{[^}]*min-height: var\(--target-sm\)[^}]*\}/);
  assert.match(css, /\.checkbox input \{[^}]*accent-color: var\(--accent\)/);
  assert.match(css, /\nbutton \{[^}]*border: 1px solid var\(--border-strong\)/);
  assert.match(css, /\.ask input \{[^}]*border: 1px solid var\(--border-strong\)/);
});

test('movimento: fades de 150 ms pelo token e redução de movimento sem animação nenhuma', () => {
  assert.match(css, /\.line\.fresh \{ animation: fade var\(--motion-fast\)/);
  assert.match(css, /\.card \{[^}]*animation: fade var\(--motion-fast\)/);
  const reduzido = block(css, '@media (prefers-reduced-motion: reduce)').corpo;
  assert.match(reduzido, /animation: none !important/);
  assert.match(reduzido, /transition: none !important/);
});

test('B13/B26/copiar: regras puras de espaço vazio, exportação, citações e plural', () => {
  assert.equal(transcriptEmptyText({ phase: 'preparing' }), 'Preparando a transcrição local…');
  assert.equal(transcriptEmptyText({ phase: 'capturing', capturing: true }), 'Ouvindo… as falas aparecem aqui.');
  assert.equal(transcriptEmptyText({ phase: 'review', capturing: false }), 'Inicie a captura para acompanhar a conversa.');
  assert.equal(transcriptEmptyText(null), 'Inicie a captura para acompanhar a conversa.');

  assert.deepEqual(exportView({ transcriptEntries: 0, stats: { answers: 0, briefings: 0 } }), { transcript: false, answers: false, minutes: false });
  assert.deepEqual(exportView({ transcriptEntries: 3, stats: { answers: 0, briefings: 0 } }), { transcript: true, answers: false, minutes: true });
  assert.deepEqual(exportView({ transcriptEntries: 0, stats: { answers: 1 } }), { transcript: false, answers: true, minutes: true });
  assert.equal(exportView({ transcriptEntries: 0, stats: { briefings: 2 } }).minutes, true, 'só cartões já justificam a ata');
  assert.deepEqual(exportView(null), { transcript: false, answers: false, minutes: false });

  assert.equal(stripCitations('O limite é 12. [facts.md]'), 'O limite é 12.');
  assert.equal(stripCitations('- ponto um [notas/streaming.md]\n- ponto dois [Cliente A.md] fim'), '- ponto um\n- ponto dois fim');
  assert.equal(stripCitations('colchete comum [1] fica'), 'colchete comum [1] fica');
  assert.equal(stripCitations(null), '');

  assert.deepEqual([plural(0, 'a', 'b'), plural(1, 'a', 'b'), plural(2, 'a', 'b')], ['b', 'a', 'b']);
  assert.equal(count(1, 'resposta', 'respostas'), '1 resposta');
  assert.equal(count(0, 'resposta', 'respostas'), '0 respostas');
  assert.match(statusLine({ capturing: true, stats: { segments: 1, answers: 1 } }), /1 fala · 1 resposta$/);
  assert.equal(radarMetaLine({ config: { insights: false } }), 'desligado');
  assert.equal(radarMetaLine({ config: { insights: true }, stats: { insightRuns: 1, briefings: 1 } }), '1 análise · 1 cartão');
  assert.equal(radarMetaLine({ config: { insights: true }, stats: { insightRuns: 2, briefings: 0 } }), '2 análises · 0 cartões');
});

test('B6/B7: acompanhar a transcrição e ancorar a lista do radar', () => {
  assert.equal(isNearEnd({ scrollHeight: 1000, scrollTop: 560, clientHeight: 400 }), true);
  assert.equal(isNearEnd({ scrollHeight: 1000, scrollTop: 500, clientHeight: 400 }), false);
  assert.equal(resumeLabel(0), 'Ir para recentes');
  assert.equal(resumeLabel(3), 'Ir para recentes (3)');

  // Rolou 200 px e entrou um cartão de 120 px no topo: a leitura desce 120 px junto.
  assert.equal(anchoredScrollTop({ scrollTop: 200, before: 340, after: 460 }), 320);
  assert.equal(anchoredScrollTop({ scrollTop: 0, before: 0, after: 120 }), 0, 'no topo o cartão novo aparece e ninguém compensa');
  assert.equal(anchoredScrollTop({ scrollTop: 30, before: 100, after: 20 }), 0, 'nunca fica negativo');
  assert.equal(showNewCardNotice(0), false);
  assert.equal(showNewCardNotice(1), true);

  assert.equal(collapseLabel([]), 'encolher tudo');
  assert.equal(collapseLabel([false, true]), 'encolher tudo');
  assert.equal(collapseLabel([true, true]), 'expandir tudo');

  assert.equal(insightsSummary({}), '');
  assert.equal(insightsSummary({ decisions: [{}, {}], commitments: [{}] }), '2 decisões · 1 compromisso');
  assert.equal(insightsSummary({ openQuestions: [{}], risks: [{}], actions: [{}, {}] }), '1 em aberto · 1 risco', 'acoes nao aparecem mais (0.2.6)');
});

test('B7/B11/B13: radar com aviso e resumo, regiões que rolam focáveis e cartão com botão de verdade', () => {
  for (const id of ['transcript', 'answer', 'radar-body']) {
    assert.match(html, new RegExp(`id="${id}"[^>]*tabindex="0"`), `${id} focável`);
    assert.match(html, new RegExp(`id="${id}"[^>]*aria-label="[^"]+"`), `${id} com nome`);
  }
  assert.match(html, /id="new-card"[^>]*hidden/);
  assert.match(html, /id="insights-summary"[^>]*hidden/);
  assert.match(html, /id="insights-section"/);
  assert.match(css, /\.transcript:focus-visible, \.answer:focus-visible, \.radar-body:focus-visible \{ outline-offset: -3px/);
  assert.match(app, /toggle\.className = 'topic-toggle'/);
  assert.match(app, /setAttribute\('aria-expanded'/);
  assert.doesNotMatch(app, /topic\.addEventListener\('click'/, 'o cabeçalho não é mais um div clicável');
  assert.match(app, /badge\.textContent = 'sem fonte na sua base'/);
  assert.doesNotMatch(app, /fora da base/);
  assert.match(css, /\.card \.topic \.badge \{ flex: none; color: var\(--warning\)/);
  // O texto vazio nunca é movido para dentro do log.
  assert.doesNotMatch(app, /replaceChildren\(elements\.transcriptEmpty\)/);
  assert.match(app, /querySelector\('\.line'\) !== null/);
  assert.match(app, /copiarCartao\.addEventListener\('click', \(\) => \{ void copiar\(stripCitations\(textoDoCartao\(card\)\)/);
  assert.match(app, /botao\.textContent = '✓ copiado'/);
  assert.match(css, /#copy-answer, #copy-minutes, #review-copy, \.card \.copy \{ min-width: 11ch; \}/);
});

test('B26: exportar sem nada para exportar fica aria-disabled, com a razão no title e sem navegar', () => {
  assert.match(css, /\[aria-disabled="true"\] \{ opacity: 0\.6; cursor: not-allowed; \}/);
  assert.match(app, /setAttribute\('aria-disabled', 'true'\)/);
  assert.match(app, /event\.preventDefault\(\);\s*notify\(\{ level: 'info', message: link === elements\.exportAnswers/);
  assert.match(app, /EXPORT_HINTS\.minutes/);
});

test('acentos: nenhuma forma sem acento nos textos visíveis, títulos e aria-labels de web/', () => {
  const proibidas = /\b(transcricao|municao|municoes|voce|voces|ultima|ultimo|reuniao|reunioes|decisoes|analises|cartao|cartoes|conexao|objecoes|acoes|acao|nao|ja|so|tambem|sessao|opcoes|numero|conteudo|configuracao|informacao|atencao|saida|disponivel|possivel|nenhuma\s+fala|pagina|proximo|area)\b/i;
  const textos = [];
  // JS: só literais de texto (comentários e código ficam de fora).
  for (const arquivo of ['web/app.js', 'web/meeting-ui.js']) {
    const fonte = ler(arquivo);
    for (const m of fonte.matchAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g)) {
      if (!/^(\/\*|\/\/)/.test(m[0])) textos.push([arquivo, m[0].slice(1, -1).replace(/\$\{[^}]*\}/g, ' ')]);
    }
  }
  // HTML: texto entre as marcas e os atributos que o usuário lê.
  const semComentarios = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const m of semComentarios.matchAll(/>([^<>]+)</g)) textos.push(['web/index.html', m[1]]);
  for (const m of semComentarios.matchAll(/\b(?:title|aria-label|placeholder|alt)="([^"]*)"/g)) textos.push(['web/index.html', m[1]]);
  assert.ok(textos.length > 100, 'extraiu os textos');
  for (const [arquivo, texto] of textos) {
    assert.doesNotMatch(texto, proibidas, `${arquivo}: "${texto}"`);
  }
  assert.match(html, /<h2>Transcrição<\/h2>/);
  assert.match(html, /aria-label="Transcrição ao vivo"/);
  assert.match(html, /<h3>O que a reunião já produziu<\/h3>/);
});

test('nada de innerHTML com texto dinâmico em web/', () => {
  for (const arquivo of ['web/app.js', 'web/meeting-ui.js']) assert.doesNotMatch(ler(arquivo), /innerHTML|insertAdjacentHTML/, arquivo);
});

// --- app nativo ---

test('B24: página local "Iniciando a Deixa…", fundo do tema e nova tentativa quando a carga falha', () => {
  const swift = ler('macos/MeetlyApp.swift');
  assert.match(swift, /showStartupPage\(title: "Iniciando a Deixa…"/);
  assert.match(swift, /loadHTMLString\(html, baseURL: nil\)/);
  assert.match(swift, /webView\.underPageBackgroundColor = themeBackground/);
  assert.match(swift, /window\.backgroundColor = themeBackground/);
  assert.match(swift, /didFailProvisionalNavigation[^\n]*loadFailed\(error\)/);
  assert.match(swift, /func webView\(_ webView: WKWebView, didFail navigation[^\n]*loadFailed\(error\)/);
  assert.match(swift, /Tentar de novo/);
  assert.match(swift, /scheme == retryScheme/);
  // A tela de carga usa os tokens de fundo do DESIGN.md e não abre a ponte da página.
  for (const valor of ['#0e1116', '#f4f6f9']) assert.ok(swift.includes(valor), valor);
  assert.doesNotMatch(swift.slice(swift.indexOf('private func showStartupPage'), swift.indexOf('private func showError')), /deixa\.postMessage|webkit\.messageHandlers/);
});

test('B30: ícone original gerado por script versionado, declarado no Info.plist e copiado no build', () => {
  assert.ok(existsSync(new URL('macos/AppIcon.icns', raiz)));
  const icns = readFileSync(new URL('macos/AppIcon.icns', raiz));
  assert.equal(icns.subarray(0, 4).toString('latin1'), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length, 'tamanho declarado do icns');
  assert.match(ler('macos/Info.plist'), /<key>CFBundleIconFile<\/key><string>AppIcon<\/string>/);
  assert.match(ler('scripts/build-macos.py'), /macos\/AppIcon\.icns.*Resources\/AppIcon\.icns/);
  const gerador = ler('macos/make-icon.swift');
  assert.match(gerador, /import AppKit/);
  for (const token of ['0x0e1116', '0x4c9aff']) assert.ok(gerador.includes(token), `gerador usa o token ${token}`);
  assert.match(ler('macos/make-icon.sh'), /iconutil -c icns/);
});
