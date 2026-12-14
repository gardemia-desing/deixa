import { randomUUID } from 'node:crypto';

export const MODES = Object.freeze(['geral', 'cliente', 'estudo']);
const MAX_CLARIFICATIONS_ASKED = 3;
const MAX_AGENDA_ITEMS = 8;

const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function resolveMode(mode) {
  if (mode === 'reuniao') return 'geral';
  return MODES.includes(mode) ? mode : 'geral';
}

export function openingClarification() {
  return {
    id: 'opening-focus',
    question: 'Qual o foco principal desta conversa?',
    options: ['Fechar decisão', 'Qualificar cliente', 'Alinhar arquitetura', 'Estudo / descoberta'],
    why: 'Com o objetivo claro, o Radar filtra ruído e sugere perguntas certeiras.',
    at: Date.now(),
  };
}

/**
 * Avalia objetivamente se o Radar ja tem contexto suficiente para insights estrategicos.
 * Sem contexto (frio), evita chutar insights rasos e oferece uma calibracao de 1 clique.
 */
export function evaluateReadiness(state, { transcriptCount = 0, attachmentsCount = 0, matchedContext = 0 } = {}) {
  let score = 0;
  const missing = [];
  if (state.theme || state.goal) score += 2;
  else missing.push('tema ou objetivo');
  if (state.agenda.length > 0 || state.clarifications.length > 0 || state.focusTopic) score += 1;
  if (attachmentsCount > 0 || matchedContext > 0) score += 1;
  if (transcriptCount >= 10) score += 2;
  else if (transcriptCount >= 4) score += 1;
  else missing.push('mais contexto da conversa');

  const level = score >= 3 ? 'ready' : score >= 1 ? 'partial' : 'cold';
  const needsCalibration = level !== 'ready' && !state.mutedClarifications && !state.theme && !state.goal;
  return { level, score, missing, needsCalibration };
}

/**
 * Formata o contexto definido pelo usuario num bloco byte-estavel para o prefixo do prompt
 * (Prompt Caching: muda so quando o usuario atualiza tema/objetivo/calibracao).
 */
export function formatStableContext(state) {
  const lines = [];
  const modeLabel = { geral: 'Reunião (foco em decisão, dono e prazo)', cliente: 'Cliente (foco em qualificação, objeção e valor)', estudo: 'Estudo / descoberta (foco em clareza e perguntas-chave)' };
  lines.push(`- Modo: ${modeLabel[resolveMode(state.mode)] ?? modeLabel.geral}`);
  if (state.theme) lines.push(`- Tema definido pelo usuário: ${state.theme}`);
  if (state.goal) lines.push(`- Objetivo: ${state.goal}`);
  if (state.focusTopic) lines.push(`- Foco prioritário agora: ${state.focusTopic}`);
  if (state.agenda?.length) lines.push(`- Pauta / tópicos-alvo: ${state.agenda.join('; ')}`);
  for (const item of state.clarifications ?? []) {
    lines.push(`- Calibração (${item.question}): ${item.answer}`);
  }
  return `## CONTEXTO DA REUNIAO (DEFINIDO PELO USUARIO)\n${lines.join('\n')}`;
}

/** Estado de contexto e calibracao do Radar por sessao (somente em RAM). */
export class SessionContext {
  constructor() {
    this.reset();
  }

  reset() {
    this.theme = '';
    this.goal = '';
    this.mode = 'geral';
    this.agenda = [];
    this.focusTopic = '';
    this.clarifications = [];
    this.pendingClarification = null;
    this.dismissedQuestions = new Set();
    this.mutedClarifications = false;
    this.askedCount = 0;
  }

  update({ theme, goal, mode, agenda, focusTopic, mutedClarifications } = {}) {
    if (theme !== undefined) this.theme = clean(theme, 240);
    if (goal !== undefined) this.goal = clean(goal, 240);
    if (mode !== undefined) this.mode = resolveMode(mode);
    if (focusTopic !== undefined) this.focusTopic = clean(focusTopic, 120);
    if (Array.isArray(agenda)) {
      this.agenda = agenda.map(item => clean(item, 120)).filter(Boolean).slice(0, MAX_AGENDA_ITEMS);
    }
    if (typeof mutedClarifications === 'boolean') {
      this.mutedClarifications = mutedClarifications;
      if (mutedClarifications) this.pendingClarification = null;
    }
    if ((this.theme || this.goal) && this.pendingClarification?.id === 'opening-focus') {
      this.pendingClarification = null;
    }
    return this.snapshot();
  }

  /** Registra uma pergunta curta do Radar (max 1 visivel, max 3 por sessao, nunca bloqueante). */
  proposeClarification({ question, options = [], why = '' } = {}) {
    if (this.mutedClarifications || this.pendingClarification || this.askedCount >= MAX_CLARIFICATIONS_ASKED) return null;
    const text = clean(question, 180);
    if (text.length < 8) return null;
    const key = text.toLowerCase();
    if (this.dismissedQuestions.has(key) || this.clarifications.some(item => item.question.toLowerCase() === key)) return null;
    const cleanOptions = (Array.isArray(options) ? options : []).map(opt => clean(opt, 60)).filter(Boolean).slice(0, 4);
    this.pendingClarification = { id: randomUUID(), question: text, options: cleanOptions, why: clean(why, 160), at: Date.now() };
    this.askedCount += 1;
    return this.pendingClarification;
  }

  /** Oferece calibracao inicial quando o Radar esta ligado mas ainda sem tema/objetivo. */
  ensureOpeningQuestion(metrics) {
    if (this.mutedClarifications || this.pendingClarification || this.askedCount > 0) return this.pendingClarification;
    const readiness = evaluateReadiness(this, metrics);
    if (!readiness.needsCalibration) return null;
    const open = openingClarification();
    if (this.dismissedQuestions.has(open.question.toLowerCase())) return null;
    this.pendingClarification = open;
    this.askedCount += 1;
    return this.pendingClarification;
  }

  answerClarification({ id, answer }) {
    const text = clean(answer, 240);
    if (!text) return null;
    const pending = this.pendingClarification;
    if (pending && (!id || pending.id === id)) {
      if (pending.id === 'opening-focus' && !this.goal) this.goal = text;
      else this.clarifications = [...this.clarifications, { id: pending.id, question: pending.question, answer: text, at: Date.now() }].slice(-6);
      this.pendingClarification = null;
      return this.snapshot();
    }
    this.clarifications = [...this.clarifications, { id: randomUUID(), question: 'Contexto adicional', answer: text, at: Date.now() }].slice(-6);
    return this.snapshot();
  }

  dismissClarification({ id, mute = false } = {}) {
    if (mute) this.mutedClarifications = true;
    if (this.pendingClarification && (!id || this.pendingClarification.id === id)) {
      this.dismissedQuestions.add(this.pendingClarification.question.toLowerCase());
      this.pendingClarification = null;
    }
    return this.snapshot();
  }

  snapshot(metrics) {
    const base = {
      theme: this.theme,
      goal: this.goal,
      mode: this.mode,
      agenda: [...this.agenda],
      focusTopic: this.focusTopic,
      clarifications: this.clarifications.map(item => ({ ...item })),
      pendingClarification: this.pendingClarification ? { ...this.pendingClarification } : null,
      mutedClarifications: this.mutedClarifications,
    };
    return metrics ? { ...base, readiness: evaluateReadiness(this, metrics) } : base;
  }
}
