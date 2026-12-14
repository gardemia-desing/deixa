import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const raiz = new URL('..', import.meta.url);
const ler = (caminho) => readFileSync(new URL(caminho, raiz), 'utf8');
const swift = ler('macos/MeetlyApp.swift');
const app = ler('web/app.js');

test('ponte nativa só aceita tipos da lista, do quadro principal e da origem local', () => {
  assert.match(swift, /name: "deixa"/);
  assert.match(swift, /message\.frameInfo\.isMainFrame/);
  assert.match(swift, /origin\.host == address\.host/);
  assert.match(swift, /origin\.port == address\.port/);
  const tipos = [...swift.matchAll(/^\s+case "(\w+)"/gm)].map((m) => m[1]).sort();
  assert.deepEqual(tipos, ['copy', 'copyImage', 'openKnowledgeFolder', 'openSettings', 'openVisualWindow', 'state']);
  assert.match(swift, /default: break/);
  // Painéis de Ajustes são URLs fixas, nunca montadas com texto da página.
  assert.match(swift, /"screen": "Privacy_ScreenCapture", "microphone": "Privacy_Microphone"/);
});

test('o que a página manda pela ponte existe na lista do app', () => {
  for (const tipo of ['copy', 'state']) assert.match(swift, new RegExp(`case "${tipo}"`));
  assert.match(ler('web/meeting-ui.js'), /postMessage\(\{ type, \.\.\.payload \}\)/);
  assert.match(app, /bridge\.send\('state'/);
  assert.match(app, /copyText\(/);
});

test('confirmação genérica não rotula tudo como Piloto automático', () => {
  assert.match(swift, /alert\.messageText = "Deixa"/);
  assert.match(swift, /addButton\(withTitle: "Confirmar"\)/);
  assert.doesNotMatch(swift, /"Piloto automático"/);
  assert.doesNotMatch(swift, /withTitle: "Ativar"/);
  assert.match(app, /O piloto usa o microfone ativo/);
});

test('fechar janela e ⌘Q passam pela mesma confirmação quando há reunião', () => {
  assert.match(swift, /func windowShouldClose\(/);
  assert.match(swift, /func applicationShouldTerminate\(/);
  assert.match(swift, /terminateLater/);
  assert.match(swift, /"Encerrar a reunião\?"/);
  assert.match(swift, /"A transcrição será apagada\."/);
  assert.match(swift, /withTitle: "Encerrar"/);
  assert.match(swift, /needsConfirmation: Bool \{ capturing \|\| entries > 0 \}/);
  // Pedido do sistema (SIGTERM) nunca fica preso na confirmação.
  assert.match(swift, /endConfirmed = true; NSApp\.terminate/);
});

test('downloads viram "Salvar como" com nome do servidor e pasta Downloads', () => {
  assert.match(swift, /shouldPerformDownload \? \.download/);
  assert.match(swift, /Content-Disposition/);
  assert.match(swift, /NSSavePanel\(\)/);
  assert.match(swift, /nameFieldStringValue = \(suggestedFilename as NSString\)\.lastPathComponent/);
  assert.match(swift, /\.downloadsDirectory/);
  assert.match(swift, /func downloadDidFinish\(/);
  assert.match(swift, /deixa:saved/);
  assert.match(app, /addEventListener\('deixa:saved'/);
});

test('menus: Editar, Visualizar e Janela com os atalhos padrão do macOS', () => {
  for (const [titulo, tecla] of [['Desfazer', 'z'], ['Refazer', 'z'], ['Recortar', 'x'], ['Copiar', 'c'], ['Colar', 'v'],
    ['Selecionar tudo', 'a'], ['Aumentar', '='], ['Diminuir', '-'], ['Tamanho real', '0'], ['Minimizar', 'm'], ['Fechar', 'w']]) {
    assert.match(swift, new RegExp(`withTitle: "${titulo}"[^\\n]*keyEquivalent: "${tecla}"`), titulo);
  }
  assert.match(swift, /keyEquivalentModifierMask = \[\.command, \.shift\]/);
  assert.match(swift, /zoomInShift\.isAlternate = true/, 'zoom: ⇧⌘= como item alternativo documentado');
  assert.match(swift, /webView\.pageZoom = zoom/);
  assert.match(swift, /UserDefaults\.standard\.set\(Double\(zoom\), forKey: zoomKey\)/);
});

test('janela abre em 1280x820 com posição lembrada e mínimo 375x480', () => {
  assert.match(swift, /width: 1280, height: 820/);
  assert.match(swift, /setFrameAutosaveName\("DeixaMain"\)/);
  assert.match(swift, /minSize = NSSize\(width: 375, height: 480\)/);
});
