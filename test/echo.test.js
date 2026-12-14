import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ECHO_DEFAULTS, containment, echoVerdict, isEcho, words } from '../src/echo.js';
import { MeetingSession } from '../src/session.js';
import { cleanTranscript } from '../src/asr.js';
import { SpeechChunker } from '../src/vad.js';
import { config } from '../src/config.js';
import { createRuntime } from '../src/runtime.js';

const remote = { id: 'r1', speaker: 'remote', text: 'Precisamos decidir hoje se vamos expandir o piloto.', at: 10_000, durationMs: 3000 };
const echo = { id: 'm1', speaker: 'me', text: 'precisamos decidir hoje se vamos expandir o piloto', at: 10_150, durationMs: 3000 };
const own = { id: 'm2', speaker: 'me', text: 'Eu acho melhor manter mais um mês antes de expandir.', at: 13_500, durationMs: 2500 };

test('palavras normalizam acento e caixa', () => {
  assert.deepEqual(words('Ação É Migração 30%'), ['acao', 'e', 'migracao', '30']);
});

test('containment conta multiconjunto, nao conjunto', () => {
  assert.equal(containment(['nao', 'nao', 'nao'], ['nao']), 1 / 3);
  assert.equal(containment([], ['x']), 0);
});

test('mic que repete o remoto na mesma janela e eco; fala propria nao e', () => {
  assert.equal(isEcho(echo, remote), true);
  assert.equal(isEcho(own, remote), false);
  assert.equal(isEcho({ ...echo, at: 30_000 }, remote), false, 'fora da janela de tempo');
  assert.equal(isEcho({ ...echo, text: 'decidir hoje' }, remote), false, 'curto demais para julgar');
  assert.equal(isEcho(echo, remote, { ...ECHO_DEFAULTS, enabled: false }), false);
});

test('eco que cobre dois trechos remotos e detectado pela uniao', () => {
  const a = { id: 'r2', speaker: 'remote', text: 'O segundo ponto é a adoção do assistente', at: 20_000, durationMs: 2500 };
  const b = { id: 'r3', speaker: 'remote', text: 'pelos analistas de suporte e a redução do tempo', at: 22_600, durationMs: 2500 };
  const mic = { id: 'm3', speaker: 'me', text: 'adoção do assistente pelos analistas de suporte', at: 21_000, durationMs: 3000 };
  assert.equal(isEcho(mic, [a]), false);
  assert.equal(isEcho(mic, [a, b]), true);
  assert.deepEqual(echoVerdict(b, [a, mic]), { drop: false, retract: ['m3'] });
});

test('veredito: mic depois do remoto e descartado; remoto depois do mic retrai o eco', () => {
  assert.deepEqual(echoVerdict(echo, [remote]), { drop: true, retract: [] });
  assert.deepEqual(echoVerdict(remote, [echo, own]), { drop: false, retract: ['m1'] });
});

function capturingSession() {
  const session = new MeetingSession();
  session.begin();
  session.activate();
  return session;
}

test('sessao descarta eco do mic e conta na estatistica', () => {
  const session = capturingSession();
  const seen = [];
  session.on('transcript', entry => seen.push(entry.id));
  session.addTranscript({ ...remote, sessionId: session.id });
  session.addTranscript({ ...echo, sessionId: session.id });
  session.addTranscript({ ...own, sessionId: session.id });
  assert.deepEqual(seen, ['r1', 'm2']);
  assert.equal(session.stats.echoSuppressed, 1);
});

test('sessao retrai eco do mic publicado antes do remoto', () => {
  const session = capturingSession();
  const retracted = [];
  session.on('retract', data => retracted.push(...data.ids));
  session.addTranscript({ ...echo, sessionId: session.id });
  const charsBefore = session.transcriptChars;
  session.addTranscript({ ...remote, sessionId: session.id });
  assert.deepEqual(retracted, ['m1']);
  assert.deepEqual(session.transcript.map(entry => entry.id), ['r1']);
  assert.equal(session.transcriptChars, charsBefore - echo.text.length + remote.text.length);
  assert.equal(session.stats.echoSuppressed, 1);
});

test('sessao com supressao desligada guarda tudo', () => {
  const session = new MeetingSession({}, { echo: { ...ECHO_DEFAULTS, enabled: false } });
  session.begin();
  session.activate();
  session.addTranscript({ ...remote, sessionId: session.id });
  session.addTranscript({ ...echo, sessionId: session.id });
  assert.equal(session.transcript.length, 2);
});

test('repeticao em loop do whisper vira uma copia so; frase normal fica intacta', () => {
  assert.equal(cleanTranscript('my fellow Americans, my fellow Americans, my fellow Americans, ask not'), 'my fellow Americans, ask not');
  assert.equal(cleanTranscript('Bom dia a todos. Hoje vamos revisar o roadmap.'), 'Bom dia a todos. Hoje vamos revisar o roadmap.');
  assert.equal(cleanTranscript('não, não, não'), 'não, não, não');
});

const vad = { sampleRate: 16_000, frameMs: 20, silenceMs: 400, minSpeechMs: 100, maxSegmentMs: 15_000, preRollMs: 0,
  noiseFloorMultiplier: 3, absoluteFloor: 0.006 };
const loud = ms => Int16Array.from({ length: (16_000 * ms) / 1000 }, (_, i) => (i % 2 ? 8000 : -8000));

test('snapshot devolve o trecho aberto sem fechar o segmento', () => {
  const segments = [];
  const chunker = new SpeechChunker(vad, segment => segments.push(segment));
  assert.equal(chunker.snapshot(), null);
  chunker.push(loud(1500));
  assert.equal(chunker.snapshot(2000), null, 'abaixo do minimo');
  const snap = chunker.snapshot(1000);
  assert.ok(snap.durationMs >= 1480 && snap.durationMs <= 1520);
  assert.equal(snap.samples.length, (snap.durationMs * 16_000) / 1000);
  assert.equal(segments.length, 0, 'snapshot nao emite segmento');
  chunker.push(loud(500));
  assert.ok(chunker.snapshot().durationMs > snap.durationMs, 'trecho continua crescendo');
});

test('runtime publica parcial do trecho aberto e nunca o poe na transcricao', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'deixa-partial-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'facts.md'), '# Fixture\nTexto.');
  const capture = new EventEmitter();
  Object.assign(capture, { start() {}, stop() {} });
  const calls = [];
  const whisper = { async ensureRunning() { return { started: false }; },
    async transcribe(samples) { calls.push(samples.length); return 'texto parcial'; }, stop() {} };
  const runtime = createRuntime({ ...config, knowledge: { ...config.knowledge, paths: [dir] },
    partials: { intervalMs: 0, minSpeechMs: 1000 }, vad: { ...config.vad, absoluteFloor: 0.006 },
    copilot: { ...config.copilot, provider: 'ollama', model: 'llama3.1:8b' } }, { capture, whisper });
  t.after(() => runtime.close());
  const events = [];
  runtime.on('event', (event, data) => events.push({ event, data }));
  await runtime.start();
  capture.emit('pcm', { source: 'remote', samples: loud(1500) });
  await runtime.pollPartials();
  const partials = events.filter(x => x.event === 'partial');
  assert.equal(partials.length, 1);
  assert.equal(partials[0].data.speaker, 'remote');
  assert.equal(partials[0].data.text, 'texto parcial');
  assert.deepEqual(runtime.transcript().transcript, []);
  await runtime.stop();
  events.length = 0;
  await runtime.pollPartials();
  assert.equal(events.filter(x => x.event === 'partial').length, 0, 'sem parcial depois de parar');
});
