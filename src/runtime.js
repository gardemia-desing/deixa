import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AudioCapture } from './capture.js';
import { WhisperClient } from './asr.js';
import { LlmLane } from './llm-lane.js';
import { buildAsrPrompt, deriveVocabulary } from './asr-vocabulary.js';
import { Copilot, looksLikeQuestion } from './copilot.js';
import { classifyUtterance } from './classifier.js';
import { buildAnswersExport, buildMeetingNote, buildMinutes, meetingNoteFilename, minutesFilename } from './minutes.js';
import { extractInsights, radarIsEmpty, writeMeetingNote } from './knowledge-meeting.js';
import { previewSnippets } from './preview.js';
import { InsightEngine, publicState } from './insights.js';
import { SteeringEngine } from './steering.js';
import { SessionContext } from './session-context.js';
import { AttachmentStore } from './attachments.js';
import { VisualEngine } from './visuals.js';
import { EgressGuard } from './egress-guard.js';
import { KnowledgeBase, eligibleKnowledgePaths } from './kb.js';
import { LiveContext } from './live-context.js';
import { AgentService, loadAgentsConfig } from './agents.js';
import { KnowledgeFeed } from './knowledge-feed.js';
import { SpeechChunker } from './vad.js';
import { AutoDriver, isMeetingInput } from './autopilot.js';
import { EgressPolicy, endpoint, isTrustedLocal } from './policy.js';
import { PRESETS, createProvider } from './providers/index.js';
import { DualEngineProvider } from './providers/failover.js';
import { MeetingSession, abortable } from './session.js';
import { ECHO_DEFAULTS, isEcho } from './echo.js';
import { HttpError } from './http-app.js';
import { captureExitFailure, startFailure } from './failures.js';

const execFileAsync = promisify(execFile);

/** timeout (30 s) != cancelado (trocada por outra pergunta ou parada) != erro inesperado. */
export function answerFailureReason(error, signal) {
  if (error?.name === 'TimeoutError' || signal?.reason?.name === 'TimeoutError') return 'timeout';
  return signal?.aborted ? 'cancelled' : 'error';
}

export function createRuntime(config, adapters = {}) { return new MeetingRuntime(config, adapters); }

/** Pista dedicada so para o Ollama local confiavel; provider injetado (testes) nao usa pista. */
function createLane(config, adapters, trusted) {
  if (adapters.lane) return adapters.lane;
  if (!trusted || !config.llmLane?.enabled || adapters.provider) return null;
  return new LlmLane(config.llmLane, { model: config.copilot.model || PRESETS.ollama.model });
}

class MeetingRuntime extends EventEmitter {
  constructor(config, adapters) {
    super();
    new EgressPolicy().assert('asr', config.asr.url);
    this.config = config;
    this.policy = new EgressPolicy();
    this.session = new MeetingSession({}, { echo: config.echo });
    this.capture = adapters.capture ?? new AudioCapture(config.capture);
    this.asrVocabulary = buildAsrPrompt(config.asr.prompt);
    this.whisper = adapters.whisper ?? new WhisperClient(config.asr, { promptProvider: () => this.asrPrompt() });
    const trusted = config.copilot.provider === 'ollama' && isTrustedLocal('llm', config.copilot.baseUrl || PRESETS.ollama.baseUrl);
    this.trustedLocal = trusted;
    this.savedMeetings = new Map();
    this.knowledge = new KnowledgeBase(eligibleKnowledgePaths(config.knowledge, trusted), config.knowledge.maxChunkChars, trusted);
    this.knowledge.load();
    this.publicKnowledge = new KnowledgeBase(eligibleKnowledgePaths(config.knowledge, false), config.knowledge.maxChunkChars, false);
    this.publicKnowledge.load();
    this.feed = this.createFeed(config, adapters);
    this.lane = createLane(config, adapters, trusted);
    this.context = new SessionContext();
    this.attachments = new AttachmentStore({ extractBinary: config.extract?.binary, extractor: adapters.extractor });
    this.initEngines(config, adapters);
    this.initAssistants(config, adapters);
    this.bindEvents();
    this.feed?.start();
  }

  initEngines(config, adapters) {
    this.engine = this.createEngine(config, adapters);
    this.copilot = new Copilot(config.copilot, this.knowledge, { policy: this.policy, provider: this.engine, lane: this.lane });
    this.insights = new InsightEngine(config.insights, this.engine, this.knowledge, {
      getKnowledge: () => this.activeKnowledge(),
      getContext: () => this.context.snapshot(),
      getAttachments: () => this.attachments.contextItems(null, { remote: this.engine.isRemoteActive() }),
      isRichMode: () => this.engine.isRemoteActive(),
    });
    this.steering = new SteeringEngine(config.steering ?? {}, this.engine, () => this.activeKnowledge());
    this.visuals = new VisualEngine(this.engine);
  }

  initAssistants(config, adapters) {
    this.probe = adapters.probe ?? (async () => {
      const bin = process.env.MEETLY_CALL_PROBE_BIN || join(config.root, 'bin/meetly-call-probe');
      const { stdout } = await execFileAsync(bin, [], { timeout: 5000, maxBuffer: 32768 });
      return isMeetingInput(JSON.parse(stdout));
    });
    this.pilot = new AutoDriver({ start: () => this.beginCapture(), stop: () => this.stopCapture(), capturing: () => this.session.capturing });
    this.pilotTimer = null;
    this.pilotMessage = '';
    this.probeGeneration = 0;
    this.features = this.defaultFeatures();
    this.liveContext = new LiveContext({ knowledge: this.knowledge, sessionId: () => this.session.id, emit: payload => this.send('context', payload),
      limits: { minScore: config.liveContext?.minScore ?? 3.5 }, vocabulary: config.asr?.prompt ?? '' });
    this.agents = this.createAgents(config, adapters);
  }

  /** Motor dual: local padrao + DeepSeek V4 Flash opt-in (sessao publica + egress-guard + failover). */
  createEngine(config, adapters) {
    const local = adapters.provider ?? createProvider(config.copilot, { policy: this.policy, lane: this.lane });
    let remote = adapters.remoteProvider ?? null;
    if (!remote && !adapters.provider && config.remote?.provider) {
      try {
        remote = createProvider(
          { ...config.copilot, provider: config.remote.provider, model: config.remote.model || 'deepseek-flash', baseUrl: '' },
          { policy: this.policy },
        );
      } catch { remote = null; }
    }
    const guard = new EgressGuard({ sensitiveFile: config.remote?.sensitiveGuardFile ?? '' });
    return new DualEngineProvider({
      local, remote, policy: this.policy, guard, remoteVision: Boolean(config.remote?.vision),
      onEvent: (kind, detail) => this.onEngineEvent(kind, detail),
    });
  }

  onEngineEvent(kind, detail) {
    if (kind !== 'fallback') return;
    const messages = {
      sensitive_term: 'Conteúdo sensível detectado — processado localmente por segurança.',
      confidential_source: 'Base confidencial protegida — processado localmente.',
      vision_local: 'Print analisado localmente (privacidade e visão local).',
      remote_error: `DeepSeek indisponível — modelo local assumiu (pausa de ${detail.cooldownSec ?? 45} s).`,
    };
    const msg = messages[detail?.reason];
    if (msg) this.send('log', { level: 'info', message: msg });
    this.sendStatus();
  }

  /** Base ativa conforme motor: DeepSeek nunca enxerga knowledge/confidencial/. */
  activeKnowledge() {
    return this.engine.isRemoteActive() ? this.publicKnowledge : this.knowledge;
  }

  readinessMetrics() {
    return {
      transcriptCount: this.session.transcript.length,
      attachmentsCount: this.attachments.items.length,
      matchedContext: this.liveContext?.recent?.length ?? 0,
    };
  }

  /** Mandar para agente: config validada (inválida cai nos padrões, com o erro no status) e lançador injetável. */
  createAgents(config, adapters) {
    const home = adapters.home ?? homedir();
    const loaded = loadAgentsConfig(config.agents?.file, { home });
    return new AgentService({ config: loaded.config, configError: loaded.error, home, workspaceRoot: config.agents?.root ?? join(config.root, '.agentes'),
      knowledgeRoot: config.knowledge.paths[0] ?? '', source: () => this.agentSource(), runner: adapters.agentRunner, launch: adapters.agentLaunch, reveal: adapters.agentReveal,
      log: message => this.send('log', { level: 'info', message }), onChange: () => this.sendStatus() });
  }

  /** O que o agente pode levar da reunião atual (só leitura; o texto dos trechos da base nunca entra). */
  agentSource() {
    const { session } = this;
    return { sessionId: session.id, capturing: session.capturing, startedAt: session.transcript[0]?.at, state: this.insights.state, answers: [...session.answers],
      transcript: [...session.transcript], contextRefs: this.liveContext.recentRefs() };
  }

  agentPreview(payload) { return this.agents.preview(payload); }
  agentLaunch(payload) { return this.agents.launch(payload); }
  agentReveal(payload) { return this.agents.reveal(payload); }

  /** Alimentação contínua da base (Vault): só existe quando há arquivo de fontes configurado. */
  createFeed(config, adapters) {
    if (!config.knowledge.sourcesFile) return null;
    return new KnowledgeFeed({ sourcesFile: config.knowledge.sourcesFile, knowledge: this.knowledge, knowledgeRoot: config.knowledge.paths[0], home: adapters.home ?? homedir(),
      onChange: () => this.sendStatus(), log: (message, level = 'info') => this.send('log', { level, message }), ...adapters.feed });
  }

  bindEvents() {
    this.capture.on('pcm', ({ source, samples }) => { if (this.session.capturing) this.chunkers?.[source]?.push(samples); });
    this.capture.on('error', () => this.captureFailed(captureExitFailure(null)));
    this.capture.on('exit', (code, detail) => this.captureFailed(captureExitFailure(code, detail)));
    this.session.on('transcript', entry => {
      this.send('transcript', entry);
      if (this.features.liveContext && this.session.capturing) this.liveContext.onEntry(entry);
      if (entry.speaker === 'remote') this.scheduleAnswer(entry);
    });
    this.session.on('status', () => this.sendStatus());
    // O aviso forte ("A transcrição parou") vem do status; aqui só a primeira falha da sequência.
    this.session.on('asr:error', () => { if (this.session.asrStreak === 1) this.log('Falha na transcrição de um trecho; tentando o próximo.'); });
    this.session.on('reset', data => { this.liveContext?.forget(); this.send('reset', data); });
    this.session.on('retract', data => { this.liveContext?.retract(data.ids); this.send('retract', data); });
    this.insights.on('insight', data => {
      this.session.stats.insightRuns++;
      this.send('insight', data);
      if (this.features.steering && this.session.capturing) this.maybeSteer();
      this.sendStatus();
    });
    this.insights.on('clarification', raw => {
      const proposed = this.context.proposeClarification(raw);
      if (proposed) { this.send('context:state', this.context.snapshot(this.readinessMetrics())); this.sendStatus(); }
    });
    this.insights.on('briefing', card => { this.session.stats.briefings++; this.send('briefing', card); this.sendStatus(); });
    this.insights.on('error', error => { this.session.stats.insightErrors++; this.log(error?.message || 'Análise indisponível.', 'radar'); });
    this.steering.on('steer', payload => { this.send('steer', payload); this.sendStatus(); });
    this.steering.on('error', () => { this.log('Não consegui atualizar o movimento de condução agora.', 'radar'); });
  }

  /** Helper de captura caiu: permissão negada vira aviso persistente com atalho para os Ajustes. */
  captureFailed(failure) {
    if (!this.session.capturing) return;
    this.send('alert', { id: 'capture', level: 'error', message: failure.message, code: failure.code,
      ...(failure.pane ? { pane: failure.pane } : {}) });
    void this.stop();
  }

  /** Liga/desliga da reunião: começam no padrão da configuração (desligados) e voltam a ele ao parar. */
  defaultFeatures() {
    return {
      autoAnswer: Boolean(this.config.copilot.autoAnswer),
      insights: Boolean(this.config.insights.enabled),
      liveContext: this.config.liveContext?.enabled ?? true,
      steering: Boolean(this.config.steering?.enabled),
    };
  }

  /** Interruptores da sessão (Responder sozinho, Radar, Contexto, Conduzir, Modo): só em memória. */
  setFeatures({ autoAnswer, insights, liveContext, steering, mode } = {}) {
    if (typeof liveContext === 'boolean') {
      this.features.liveContext = liveContext;
      if (!liveContext) this.liveContext.forget();
    }
    if (typeof autoAnswer === 'boolean') {
      this.features.autoAnswer = autoAnswer;
      if (!autoAnswer) clearTimeout(this.session.pendingAuto);
    }
    if (typeof steering === 'boolean') {
      this.features.steering = steering;
      if (!steering) this.steering.stop();
    }
    if (typeof mode === 'string') {
      this.context.update({ mode });
      this.send('context:state', this.context.snapshot(this.readinessMetrics()));
    }
    if (typeof insights === 'boolean' && insights !== this.features.insights) {
      this.features.insights = insights;
      if (insights) {
        this.context.ensureOpeningQuestion(this.readinessMetrics());
        this.send('context:state', this.context.snapshot(this.readinessMetrics()));
      }
      if (this.session.capturing) {
        if (insights) this.insights.start(() => this.session.transcript);
        else this.insights.stop();
      }
    }
    this.sendStatus();
    return { features: { ...this.features }, mode: this.context.mode };
  }

  send(event, data) { this.emit('event', event, data); }
  sendStatus() { this.send('status', this.status()); }
  log(message, scope) { this.send('log', { level: 'error', message, ...(scope ? { scope } : {}) }); }

  status() {
    const cfg = this.config;
    return { sessionId: this.session.id, phase: this.session.phase, capturing: this.session.capturing,
      autopilot: { enabled: this.pilot.pilot.enabled, message: this.pilotMessage },
      asr: { vocabulary: { curated: this.asrVocabulary.curated, automatic: this.asrVocabulary.automatic, chars: this.asrVocabulary.chars } },
      liveContext: { enabled: this.features.liveContext, minScore: this.liveContext.limits.minScore },
      agents: this.agents.status(),
      asrPending: this.session.asrPending, asrStalled: this.session.asrStalled, answering: this.session.currentAnswer !== null,
      knowledgeChunks: this.knowledge.chunks.length, knowledgeSync: this.feed?.status() ?? { enabled: false }, confidentialAllowed: this.knowledge.allowConfidential,
      confidentialSkipped: this.knowledge.skippedConfidential, insights: publicState(this.insights.state), briefings: this.insights.briefings,
      transcriptEntries: this.session.transcript.length, answerEntries: this.session.answers.length, stats: this.session.stats,
      privacy: { remotePublic: this.policy.remotePublic, storage: 'ephemeral' },
      engine: this.engine.status(),
      meetingContext: this.context.snapshot(this.readinessMetrics()),
      steering: this.steering.state(),
      attachments: this.attachments.list(),
      visualCount: this.visuals.items.length,
      startedAt: this.session.transcript[0]?.at ?? null,
      sessionEpoch: this.session.epoch,
      config: { provider: cfg.copilot.provider, model: cfg.copilot.model || PRESETS[cfg.copilot.provider]?.model || 'não definido',
        effort: cfg.copilot.effort, fast: cfg.copilot.fast, language: cfg.asr.language, insights: this.features.insights, autoAnswer: this.features.autoAnswer, liveContext: this.features.liveContext, steering: this.features.steering, mode: this.context.mode,
        captureSystem: cfg.capture.system, captureMic: cfg.capture.mic } };
  }

  transcript() { return { sessionId: this.session.id, transcript: [...this.session.transcript], answers: [...this.session.answers] }; }
  /**
   * Ata e export de respostas: Markdown montado em memoria e devolvido ao
   * navegador por pedido do usuario. O servidor nunca grava isto em disco.
   */
  minutes(kind = 'ata') {
    const { transcript, answers } = this.session;
    const steering = [this.steering.current, ...this.steering.history].filter(Boolean);
    const markdown = kind === 'respostas'
      ? buildAnswersExport({ answers, transcript })
      : buildMinutes({ state: this.insights.state, transcript, answers, briefings: this.insights.briefings, steering });
    const filename = minutesFilename(transcript[0]?.at ?? Date.now()).replace('ata-', kind === 'respostas' ? 'respostas-' : 'ata-');
    return { markdown, filename };
  }

  getInsights() { return { state: publicState(this.insights.state), briefings: this.insights.briefings }; }
  getSteering() { return this.steering.state(); }
  listAttachments() { return this.attachments.list(); }
  listVisuals() { return this.visuals.list(); }
  getAttachment(id) {
    const item = this.attachments.get(id);
    if (!item) throw new HttpError(404, 'Anexo não encontrado.');
    return item;
  }

  /** Atualiza tema, objetivo, pauta, foco ou responde/dispensa pergunta de calibracao do Radar. */
  updateRadarContext(payload = {}) {
    if (payload.answerClarification) {
      this.context.answerClarification(payload.answerClarification);
    } else if (payload.dismissClarification) {
      this.context.dismissClarification(payload.dismissClarification);
    } else {
      this.context.update(payload);
    }
    const snap = this.context.snapshot(this.readinessMetrics());
    this.send('context:state', snap);
    this.sendStatus();
    return { meetingContext: snap };
  }

  /** Edicao direta de itens do Radar pelo usuario (adicionar assunto, fixar, editar, resolver, dispensar). */
  mutateRadarItem(payload) {
    const state = this.insights.mutate(payload);
    if (!state) throw new HttpError(400, 'Alteração inválida no Radar.');
    if (payload.action === 'add' && payload.field === 'topics' && payload.focus) {
      this.context.update({ focusTopic: payload.text });
      this.send('context:state', this.context.snapshot(this.readinessMetrics()));
    }
    this.sendStatus();
    return { state };
  }

  /** Adiciona print ou arquivo em RAM ancorado na fala (ou global) com extracao OCR/PDF local. */
  async addAttachment(payload) {
    const anchor = payload.anchorSegmentId
      ? this.session.transcript.find(entry => entry.id === payload.anchorSegmentId)
      : this.session.transcript.at(-1);
    try {
      const summary = await this.attachments.add({
        name: payload.name,
        dataBase64: payload.dataBase64,
        text: payload.text,
        note: payload.note,
        anchorSegmentId: payload.global ? null : (payload.anchorSegmentId ?? anchor?.id ?? null),
        at: anchor?.at ?? Date.now(),
      });
      this.send('attachment:add', summary);
      this.sendStatus();
      return { attachment: summary };
    } catch (error) {
      throw new HttpError(400, error?.message || 'Não consegui anexar este arquivo.');
    }
  }

  removeAttachment(id) {
    if (!this.attachments.remove(id)) throw new HttpError(404, 'Anexo não encontrado.');
    this.send('attachment:remove', { id });
    this.sendStatus();
    return { removed: true };
  }

  /** Gera ou refina diagrama/quadro visual rapido pronto para mostrar na call. */
  async generateVisual(payload) {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.session.controller.signal, AbortSignal.timeout(45_000)]);
    const selection = this.resolveSelection(payload.selectedIds, payload.selectedText);
    const attachments = this.attachments.contextItems(payload.attachmentIds, { remote: this.engine.isRemoteActive() });
    if (!this.engine.isRemoteActive() && this.trustedLocal) this.insights.yieldToAnswer();
    try {
      const visual = await this.visuals.generate({
        promptText: payload.prompt ?? '',
        kind: payload.kind ?? 'auto',
        context: this.context.snapshot(),
        window: this.session.transcript.slice(-20),
        selection,
        attachments,
        refineId: payload.refineId ?? null,
        signal,
      });
      this.send('visual', visual);
      this.sendStatus();
      return { visual };
    } catch (error) {
      throw new HttpError(502, error?.message || 'Não consegui gerar o diagrama.');
    } finally {
      if (!this.engine.isRemoteActive() && this.trustedLocal) this.insights.resumeAfterAnswer();
    }
  }

  /** Dispara movimento tatico "Conduzir" (automatico apos ciclo do Radar ou forcado pelo usuario). */
  maybeSteer({ selection = null, force = false } = {}) {
    const readiness = this.context.snapshot(this.readinessMetrics()).readiness;
    if (!force && readiness.level === 'cold') {
      this.context.ensureOpeningQuestion(this.readinessMetrics());
      this.send('context:state', this.context.snapshot(this.readinessMetrics()));
      return Promise.resolve(null);
    }
    return this.steering.run({
      state: this.insights.state,
      context: this.context.snapshot(),
      window: this.session.transcript.slice(-16),
      selection,
      attachments: this.attachments.contextItems(null, { remote: this.engine.isRemoteActive() }),
      force,
    });
  }

  async steerNow(payload = {}) {
    const selection = this.resolveSelection(payload.selectedIds, payload.selectedText);
    const move = await this.maybeSteer({ selection, force: true });
    if (!move) throw new HttpError(502, 'Não consegui sugerir um movimento agora. Tente com mais contexto ou tema.');
    return { move };
  }

  resolveSelection(selectedIds = [], selectedText = '') {
    const ids = Array.isArray(selectedIds) ? selectedIds.slice(0, 20) : [];
    const byId = ids.length ? new Map(this.session.transcript.map(e => [e.id, e])) : null;
    const entries = ids.map(id => byId.get(id)).filter(Boolean);
    const parts = entries.map(e => `${e.speaker === 'me' ? 'eu' : 'eles'}: ${e.text}`);
    const free = typeof selectedText === 'string' ? selectedText.trim().slice(0, 2000) : '';
    if (free && !parts.some(line => line.includes(free))) parts.push(free);
    if (parts.length === 0) return null;
    const first = entries[0] ?? null;
    return { text: parts.join('\n'), ids, segmentId: first?.id ?? null, segmentAt: first?.at ?? null };
  }
  /** Prompt do whisper-server: vocabulario curado + termos da base (se ligado). Sem os termos no status. */
  asrPrompt() {
    const auto = this.config.asr.autoVocabulary ? deriveVocabulary(this.knowledge.chunks) : [];
    this.asrVocabulary = buildAsrPrompt(this.config.asr.prompt, auto);
    return this.asrVocabulary.prompt;
  }

  reloadKnowledge() {
    const count = this.knowledge.load();
    this.publicKnowledge.load();
    this.sendStatus();
    return count;
  }

  /** "Recarregar base" com o Vault ligado: sincroniza e recarrega; sem Vault, recarrega só a pasta. */
  async syncKnowledge() {
    if (!this.feed || !this.feed.status().enabled) return { synced: false, chunks: this.reloadKnowledge() };
    return { synced: true, ...await this.feed.run({ force: true }) };
  }

  /**
   * "Salvar na base": grava decisões e compromissos da reunião (nunca a
   * transcrição) em confidencial/reunioes/. Com o Radar vazio e modelo local,
   * extrai uma vez antes; qualquer falha na extração salva o que houver.
   */
  async saveMeeting(sessionId) {
    const { session } = this;
    if (session.phase !== 'review') throw new HttpError(409, 'A reunião ainda não terminou. Pare a captura para salvar na base.', 'not_review');
    if (sessionId !== session.id) throw new HttpError(409, 'Esta reunião não é mais a atual.', 'session_changed');
    if (session.transcript.length === 0) throw new HttpError(409, 'Não há falas nesta reunião para resumir.', 'empty_meeting');
    if (this.savingMeeting) throw new HttpError(409, 'Já estou salvando esta reunião. Espere terminar.', 'busy');
    this.savingMeeting = true;
    const epoch = session.epoch;
    try {
      const extraction = await this.extractForSave();
      if (epoch !== session.epoch || sessionId !== session.id) throw new HttpError(409, 'A reunião mudou enquanto eu salvava. Nada foi gravado.', 'session_changed');
      return this.writeMeeting(sessionId, extraction);
    } finally { this.savingMeeting = false; }
  }

  /** `extracted:false` sempre traz o motivo: radar (já havia), provider (modelo não confiável), timeout, error, incomplete. */
  async extractForSave() {
    if (!radarIsEmpty(this.insights)) return { extracted: false, reason: 'radar' };
    if (!this.trustedLocal) return { extracted: false, reason: 'provider' };
    const result = await extractInsights(this.insights, this.session.transcript);
    return result.ok ? { extracted: true } : { extracted: false, reason: result.reason };
  }

  writeMeeting(sessionId, extraction) {
    const { transcript, answers } = this.session;
    const at = transcript[0]?.at ?? Date.now();
    const note = buildMeetingNote({ state: this.insights.state, answers, briefings: this.insights.briefings, at });
    if (note.sections === 0) throw new HttpError(409, 'Nada para guardar: o Radar não registrou decisões, compromissos nem assuntos. Copie a ata se quiser o resto.', 'nothing_to_save');
    // A raiz vem da configuração: com modelo não confiável o índice nem lista a raiz, mas a nota ainda é gravada.
    // Re-salvar a mesma reunião sobrescreve o mesmo arquivo, mesmo que o assunto principal mude.
    const filename = this.savedMeetings.get(sessionId) ?? meetingNoteFilename(at, this.insights.state);
    let file;
    try { file = writeMeetingNote(this.config.knowledge.paths[0], filename, note.markdown); }
    catch { throw new HttpError(500, 'Não consegui gravar na pasta da base. Confira a pasta e tente de novo.', 'write_failed'); }
    this.savedMeetings.set(sessionId, filename);
    if (this.savedMeetings.size > 20) this.savedMeetings.delete(this.savedMeetings.keys().next().value);
    const chunks = this.knowledge.load();
    this.feed?.markLoaded();
    this.sendStatus();
    // Com modelo local a nota confidencial precisa estar no indice; se o limite de arquivos a cortou, avisa em vez de "Salvo".
    const indexed = this.trustedLocal ? this.knowledge.chunks.some(chunk => chunk.source === file) : undefined;
    return { file, chunks, ...extraction, ...(indexed === false ? { indexed: false, indexReason: 'limit' } : {}) };
  }

  consent(value) {
    if (value.engine === 'local') {
      this.engine.setMode('local');
      this.policy.reset();
      this.sendStatus();
      return { engine: this.engine.status() };
    }
    if (this.session.phase === 'idle') throw new HttpError(409, 'Inicie uma sessão antes de autorizar IA remota.');
    if (value.sessionId !== this.session.id || value.sessionEpoch !== this.session.epoch) throw new HttpError(409, 'Autorização de outra sessão ou etapa.');
    try { this.policy.consent(value); } catch { throw new HttpError(400, 'Confirme explicitamente uma sessão pública.'); }
    if (value.engine === 'deepseek') {
      try { this.engine.setMode('deepseek'); } catch (error) { throw new HttpError(400, error.message); }
    }
    this.sendStatus();
    return { engine: this.engine.status() };
  }

  async start() { await this.setPilot(false); return this.beginCapture(); }

  beginCapture() {
    if (this.session.capturing) return Promise.resolve({ started: false });
    if (this.preparation) return this.preparation.promise;
    this.session.begin();
    this.manualBrief = false;
    this.policy.reset();
    this.engine.resetSession();
    this.insights.reset();
    this.steering.reset();
    this.attachments.reset();
    this.visuals.reset();
    this.context.reset();
    this.chunkers = Object.fromEntries(['remote', 'me'].map(speaker => [speaker,
      new SpeechChunker(this.config.vad, segment => {
        // Trecho fechou: parcial em voo perde a vez (o final tem prioridade no
        // whisper-server serial) e o rascunho sai da tela mesmo sem final.
        this.partialController?.abort();
        this.send('partial', { sessionId: this.session.id, speaker, text: '' });
        const accepted = this.session.enqueue(speaker, segment, (samples, options) => this.whisper.transcribe(samples, options));
        if (!accepted) this.log('Fila de transcrição cheia; um segmento foi descartado.');
      })]));
    const task = { epoch: this.session.epoch };
    this.preparation = task;
    task.promise = this.prepare(task.epoch).finally(() => { if (this.preparation === task) this.preparation = null; });
    return task.promise;
  }

  async prepare(epoch) {
    const signal = this.session.controller.signal;
    this.sendStatus();
    try {
      const result = await abortable(this.whisper.ensureRunning({ signal }), signal);
      signal.throwIfAborted();
      if (epoch !== this.session.epoch) throw new Error('Sessão encerrada.');
      this.session.activate();
      // Sem await: a captura nao espera o modelo carregar; ate a pista subir, vale o Ollama compartilhado.
      this.lane?.start();
      this.capture.start();
      this.startPartials();
      if (this.features.insights) this.insights.start(() => this.session.transcript);
      this.sendStatus();
      return result;
    } catch (error) {
      // Parar/cancelar durante a preparação não é falha: quem pediu já sabe.
      if (epoch !== this.session.epoch) throw new HttpError(409, startFailure({ code: 'cancelled' }).message, 'cancelled');
      this.stopCapture();
      const failure = startFailure(error);
      throw new HttpError(503, failure.message, failure.code);
    }
  }

  /** Reinicia o whisper com a captura e a sessão intactas (as falas já feitas ficam). */
  async restartAsr() {
    if (!this.session.capturing) throw new HttpError(409, 'A reunião não está em captura.');
    if (this.asrRestarting) throw new HttpError(409, 'Já estou reiniciando a transcrição.');
    const epoch = this.session.epoch;
    this.asrRestarting = true;
    let restarted = false;
    try {
      const result = await this.whisper.restart({ signal: this.session.controller.signal });
      // Whisper externo não é da Deixa: nada foi reiniciado, então o aviso de falhas continua valendo.
      restarted = result?.started === true;
      if (restarted && epoch === this.session.epoch) this.session.asrStreak = 0;
    } catch (error) {
      if (epoch !== this.session.epoch) throw new HttpError(409, startFailure({ code: 'cancelled' }).message, 'cancelled');
      const failure = startFailure(error);
      throw new HttpError(503, failure.message, failure.code);
    } finally {
      this.asrRestarting = false;
      this.sendStatus();
    }
    if (!restarted) throw new HttpError(409, 'A transcrição local não é gerenciada pela Deixa. Reinicie o serviço de transcrição por fora.');
    return { restarted: true };
  }

  stopCapture({ discard = false } = {}) {
    this.stopPartials();
    this.session.stop({ discard });
    this.manualBrief = false;
    this.preparation = null;
    this.policy.reset();
    this.engine.setMode('local');
    this.insights.stop();
    this.steering.stop();
    clearTimeout(this.session.pendingAuto);
    this.features = this.defaultFeatures();
    this.liveContext.reset();
    this.chunkers = null; // Never flush a segment into the next meeting.
    this.capture.stop();
    this.whisper.stop(); // Only an owned whisper process is terminated.
    this.lane?.stop(); // Fim da reuniao: o modelo dedicado sai da memoria.
    if (discard) {
      this.insights.reset();
      this.steering.reset();
      this.attachments.reset();
      this.visuals.reset();
      this.context.reset();
      this.liveContext.forget();
      this.send('reset', { sessionId: this.session.id });
    }
    this.sendStatus();
  }

  startPartials() {
    this.stopPartials();
    const { intervalMs } = this.config.partials ?? {};
    if (!intervalMs) return;
    this.partialTimer = setInterval(() => { void this.pollPartials(); }, intervalMs);
    this.partialTimer.unref?.();
  }

  stopPartials() {
    clearInterval(this.partialTimer);
    this.partialTimer = null;
  }

  /**
   * Texto parcial: retranscreve o trecho aberto de cada canal. So roda com a
   * fila de finais vazia (o final sempre tem prioridade) e um de cada vez.
   * Nao entra na transcricao, no radar nem no copiloto: e so exibicao.
   */
  async pollPartials() {
    if (this.partialBusy || !this.session.capturing || this.session.asrPending > 0) return;
    const epoch = this.session.epoch;
    this.partialController = new AbortController();
    const signal = AbortSignal.any([this.session.controller.signal, this.partialController.signal]);
    this.partialBusy = true;
    try {
      const remotes = this.session.transcript.slice(-12).filter(entry => entry.speaker === 'remote');
      for (const speaker of ['remote', 'me']) {
        if (this.session.asrPending > 0 || signal.aborted) break;
        const chunker = this.chunkers?.[speaker];
        const snap = chunker?.snapshot(this.config.partials.minSpeechMs);
        if (!snap) continue;
        const text = await abortable(this.whisper.transcribe(snap.samples, { signal }), signal);
        const stillOpen = chunker.active?.startedAt === snap.startedAt;
        if (epoch !== this.session.epoch || !this.session.capturing || !stillOpen || !text) continue;
        const draft = { speaker, text, at: snap.startedAt, durationMs: snap.durationMs };
        if (speaker === 'remote') remotes.push(draft);
        else if (isEcho(draft, remotes, this.config.echo ?? ECHO_DEFAULTS)) continue;
        this.send('partial', { sessionId: this.session.id, speaker, text: text.slice(0, 2000), at: snap.startedAt });
      }
    } catch {
      // Parcial e descartavel: falha nunca vira erro de ASR nem para a captura.
    } finally {
      this.partialBusy = false;
    }
  }

  async stop() { this.stopCapture(); await this.setPilot(false); }
  async discard() { this.stopCapture({ discard: true }); await this.setPilot(false); }
  async close() { this.feed?.close(); await this.discard(); }

  async setPilot(enabled) {
    clearInterval(this.pilotTimer);
    this.pilotTimer = null;
    this.probeGeneration++;
    if (enabled) {
      this.pilot.enable();
      this.pilotTimer = setInterval(() => { void this.pollPilot(); }, 2000);
      this.pilotTimer.unref();
      void this.pollPilot();
    } else await this.pilot.disable();
    this.sendStatus();
  }

  async pollPilot() {
    if (this.probing || !this.pilot.pilot.enabled) return;
    this.probing = true;
    const generation = this.probeGeneration;
    try {
      let active = null;
      try { active = await this.probe(); } catch { /* unknown is fail-closed */ }
      if (generation !== this.probeGeneration || !this.pilot.pilot.enabled) return;
      this.pilotMessage = active === null ? 'Detector indisponível; piloto será desligado se a falha persistir.' : '';
      await this.pilot.tick(active, Date.now());
      if (!this.pilot.pilot.enabled) clearInterval(this.pilotTimer);
    } catch (error) { this.pilot.pilot.disable(); clearInterval(this.pilotTimer); this.pilotMessage = error instanceof HttpError ? `Piloto desligado: ${error.message}` : 'Piloto desligado.'; }
    finally { this.probing = false; this.sendStatus(); }
  }

  scheduleAnswer(entry) {
    const cfg = this.config.copilot;
    const classified = classifyUtterance(entry.text);
    const actionable = classified.kind !== 'none' || looksLikeQuestion(entry.text);
    if (!this.features.autoAnswer || !actionable || Date.now() - this.session.lastAutoAnswerAt < cfg.autoAnswerCooldownMs) return;
    clearTimeout(this.session.pendingAuto);
    const epoch = this.session.epoch;
    this.session.pendingAuto = setTimeout(() => {
      if (epoch === this.session.epoch && this.session.capturing) {
        const action = classified.kind === 'objection' && this.engine.isRemoteActive() ? 'rebut' : 'answer';
        void this.runAnswer({ question: entry.text, trigger: 'auto', action, segmentId: entry.id, segmentAt: entry.at });
      }
    }, cfg.autoAnswerDebounceMs);
  }

  async ask(input, options = {}) {
    const raw = typeof input === 'string' ? input : String(input?.question ?? '');
    const opts = typeof input === 'object' && input !== null ? input : options;
    const selection = this.resolveSelection(opts.selectedIds, opts.selectedText);
    const action = ['answer', 'insight', 'rebut', 'summarize', 'custom'].includes(opts.action) ? opts.action : 'answer';
    const lastRemote = [...this.session.transcript].reverse().find(entry => entry.speaker === 'remote');
    const defaults = { insight: 'Insight tático sobre o ponto selecionado', rebut: 'Como rebater / responder a esta objeção', summarize: 'Resumir o que foi alinhado até aqui' };
    const question = raw.trim() || selection?.text?.split('\n')[0]?.slice(0, 240) || defaults[action] || lastRemote?.text;
    if (!question) throw new HttpError(400, 'Informe uma pergunta, selecione um trecho ou transcreva uma fala.');
    void this.runAnswer({
      question,
      trigger: 'manual',
      action,
      selection,
      attachmentIds: Array.isArray(opts.attachmentIds) ? opts.attachmentIds : [],
      engine: opts.engine === 'local' || opts.engine === 'deepseek' ? opts.engine : undefined,
      segmentId: selection?.segmentId ?? lastRemote?.id ?? null,
      segmentAt: selection?.segmentAt ?? lastRemote?.at ?? null,
    });
    return { accepted: true };
  }

  async runAnswer(input, legacyTrigger) {
    const req = typeof input === 'string' ? { question: input, trigger: legacyTrigger ?? 'manual', action: 'answer' } : input;
    const { question, trigger = 'manual', action = 'answer', selection = null, attachmentIds = [], engine, segmentId = null, segmentAt = null } = req;
    this.session.currentAnswer?.abort();
    const controller = new AbortController();
    this.session.currentAnswer = controller;
    this.session.lastAutoAnswerAt = Date.now();
    const epoch = this.session.epoch;
    const id = randomUUID();
    const signal = AbortSignal.any([controller.signal, this.session.controller.signal, AbortSignal.timeout(35_000)]);
    const active = () => epoch === this.session.epoch && !signal.aborted && this.session.currentAnswer === controller;
    const useRemote = engine !== 'local' && this.engine.isRemoteActive();
    // Modelo local atende 1 pedido por vez: a resposta passa na frente do ciclo do Radar.
    if (!useRemote && this.trustedLocal) this.insights.yieldToAnswer();
    try {
      const kb = useRemote ? this.publicKnowledge : this.knowledge;
      const query = selection?.text ? `${question} ${selection.text.slice(0, 400)}` : question;
      const snippets = this.copilot.retrieve(query, kb);
      this.send('answer:start', { id, question, trigger, action, sessionId: this.session.id, segmentId, segmentAt,
        selectionPreview: selection?.text?.slice(0, 180) ?? null, preview: previewSnippets(snippets) });
      const attachCtx = this.attachments.contextItems(attachmentIds.length ? attachmentIds : null, { remote: useRemote });
      const extractiveOnly = action === 'answer' && !useRemote && !selection?.text && attachmentIds.length === 0;
      let result;
      if (extractiveOnly) {
        result = await abortable(this.copilot.answer({ question, transcript: this.session.transcript, snippets },
          delta => { if (active()) this.send('answer:delta', { id, delta }); }, signal), signal);
      } else {
        const images = !useRemote && this.config.extract?.localVision && attachmentIds.length
          ? this.attachments.imagePayloads(attachmentIds) : [];
        result = await abortable(this.copilot.askAction({
          question, action: action === 'answer' ? 'custom' : action, transcript: this.session.transcript,
          snippets, context: this.context.snapshot(), selection, attachments: attachCtx, images, engine,
        }, delta => { if (active()) this.send('answer:delta', { id, delta }); }, signal), signal);
      }
      if (!active()) return;
      const resolvedEngine = result.engine ?? (useRemote ? 'deepseek' : 'local');
      this.session.recordAnswer({ id, question, action, text: result.text, sources: result.sources, coverage: result.coverage,
        engine: resolvedEngine, fallbackReason: result.fallbackReason ?? null, segmentId, segmentAt, at: Date.now() });
      this.send('answer:end', { id, action, sources: result.sources, evidence: result.evidence, coverage: result.coverage,
        usage: result.usage, engine: resolvedEngine, ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}),
        ...(result.degraded ? { degraded: result.degraded } : {}) });
    } catch (error) {
      if (epoch === this.session.epoch) this.send('answer:end', { id, aborted: true, reason: answerFailureReason(error, signal) });
    } finally {
      if (this.session.currentAnswer === controller) {
        this.session.currentAnswer = null;
        this.insights.resumeAfterAnswer();
      }
      this.sendStatus();
    }
  }

  async brief(input) {
    const topic = input.trim();
    if (!topic) throw new HttpError(400, 'Informe o assunto.');
    if (this.manualBrief) throw new HttpError(409, 'Já estou preparando um cartão. Espere terminar.', 'busy');
    const epoch = this.session.epoch;
    this.manualBrief = true;
    let card = null;
    try { card = await this.insights.brief({ label: topic, kind: 'tecnico' }, this.session.transcript.slice(-this.config.insights.windowSegments), { force: true }); }
    finally { if (epoch === this.session.epoch) this.manualBrief = false; }
    // Sem cartão (modelo fora do ar, cancelado ou fila cheia): o cliente precisa saber para não apagar o assunto digitado.
    if (!card) throw new HttpError(502, 'Não consegui preparar este cartão. Tente de novo.', 'brief_failed');
    return { prepared: true };
  }
}
