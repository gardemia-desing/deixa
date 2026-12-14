import { isConfidential, tokenize } from './kb.js';
import { cleanSnippet } from './preview.js';
import { containsSecret } from './knowledge-sync.js';

/**
 * Valores padrão. `minScore` foi calibrado com a base de exemplo do repositório
 * (ver test/live-context.test.js): pergunta/fala sobre um assunto da base
 * chega a 6–14 de BM25 com 2+ termos casados; conversa genérica fica abaixo de 3.
 * 3,5 deixa passar o trecho que realmente fala do assunto e corta o acaso.
 */
export const LIVE_CONTEXT_DEFAULTS = Object.freeze({
  minScore: 3.5, minMatched: 2, minTokens: 2, maxItems: 3, searchLimit: 16,
  pairWindowMs: 30_000, maxQueryChars: 400, dedupMs: 5 * 60_000, throttleMs: 1500, snippetChars: 280, maxTerms: 5,
  strongMaxShare: 0.5, headingBoost: 0.25,
});

/**
 * Só no contexto ao vivo (a busca das respostas do copiloto não muda), aplicado fala a fala:
 * - CHATTER: muleta, cumprimento e verbo genérico que nunca diz o assunto na fala ("bom dia", "tipo",
 *   "funciona", "sem") — sai sempre.
 * - SOFT: palavra que costuma ser logística mas pode ser assunto ("resumo", "email", "reunião", "segunda",
 *   "agendar", "Deixa"). Sai só quando a própria fala não tem 2+ outros termos de assunto: "mando o resumo
 *   por email" não busca; "o resumo de caso do Now Assist vai por email?" busca com resumo e email.
 *   Mesmo quando fica, SOFT só ajuda a ordenar: todo item precisa casar um termo de assunto da fala atual.
 * Medição na base real (3 conjuntos cegos; ruído 29/40 → 5/40 no de validação): docs/.
 */
const CHATTER = new Set([
  'gente', 'tipo', 'cara', 'beleza', 'acho', 'sabe', 'olha', 'sim', 'ser', 'certo', 'falar', 'dizer', 'ver', 'coisa',
  'coisas', 'quer', 'querem', 'quero', 'feito', 'consegue', 'conseguir', 'consigo', 'okay', 'just', 'will', 'yeah',
  'yes', 'sure', 'thanks', 'thank', 'sorry', 'hoje', 'amanha', 'ontem', 'bom', 'boa', 'obrigado', 'obrigada', 'valeu',
  'desculpa', 'pessoal', 'mundo', 'sabado', 'domingo', 'feira', 'alguem', 'algum', 'alguma', 'alguns', 'algumas',
  'rapidinho', 'perfeito', 'combinado', 'explicacao', 'sentido', 'ouvindo', 'ouvir', 'escutar', 'repetir', 'falou',
  'falando', 'anotar', 'encerrar', 'compartilhar', 'tarde', 'manha', 'noite', 'sem', 'funciona', 'funcionar',
  'acontece', 'acontecer', 'entra', 'entrar', 'sair', 'chegar', 'colocar', 'ficam', 'preciso', 'usar', 'usa', 'ajuda',
  'ajudar', 'podemos', 'comecar', 'estava', 'tava', 'sao', 'paulo', 'quanto', 'quanta', 'quantos', 'quantas', 'novo',
  'nova', 'novos', 'novas', 'melhorar', 'esperar', 'pouquinho', 'falta', 'faltam',
]);
const SOFT = new Set([
  'resumo', 'email', 'mail', 'call', 'audio', 'video', 'link', 'tela', 'conexao', 'agenda', 'convite', 'reuniao',
  'pergunta', 'perguntas', 'duvida', 'duvidas', 'mandar', 'enviar', 'momento', 'dia', 'dias', 'hora', 'horas', 'mes',
  'meses', 'microfone', 'time', 'agendar', 'marcar', 'passar', 'caiu', 'cair', 'minuto', 'minutos', 'semana', 'semanas',
  'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'proximo', 'proxima', 'palavra', 'right', 'like', 'can', 'deixa',
  'dois', 'tres', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'vinte', 'trinta', 'meia', 'final', 'fim',
  'proximos', 'proximas', 'passo', 'passos', 'ata', 'participante', 'participantes', 'convidado', 'convidados', 'camera',
  'tempo', 'apresentacao', 'slide', 'slides', 'deck',
]);
/**
 * Termos de UMA fala (o filtro nunca mistura falas: logística de uma não entra na outra).
 * `anchors`: os de assunto (nem CHATTER nem SOFT), sem repetição.
 */
function topicOf(text) {
  const spoken = singular(text);
  const acronyms = new Set(tokenize((spoken.match(ACRONYM) ?? []).join(' ')));
  const keep = (list, token) => !list.has(token) || acronyms.has(token);
  const tokens = tokenize(spoken).filter(token => keep(CHATTER, token));
  const anchors = [...new Set(tokens.filter(token => keep(SOFT, token)))];
  return { tokens: anchors.length >= 2 ? tokens : anchors, anchors };
}
/**
 * Sigla como foi dita (IRM, GRC, SecOps, IntegrationHub): 3–16 letras/dígitos ASCII com 2+ maiúsculas, palavra
 * inteira. Dita assim ela é assunto mesmo quando a palavra minúscula é muleta ("SEM" sim; "sem" não).
 */
const ACRONYM = /(?<![\p{L}\p{N}])(?=[A-Za-z0-9]*[A-Z][A-Za-z0-9]*[A-Z])[A-Za-z0-9]{3,16}(?![\p{L}\p{N}])/gu;
/** Plural falado de sigla vira o singular do título: "SLAs" → "SLA", "CMDBs" → "CMDB". */
const singular = text => String(text).replace(/(?<![\p{L}\p{N}])([A-Z][A-Z0-9]{1,7})s(?![\p{L}\p{N}])/gu, '$1');
/** A sigla aparece no título exatamente como foi dita ("SecOps" sim; "NOW" não casa "Now Assist"). */
const headingHasExact = (heading, raw) => new RegExp(`(?<![\\p{L}\\p{N}])${raw}(?![\\p{L}\\p{N}])`, 'u').test(heading);
/** Arquivos que descrevem a base (README, vocabulário do transcritor), não o assunto: nunca viram item. */
const isMeta = source => /(^|[\\/])(readme\.md|asr-vocabulary\.txt)$/i.test(String(source ?? ''));
/**
 * Rascunho de conteúdo: título que começa com Draft/Rascunho (mesmo numerado, em negrito ou com emoji) ou que nomeia
 * um canal social. Repete o assunto do post e tomava as vagas do topo sem ajudar na reunião (medido em).
 * WhatsApp só conta como "WhatsApp Status": em banco ele é canal de atendimento (Virtual Agent), assunto de reunião.
 */
const DRAFT_PREFIX = String.raw`^[\s\d.)(\[\]*_>#\p{Extended_Pictographic}\uFE0F\u200D-]*(?:draft|rascunho)s?(?![\p{L}\p{N}])`;
const SOCIAL = String.raw`(?<![\p{L}\p{N}])(?:twitter|linkedin|youtube|instagram|tiktok|whatsapp\s+status|redes\s+sociais|social\s+channels?|newsletters?|carross(?:el|éis)|carousels?|reels?)(?![\p{L}\p{N}])`;
const BLOG = String.raw`(?<![\p{L}\p{N}])blog\s+posts?(?![\p{L}\p{N}-])`;
const DRAFT = new RegExp(`${DRAFT_PREFIX}|${SOCIAL}|${BLOG}`, 'iu');
const isDraft = heading => DRAFT.test(String(heading ?? ''));

/**
 * Termos de domínio do vocabulário curado do transcritor: só entrada de UMA palavra (CMDB, HRSD, n8n). Frase
 * ("AI Agents", "Now Platform") não vira termo forte, e a última entrada cortada pelo teto de 800 caracteres sai.
 */
export function domainTermsOf(vocabulary, cap = 800) {
  const text = String(vocabulary ?? '');
  const entries = text.split(/[,\n]/).map(entry => entry.replace(/^\s*reuni[aã]o sobre\s+/i, '').trim());
  if (text.length >= cap) entries.pop();
  return new Set(entries.filter(entry => /^\S+$/.test(entry)).map(entry => tokenize(entry)).filter(tokens => tokens.length === 1)
    .map(([token]) => token));
}

/** Corta termos do começo (os mais antigos) até caber no teto, sem partir palavra. */
function fitQuery(tokens, max) {
  const kept = [...tokens];
  while (kept.length > 1 && kept.join(' ').length > max) kept.shift();
  return kept.join(' ').slice(0, max);
}

const sameKey = text => String(text ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

const CLOCK = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id) };

/**
 * Contexto na hora: a cada fala final busca na base local (BM25, sem IA) e
 * emite só trechos que casam 2+ termos distintos e passam do score mínimo.
 * Só em memória: nada é gravado, nada entra na ata nem na nota salva.
 */
export class LiveContext {
  /**
   * @param {{ knowledge: import('./kb.js').KnowledgeBase, emit: (payload: object) => void, sessionId?: () => string,
   *   limits?: object, clock?: typeof CLOCK, vocabulary?: string }} options  `vocabulary`: o curado do transcritor.
   */
  constructor({ knowledge, emit, sessionId = () => '', limits = {}, clock = CLOCK, vocabulary = '' }) {
    this.knowledge = knowledge;
    this.domain = domainTermsOf(vocabulary);
    this.emit = emit;
    this.sessionId = sessionId;
    this.recent = [];
    this.limits = { ...LIVE_CONTEXT_DEFAULTS, ...limits };
    this.clock = clock;
    this.reset();
  }

  /** Nova sessão (ou parada): esquece falas, trechos já mostrados e consulta agendada. */
  reset() {
    this.clock?.clearTimeout(this.timer);
    this.timer = null;
    this.history = [];
    this.pending = 0;
    this.shown = new Map();
    this.lastRunAt = -Infinity;
    this.lastQueryMs = 0;
  }

  /** Troca de reunião ou descarte: esquece também as referências guardadas para "Mandar para agente". */
  forget() {
    this.recent = [];
    this.reset();
  }

  /**
   * Falas retratadas (eco do áudio remoto): saem do histórico e da consulta agendada, e os itens que
   * elas geraram deixam de valer (nem aparecem para o agente, nem contam como "já mostrado").
   */
  retract(ids) {
    const drop = new Set(ids ?? []);
    if (drop.size === 0) return;
    const tail = this.history.slice(this.history.length - Math.min(this.pending, this.history.length));
    this.pending = Math.max(0, this.pending - tail.filter(item => drop.has(item.id)).length);
    this.history = this.history.filter(item => !drop.has(item.id));
    this.recent = this.recent.filter(ref => !drop.has(ref.entryId));
    for (const [id, shown] of this.shown) if (drop.has(shown.entryId)) this.shown.delete(id);
    if (this.pending === 0 && this.timer) { this.clock.clearTimeout(this.timer); this.timer = null; }
  }

  /** Referências (sem texto) dos itens mostrados recentemente, mais novos primeiro: alimenta o contexto do agente. */
  recentRefs() { return this.recent.map(ref => ({ ...ref })); }

  /** Fala final (nunca rascunho). Consulta agora ou agrupa para a próxima janela de 1,5 s. */
  onEntry(entry) {
    const text = typeof entry?.text === 'string' ? entry.text.trim() : '';
    if (!text || this.knowledge.chunks.length === 0) return;
    this.history.push({ id: entry.id, at: Number.isFinite(entry.at) ? entry.at : this.clock.now(), text });
    if (this.history.length > 6) this.history.shift();
    this.pending += 1;
    if (this.timer) return;
    const wait = this.limits.throttleMs - (this.clock.now() - this.lastRunAt);
    if (wait <= 0) this.run();
    else this.timer = this.clock.setTimeout(() => { this.timer = null; this.run(); }, wait);
  }

  /**
   * Consulta: termos das falas ainda não consultadas + os da anterior, se ela é de ≤ 30 s antes. Cada fala é
   * filtrada sozinha; `anchors` são os termos de assunto só das falas novas (todo item precisa casar um deles).
   */
  buildQuery() {
    const fresh = this.history.slice(-Math.max(1, Math.min(this.pending, this.history.length)));
    const previous = this.history.at(-fresh.length - 1);
    const paired = previous && fresh[0].at - previous.at <= this.limits.pairWindowMs ? previous : null;
    const topics = fresh.map(item => topicOf(item.text));
    const tokens = [...(paired ? topicOf(paired.text).tokens : []), ...topics.flatMap(topic => topic.tokens)];
    return { query: fitQuery(tokens, this.limits.maxQueryChars), current: fresh.map(item => item.text).join(' '),
      anchors: [...new Set(topics.flatMap(topic => topic.anchors))], entry: fresh.at(-1) };
  }

  /**
   * Termos fortes ditos agora, que não estão em mais da metade da base. Valor `null`: termo do vocabulário curado
   * (vale no título em qualquer caixa). Valor texto: sigla como foi dita (vale só no título com a mesma grafia).
   */
  strongTerms(text, anchors) {
    const acronyms = new Map((singular(text).match(ACRONYM) ?? []).map(raw => [tokenize(raw)[0], raw]).filter(([term]) => term));
    const total = this.knowledge.chunks.length || 1;
    const common = term => (this.knowledge.documentFrequency?.get(term) ?? 0) / total > this.limits.strongMaxShare;
    const strong = new Map();
    for (const term of anchors) {
      if (common(term)) continue;
      if (this.domain.has(term)) strong.set(term, null);
      else if (acronyms.has(term)) strong.set(term, acronyms.get(term));
    }
    return strong;
  }

  run() {
    const { query, current, anchors, entry } = this.buildQuery();
    this.pending = 0;
    this.lastRunAt = this.clock.now();
    if (!entry) return null;
    const strong = this.strongTerms(current, anchors);
    if (anchors.length < this.limits.minTokens && strong.size === 0) return null;
    const started = performance.now();
    const search = text => this.rank(this.candidates(text), anchors, strong);
    let items = this.pick(search(query), entry.id);
    // Pergunta curta ("e o CMDB?"): sem par de termos, vale a seção cujo título é a própria sigla/termo.
    if (items.length === 0 && strong.size > 0) items = this.pick(search([...strong.keys()].join(' ')), entry.id);
    this.lastQueryMs = performance.now() - started;
    if (items.length === 0) return null;
    const payload = { sessionId: this.sessionId(), entryId: entry.id, at: entry.at, items };
    this.emit(payload);
    return payload;
  }

  /** Busca com folga e tira rascunho antes de ranquear: rascunho não ocupa a vaga de uma seção útil. */
  candidates(text) {
    const { searchLimit } = this.limits;
    return this.knowledge.search(text, searchLimit * 3, { explain: true }).filter(hit => !isDraft(hit.heading)).slice(0, searchLimit);
  }

  /**
   * Fica o trecho que casa um termo de assunto da fala atual e (a) casa 2+ termos com score mínimo ou (b) tem no
   * título um termo forte dito agora. Ordem: score com bônus para termo casado que está no título da seção.
   */
  rank(results, anchors, strong) {
    const current = new Set(anchors);
    const ranked = [];
    for (const hit of results) {
      const matchedTerms = hit.matchedTerms ?? [];
      if (isMeta(hit.source) || !matchedTerms.some(term => current.has(term))) continue;
      const heading = new Set(tokenize(hit.heading || ''));
      const inHeading = matchedTerms.filter(term => heading.has(term));
      const paired = matchedTerms.length >= this.limits.minMatched && hit.score >= this.limits.minScore;
      const titled = inHeading.some(term => strong.has(term) && (strong.get(term) === null || headingHasExact(hit.heading, strong.get(term))));
      if (!paired && !titled) continue;
      ranked.push({ hit, rank: hit.score * (1 + this.limits.headingBoost * inHeading.length) });
    }
    return ranked.sort((left, right) => right.rank - left.rank).map(entry => entry.hit);
  }

  /** Só id, fonte e título: nunca o texto do trecho. Máximo de 6, sem repetir. */
  remember(hit, entryId) {
    this.recent = [{ id: hit.id, entryId, source: hit.source, heading: hit.heading || '', confidential: isConfidential(hit.source) },
      ...this.recent.filter(ref => ref.id !== hit.id)].slice(0, 6);
  }

  pick(results, entryId) {
    const now = this.clock.now();
    for (const [id, shown] of this.shown) if (now - shown.at > this.limits.dedupMs) this.shown.delete(id);
    const items = [];
    for (const hit of results) {
      if (items.length >= this.limits.maxItems) break;
      if (this.shown.has(hit.id)) continue;
      const snippet = snippetOf(hit.text, this.limits.snippetChars);
      // Mesma seção copiada em versões da nota (ex.: "Síntese" e "Síntese v3"): mostra uma vez só.
      const same = `k:${sameKey(hit.heading)}|${sameKey(snippet)}`;
      if (this.shown.has(same) || containsSecret(`${hit.heading}\n${snippet}`)) continue;
      this.shown.set(hit.id, { at: now, entryId });
      this.shown.set(same, { at: now, entryId });
      this.remember(hit, entryId);
      items.push({ id: hit.id, source: hit.source, heading: hit.heading || '', snippet, confidential: isConfidential(hit.source),
        matched: (hit.matchedTerms ?? []).slice(0, this.limits.maxTerms) });
    }
    return items;
  }
}

/** Trecho curto para a tela: sem separadores nem linhas de tabela, até `max` caracteres. */
function snippetOf(text, max) {
  const lines = cleanSnippet(text, { maxLinhas: 8, maxChars: 4000 }).split('\n').filter(line => !line.startsWith('|'));
  const joined = lines.join('\n');
  return joined.length > max ? `${joined.slice(0, max - 1)}…` : joined;
}
