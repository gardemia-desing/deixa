import assert from 'node:assert/strict';
import test from 'node:test';
import { MeetingSession } from '../src/session.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const segment = { samples: new Int16Array(160), startedAt: 10, durationMs: 10 };

test('parar cancela ASR e reunião B não recebe resultado atrasado de A', async () => {
  const session = new MeetingSession();
  session.begin(); session.activate();
  const oldId = session.id;
  let release, oldSignal;
  session.enqueue('remote', segment, (_samples, { signal }) => { oldSignal = signal; return new Promise(resolve => { release = resolve; }); });
  await tick();
  session.stop();
  assert.equal(oldSignal.aborted, true);
  session.begin(); session.activate();
  assert.notEqual(session.id, oldId);
  release('reunião antiga');
  session.enqueue('me', segment, async () => 'reunião nova');
  await tick(); await tick();
  assert.deepEqual(session.transcript.map(item => item.text), ['reunião nova']);
  assert.equal(session.asrPending, 0);
  session.stop();
});

test('fila limitada rejeita excesso e retenção em RAM tem teto explícito', async () => {
  const session = new MeetingSession({ maxPendingSegments: 2, maxTranscriptEntries: 1 });
  session.begin(); session.activate();
  let release;
  assert.equal(session.enqueue('remote', segment, () => new Promise(resolve => { release = resolve; })), true);
  await tick();
  assert.equal(session.enqueue('me', segment, async () => 'segunda'), true);
  assert.equal(session.enqueue('me', segment, async () => 'excesso'), false);
  assert.equal(session.stats.droppedSegments, 1);
  release('primeira');
  await tick(); await tick(); await tick();
  assert.equal(session.transcript.length, 1);
  assert.equal(session.transcript[0].text, 'segunda');
  assert.equal(session.stats.prunedEntries, 1);
  session.stop({ discard: true });
  assert.deepEqual(session.transcript, []);
});

test('segmento inválido/grande e áudio fora de captura não entram na fila', () => {
  const session = new MeetingSession({ maxSamplesPerSegment: 320 });
  assert.equal(session.enqueue('remote', segment, async () => 'x'), false);
  session.begin(); session.activate();
  assert.equal(session.enqueue('unknown', segment, async () => 'x'), false);
  assert.equal(session.enqueue('me', { ...segment, samples: new Int16Array(321) }, async () => 'x'), false);
  session.stop();
});

test('timeout do ASR é falha explícita e libera a fila', async () => {
  const session = new MeetingSession({ segmentTimeoutMs: 5 });
  session.begin(); session.activate();
  session.enqueue('remote', segment, async () => new Promise(() => {}));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(session.stats.asrErrors, 1);
  assert.equal(session.asrPending, 0);
  session.stop();
});
