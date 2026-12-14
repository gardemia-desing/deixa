import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

import { ECHO_DEFAULTS, echoVerdict } from './echo.js';

export function abortable(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** Falhas de transcrição seguidas a partir das quais a UI avisa que a transcrição parou. */
export const ASR_STALL_STREAK = 3;

export class MeetingSession extends EventEmitter {
  constructor(limits = {}, { echo = ECHO_DEFAULTS } = {}) {
    super();
    this.echo = echo;
    this.limits = { maxPendingSegments: 8, maxTranscriptEntries: 2000, maxTranscriptChars: 1000000,
      maxAnswers: 50, maxSamplesPerSegment: 320000, segmentTimeoutMs: 60000, ...limits };
    for (const value of Object.values(this.limits)) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 8000000) throw new RangeError('Limite de sessão inválido.');
    }
    this.epoch = 0;
    this.begin();
    this.phase = 'idle';
  }

  get asrPending() { return this.queue.length + (this.worker ? 1 : 0); }
  get capturing() { return this.phase === 'capturing'; }
  get asrStalled() { return this.asrStreak >= ASR_STALL_STREAK; }

  begin() {
    this.cancel();
    this.id = randomUUID();
    this.transcript = [];
    this.answers = [];
    this.transcriptChars = 0;
    this.stats = { segments: 0, answers: 0, asrErrors: 0, insightRuns: 0, briefings: 0, insightErrors: 0,
      droppedSegments: 0, prunedEntries: 0, cancelledSegments: 0, echoSuppressed: 0 };
    this.phase = 'preparing';
    this.asrStreak = 0;
    this.lastAutoAnswerAt = 0;
    this.emit('reset', { sessionId: this.id });
    return this.id;
  }

  activate() { this.controller.signal.throwIfAborted(); this.phase = 'capturing'; }

  cancel() {
    this.controller?.abort();
    this.currentAnswer?.abort();
    clearTimeout(this.pendingAuto);
    this.pendingAuto = null;
    this.currentAnswer = null;
    this.epoch += 1;
    this.controller = new AbortController();
    this.queue = [];
    this.worker = null;
  }

  stop({ discard = false } = {}) {
    this.stats.cancelledSegments += this.asrPending;
    this.cancel();
    this.phase = discard ? 'idle' : 'review';
    if (discard) { this.transcript = []; this.answers = []; this.transcriptChars = 0; }
    this.emit('status');
  }

  enqueue(speaker, segment, transcribe) {
    const valid = this.capturing && ['me', 'remote'].includes(speaker) && segment?.samples instanceof Int16Array &&
      segment.samples.length > 0 && segment.samples.length <= this.limits.maxSamplesPerSegment &&
      Number.isFinite(segment.startedAt) && Number.isFinite(segment.durationMs);
    if (!valid || this.asrPending >= this.limits.maxPendingSegments) {
      this.stats.droppedSegments += 1;
      this.emit('status');
      return false;
    }
    this.queue.push({ speaker, segment, transcribe, epoch: this.epoch, sessionId: this.id });
    this.pump();
    return true;
  }

  pump() {
    if (this.worker || !this.queue.length) return;
    const job = this.queue.shift();
    this.worker = job;
    this.emit('status');
    void this.process(job).finally(() => {
      if (this.worker !== job) return;
      this.worker = null;
      this.emit('status');
      this.pump();
    });
  }

  async process(job) {
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(this.limits.segmentTimeoutMs)]);
    try {
      const raw = await abortable(job.transcribe(job.segment.samples, { signal }), signal);
      if (signal.aborted || job.epoch !== this.epoch || !this.capturing || typeof raw !== 'string') return;
      this.asrStreak = 0; // silêncio (texto vazio) também prova que o serviço responde
      const text = raw.trim().slice(0, 8000);
      if (!text) return;
      this.addTranscript({ id: randomUUID(), sessionId: job.sessionId, speaker: job.speaker, text,
        at: job.segment.startedAt, durationMs: job.segment.durationMs });
    } catch {
      if (job.epoch === this.epoch) {
        this.stats.asrErrors += 1;
        this.asrStreak += 1;
        this.emit('asr:error');
      }
    }
  }

  addTranscript(entry) {
    const recent = this.transcript.slice(-12);
    const verdict = echoVerdict(entry, recent, this.echo);
    if (verdict.drop) {
      this.stats.echoSuppressed += 1;
      this.emit('status');
      return;
    }
    if (verdict.retract.length) this.retract(verdict.retract);
    this.transcript.push(entry);
    this.transcriptChars += entry.text.length;
    while (this.transcript.length > this.limits.maxTranscriptEntries || this.transcriptChars > this.limits.maxTranscriptChars) {
      this.transcriptChars -= this.transcript.shift().text.length;
      this.stats.prunedEntries += 1;
    }
    this.stats.segments += 1;
    this.emit('transcript', entry);
  }

  retract(ids) {
    const drop = new Set(ids);
    const kept = [];
    for (const entry of this.transcript) {
      if (drop.has(entry.id)) this.transcriptChars -= entry.text.length;
      else kept.push(entry);
    }
    this.stats.echoSuppressed += this.transcript.length - kept.length;
    this.transcript = kept;
    this.emit('retract', { sessionId: this.id, ids: [...drop] });
  }

  recordAnswer(answer) {
    this.answers.push({ ...answer, text: answer.text.slice(0, 12000), sessionId: this.id });
    this.answers = this.answers.slice(-this.limits.maxAnswers);
    this.stats.answers += 1;
  }
}
