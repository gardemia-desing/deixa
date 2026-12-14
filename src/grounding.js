import { createHash } from 'node:crypto';
import { tokenize } from './kb.js';

const normalize = value => value.normalize('NFKC').trim().replace(/^[-*]\s+/, '').replace(/^['"“”]+|['"“”]+$/g, '').replace(/\s+/g, ' ').toLowerCase();
const hash = value => createHash('sha256').update(value).digest('hex');

// This verifies extraction, not semantic entailment. Whole units preserve negation.
export function groundClaim(value, snippets, { citation = true } = {}) {
  if (typeof value !== 'string' || value.length > 2000) return null;
  const names = [...value.matchAll(/\[([^\]]+)\]/g)].map(match => match[1].replace(/\s+/g, ''));
  const quote = value.replace(/\[[^\]]+\]/g, '').trim();
  if (quote.length < 8) return null;
  for (const snippet of snippets) {
    if (citation && !names.includes(snippet.source.replace(/\s+/g, ''))) continue;
    const units = [snippet.text, ...snippet.text.split(/\n+|(?<=[.!?])\s+/u)];
    const original = units.find(unit => normalize(unit) === normalize(quote));
    if (!original) continue;
    return {
      text: citation ? `${original.trim()} [${snippet.source}]` : original.trim(),
      evidence: { source: snippet.source, chunkId: snippet.id ?? hash(snippet.source + snippet.text), revision: snippet.revision ?? hash(snippet.text), quote: original.trim() },
    };
  }
  return null;
}

const SENTENCE = /\n+|(?<=[.!?])\s+/u;
const HEADING = /^#{1,6}\s/;

/**
 * Numera as frases da BASE para o modelo ESCOLHER em vez de copiar.
 *
 * Modelo local parafraseia; com cópia literal quase nada passava (medido em:
 * 1/72 respostas). Aqui só entra frase que já passa em `groundClaim` do jeito que vai
 * para a tela, então o que o modelo escolhe é exibido como está na nota: nenhum texto
 * do modelo chega ao usuário. Título, fragmento (menos de 3 palavras) e frase com
 * colchete (link, checkbox) ficam de fora: não respondem nada ou não passam no grounding.
 *
 * @returns {{sentences: Array<{id: string, claim: object}>, body: string}}
 */
export function numberSentences(snippets, { prefix = 'S', max = 80 } = {}) {
  const sentences = [];
  const blocks = [];
  for (const snippet of snippets) {
    const lines = [];
    for (const raw of String(snippet.text ?? '').split(SENTENCE)) {
      if (sentences.length >= max) break;
      const unit = raw.trim();
      if (unit.length < 8 || unit.length > 1000 || HEADING.test(unit) || /[[\]]/.test(unit) || unit.split(/\s+/).length < 3) continue;
      const claim = groundClaim(`${unit} [${snippet.source}]`, [snippet]);
      if (!claim) continue;
      const id = `${prefix}${sentences.length + 1}`;
      sentences.push({ id, claim });
      lines.push(`${id}: ${unit}`);
    }
    if (lines.length) blocks.push(`[${snippet.source}]${snippet.heading ? ` ${snippet.heading}` : ''}\n${lines.join('\n')}`);
  }
  return { sentences, body: blocks.join('\n\n') };
}

/**
 * IDs que o modelo escolheu, na ordem dele, sem repetir; ID que não existe é ignorado.
 * A fronteira é Unicode: "mês 2" ou "às 3" não viram S2/S3 (revisão adversarial da 0.2.5).
 */
export function selectedSentences(raw, sentences, { prefix = 'S', max = 3 } = {}) {
  const byId = new Map(sentences.map(sentence => [sentence.id, sentence]));
  const picked = [];
  const id = new RegExp(`(?<![\\p{L}\\p{N}_])${prefix}\\s?(\\d{1,3})(?![\\p{L}\\p{N}_])`, 'giu');
  for (const match of String(raw ?? '').slice(0, 4000).matchAll(id)) {
    const sentence = byId.get(`${prefix}${Number(match[1])}`);
    if (sentence && !picked.includes(sentence)) picked.push(sentence);
    if (picked.length >= max) break;
  }
  return picked;
}

/**
 * O modelo declarou que nenhuma frase da BASE responde ("NENHUMA", ou o "Sem base:" do contrato anterior).
 * `leading`: só vale se a resposta COMEÇA com a recusa; aí ela vence ID citado na explicação
 * ("NENHUMA. A S2 fala de outro assunto" não mostra a S2).
 */
export function declinedAnswer(raw, { leading = false } = {}) {
  const text = String(raw ?? '').slice(0, 4000);
  return leading ? /^[\s*_#>"'`(-]*(?:nenhuma|sem base)\b/iu.test(text) : /\bnenhuma\b|^[\s*_#>-]*sem base\b/imu.test(text);
}

// Sigla curta em maiuscula (SLA, IRE, GRC, IA) conta como palavra de assunto, mesmo com 2-3 letras.
const ACRONYM = /(?<![\p{L}\p{N}])\p{Lu}[\p{Lu}\d]{1,2}(?![\p{L}\p{N}])/gu;
export const meaningful = text => {
  const raw = String(text ?? '');
  return new Set([...tokenize(raw).filter(token => token.length > 3), ...(raw.match(ACRONYM) ?? []).map(acronym => acronym.toLowerCase())]);
};

/**
 * A frase escolhida precisa dividir ao menos `min` palavras com a pergunta (teto: quantas a
 * pergunta tem). Vale para a pergunta do chat e para o assunto do cartao. llama 8B escolhe algo para toda pergunta, inclusive as que a base nao cobre;
 * este corte e o que mede melhor contra gabarito. 0 desliga. Pergunta sem nenhuma
 * palavra de assunto ("e isso?") nao da para conferir: vale a escolha do modelo.
 */
export function onQuestion(claim, question, min) {
  if (!min) return true;
  const asked = meaningful(question);
  if (asked.size === 0) return true;
  const shared = [...meaningful(claim.evidence.quote)].filter(token => asked.has(token)).length;
  return shared >= Math.min(min, asked.size);
}

export function extractiveAnswer(snippets) {
  const snippet = snippets[0];
  if (!snippet) return { text: 'Sem base: não encontrei evidência para responder com segurança.', sources: [], evidence: [], coverage: 'none' };
  const quote = snippet.text.split(/\n+|(?<=[.!?])\s+/u).find(unit => unit.trim().length >= 8 && unit.length <= 1000);
  const supported = quote && groundClaim(`${quote} [${snippet.source}]`, [snippet]);
  if (!supported) return extractiveAnswer([]);
  return { text: `Trecho da base:\n${supported.text}`, sources: [snippet.source], evidence: [supported.evidence], coverage: 'extractive' };
}
