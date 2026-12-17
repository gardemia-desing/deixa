import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { buildMinutes } from '../src/minutes.js';
import { emptyState } from '../src/insights.js';

const raiz = new URL('..', import.meta.url);
const ler = (caminho) => readFileSync(new URL(caminho, raiz), 'utf8');
const plist = (chave) => new RegExp(`<key>${chave}</key>\\s*<string>([^<]+)</string>`).exec(ler('macos/Info.plist'))?.[1];

test('nome do produto e Deixa em release, pacote e Info.plist; identidade tecnica preservada', () => {
  assert.equal(JSON.parse(ler('release.json')).product, 'Deixa');
  assert.equal(JSON.parse(ler('package.json')).name, 'deixa');
  for (const chave of ['CFBundleName', 'CFBundleDisplayName', 'CFBundleExecutable']) {
    assert.equal(plist(chave), 'Deixa', chave);
  }
  assert.equal(plist('CFBundleIdentifier'), 'com.pierrondi.meetly.local');
});

test('menus e paineis do sistema saem em portugues (Desfazer, Salvar como, Iniciar Ditado)', () => {
  // Sem estas chaves o AppKit mostra "Undo", "Save As" e "Start Dictation" em ingles.
  assert.equal(plist('CFBundleDevelopmentRegion'), 'pt-BR');
  assert.match(ler('macos/Info.plist'), /<key>CFBundleLocalizations<\/key>\s*<array>\s*<string>pt-BR<\/string>/);
});

test('nenhum texto visivel ao usuario usa o nome antigo', () => {
  for (const arquivo of ['web/index.html', 'web/app.js', 'macos/Info.plist', 'macos/MeetlyApp.swift',
    'src/copilot.js', 'src/insights.js', 'src/server.js', 'src/minutes.js', 'README.md', 'DESIGN.md']) {
    assert.doesNotMatch(ler(arquivo), /IAgo/, arquivo);
  }
});

test('primeira tela: titulo, h1 e frase de apresentacao', () => {
  const html = ler('web/index.html');
  assert.match(html, /<title>Deixa — copiloto de reunião<\/title>/);
  assert.match(html, /<h1>Deixa<\/h1>/);
  assert.match(html, /Transcreve sua call e te dá a resposta certa — tudo no seu Mac\./);
  assert.match(html, /<h3>Cartões de assunto<\/h3>/);
  assert.doesNotMatch(html, /Muni[cç][aã]o/);
});

test('ata assinada pela Deixa e usa o vocabulario "cartoes de assunto"', () => {
  const md = buildMinutes({
    state: emptyState(),
    transcript: [{ speaker: 'me', text: 'oi', at: Date.now() }],
    answers: [],
    briefings: [{ topic: 'streaming', kind: 'tecnico', headline: 'Resumo', points: [], grounded: true, sources: [] }],
  });
  assert.match(md, /_Gerado pela Deixa /);
  assert.match(md, /## Cartões de assunto \(1\)/);
  assert.doesNotMatch(md, /IAgo|Municao/);
});

test('menu macOS inclui Sobre a Deixa, GitHub (MIT) e Reportar problema sem pop-up intrusivo', () => {
  const swift = ler('macos/MeetlyApp.swift');
  assert.match(swift, /Sobre a Deixa/);
  assert.match(swift, /orderFrontStandardAboutPanel/);
  assert.match(swift, /https:\/\/github\.com\/paulopierrondi\/deixa"/);
  assert.match(swift, /https:\/\/github\.com\/paulopierrondi\/deixa\/issues\/new\/choose"/);
});
