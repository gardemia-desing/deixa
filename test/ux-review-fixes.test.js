// Achados da revisão independente: resposta em várias partes, ata no cabeçalho do Radar,
// retomada da inicialização e do download nativos, reinício de transcrição externa.
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { config } from '../src/config.js';
import { createRuntime } from '../src/runtime.js';
import { ASR_STALL_STREAK } from '../src/session.js';
import { splitAnswer } from '../web/meeting-ui.js';

const raiz = new URL('..', import.meta.url);
const ler = (caminho) => readFileSync(new URL(caminho, raiz), 'utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));

function fixture(t, whisperRestart) {
  const dir = mkdtempSync(join(tmpdir(), 'deixa-ux-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const capture = Object.assign(new EventEmitter(), { start() {}, stop() {} });
  const whisper = { async ensureRunning() { return { started: false }; }, async transcribe() { return 'fixture'; },
    restart: whisperRestart, stop() {} };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [dir] },
    copilot: { ...config.copilot, provider: 'ollama', model: 'llama3.1:8b' } }, { capture, whisper });
  t.after(() => runtime.close());
  const events = [];
  runtime.on('event', (event, data) => events.push({ event, data }));
  return { runtime, capture, events };
}

test('A7: a manchete continua a primeira linha depois de vários trechos (texto cru acumulado)', () => {
  let raw = '';
  const views = [];
  for (const delta of ['Diga X\n', 'Detalhe', ' mais']) { raw += delta; views.push(splitAnswer(raw)); }
  assert.deepEqual(views.map((v) => v.headline), ['Diga X', 'Diga X', 'Diga X']);
  assert.deepEqual(views.map((v) => v.remainder), ['', 'Detalhe', 'Detalhe mais']);
  assert.equal(views.at(-1).full, 'Diga X\nDetalhe mais');
  // Antes da primeira quebra tudo é manchete; só existe detalhe depois dela.
  assert.deepEqual(splitAnswer('Resposta curta'), { headline: 'Resposta curta', remainder: null, full: 'Resposta curta' });
  const app = ler('web/app.js');
  assert.match(app, /answerRaw \+= delta/);
  assert.doesNotMatch(app, /answerBody\.textContent \+=/, 'nunca lê o texto de volta do DOM');
  assert.match(app, /answerBody\.dataset\.full = full/);
});

test('B8: ata (copiar/baixar) sai do cabeçalho do Radar para não apertar nem cortar em 1280 px', () => {
  const html = ler('web/index.html');
  const radar = html.slice(html.indexOf('aria-label="Radar da reunião"'));
  const cabecalho = radar.slice(0, radar.indexOf('class="radar-tools"'));
  assert.ok(cabecalho.includes('id="collapse-cards"') && cabecalho.includes('id="radar-meta"'));
  assert.ok(!cabecalho.includes('id="copy-minutes"') && !cabecalho.includes('id="download-minutes"'));
  const ferramentas = radar.slice(radar.indexOf('class="radar-tools"'), radar.indexOf('id="radar-note"'));
  assert.ok(ferramentas.includes('id="copy-minutes"') && ferramentas.includes('id="download-minutes"'));
  assert.match(ler('web/styles.css'), /\.radar-tools \{/);
});

test('N8/N9/N5: status sem aria-live, selo neutro e avisos limitados no cabeçalho fixo', () => {
  assert.doesNotMatch(ler('web/index.html'), /id="status"[^>]*aria-live/);
  assert.match(ler('web/styles.css'), /@media \(max-width: 900px\)[\s\S]*\.alerts \{ max-height: 30vh;[^}]*overflow-y: auto/);
});

test('N10: reiniciar transcrição externa não finge sucesso nem zera o aviso', async (t) => {
  const f = fixture(t, async () => ({ started: false }));
  await f.runtime.start();
  f.runtime.session.asrStreak = ASR_STALL_STREAK;
  await assert.rejects(f.runtime.restartAsr(), (error) => error.status === 409 && /não é gerenciada pela Deixa/.test(error.message));
  assert.equal(f.runtime.status().asrStalled, true);
});

test('N1: o aviso de captura não leva a linha de stderr do helper para a tela', async (t) => {
  const f = fixture(t, async () => ({ started: true }));
  await f.runtime.start();
  f.capture.emit('exit', 1, '/Users/x/segredo: falhou');
  await tick();
  const alert = f.events.find((x) => x.event === 'alert').data;
  assert.equal(alert.code, 'capture_failed');
  assert.equal('detail' in alert, false);
});

test('N13/N14: cartão repetido pela reconexão é ignorado e falas retratadas saem do contador', () => {
  const app = ler('web/app.js');
  assert.match(app, /previous\.dataset\.at === String\(card\.at\)\) return;/);
  assert.match(app, /article\.dataset\.at = String\(card\.at\)/);
  assert.match(app, /line\.dataset\.unread && unread > 0\) unread -= 1/);
});

test('N11/N12: o botão não volta ao estado antigo e os interruptores usam o valor confirmado', () => {
  const app = ler('web/app.js');
  assert.match(app, /if \(sent\) setTimeout\(\(\) => renderControls\(lastState\), TOGGLE_SETTLE_MS\)/);
  assert.match(app, /config: \{ \.\.\.lastState\.config, \.\.\.result\.features \}/);
});

test('Swift: falha de início mostra a página com nova tentativa; retry reinicia o servidor morto', () => {
  const swift = ler('macos/MeetlyApp.swift');
  assert.match(swift, /private func failStartup\(_ message: String\)[\s\S]*retry: true/);
  for (const antiga of ['showError("O servidor local não iniciou', 'showError("O servidor local não respondeu', 'showError("O processo local encerrou']) {
    assert.ok(!swift.includes(antiga), antiga);
  }
  assert.match(swift, /server\.terminationHandler = nil\n\s+server\.terminate\(\)/, 'queda por tempo esgotado não gera segundo aviso');
  assert.match(swift, /if let server, server\.isRunning \{ waitForServer\(attempt: 0\) \} else \{ startServer\(\) \}/);
  assert.match(swift, /func webViewWebContentProcessDidTerminate[\s\S]*meeting = MeetingState\(\)[\s\S]*loadApp\(\)/);
});

test('Swift: "Salvar como" baixa para um arquivo provisório e só troca o existente ao terminar', () => {
  const swift = ler('macos/MeetlyApp.swift');
  const destino = swift.slice(swift.indexOf('func download(_ download: WKDownload, decideDestinationUsing'), swift.indexOf('func downloadDidFinish'));
  assert.doesNotMatch(destino, /removeItem\(at: url\)/, 'o arquivo atual não é apagado antes da transferência');
  assert.match(destino, /completionHandler\(temp\)/);
  assert.match(swift, /replaceItemAt\(url, withItemAt: temp\)/);
  assert.match(swift, /try FileManager\.default\.moveItem\(at: temp, to: url\)/);
  const falha = swift.slice(swift.indexOf('didFailWithError error: Error, resumeData'), swift.indexOf('private func discardTemp'));
  assert.match(falha, /discardTemp\(downloadTemps\.removeValue\(forKey: key\)\)/);
});
