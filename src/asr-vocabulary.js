import { containsSecret } from './knowledge-sync.js';

/**
 * Vocabulario do transcritor derivado da base. Funcoes puras: o
 * whisper-server so aceita prompt na inicializacao, entao o texto final e
 * calculado quando o servidor vai subir (ver `promptProvider` em asr.js).
 */
export const ASR_PROMPT_LIMIT = 800;

const COMMON = new Set((
  'a o as os de do da dos das e em no na nos nas um uma para por com que se ao aos pra the of to in is it and or for on we you our this that are be as ' +
  'visao geral introducao resumo sobre como quando onde porque qual quais notas nota passos processo processos regras regra politica politicas exemplo exemplos ' +
  'objetivo objetivos contexto decisao decisoes proximos proximo riscos risco reuniao reunioes cliente clientes produto produtos base conhecimento arquivo arquivos ' +
  'overview introduction guide notes summary setup getting started usage example examples readme index rules policy about what why when how with from into ' +
  'todo faq draft final new old more other part section chapter step steps list lista tabela table'
).split(/\s+/));
const IGNORED_ACRONYMS = new Set(['README', 'TODO', 'FAQ', 'NOTES', 'PDF', 'MD', 'OK', 'TBD', 'WIP']);

const fold = word => word.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const isCommon = word => COMMON.has(fold(word));

function sourceStem(source) {
  const last = String(source ?? '').split(/[\\/]/).pop() ?? '';
  return last.replace(/\.[A-Za-z0-9]{1,5}$/, '');
}

/** Candidatos de um texto curto (cabecalho ou nome de arquivo). */
function candidates(text) {
  const found = [];
  let run = [];
  const flush = () => {
    if (run.length) {
      for (let size = Math.min(run.length, 3); size >= 1; size -= 1) {
        for (let i = 0; i + size <= run.length; i += 1) found.push(run.slice(i, i + size).join(' '));
      }
    }
    run = [];
  };
  for (const raw of text.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    if (/^\d+$/.test(raw)) { flush(); continue; }
    if (/^[A-Z]{2,6}$/.test(raw)) { flush(); if (!IGNORED_ACRONYMS.has(raw)) found.push(raw); continue; }
    if (/^[A-Za-z]*[a-z][A-Z][A-Za-z0-9]*$/.test(raw) && raw.length >= 4) { flush(); found.push(raw); continue; }
    if (/^[A-Z][a-z]{2,}$/.test(raw) && !isCommon(raw)) { run.push(raw); continue; }
    flush();
  }
  flush();
  return found;
}

const isStrong = term => !term.includes(' ') && (/^[A-Z]{2,6}$/.test(term) || /[a-z][A-Z]/.test(term));

function collectTerms(chunks) {
  const terms = new Map(); // chave minuscula -> { term, sources, strong }
  for (const chunk of chunks ?? []) {
    const source = String(chunk?.source ?? '');
    const origin = [chunk?.heading, sourceStem(source)].filter(Boolean).map(String);
    if (origin.some(containsSecret) || containsSecret(source)) continue;
    for (const term of origin.flatMap(candidates)) {
      const entry = terms.get(term.toLowerCase()) ?? { term, sources: new Set(), strong: isStrong(term) };
      entry.sources.add(source);
      terms.set(term.toLowerCase(), entry);
    }
  }
  return [...terms.values()].filter(entry => entry.strong || entry.sources.size >= 2);
}

// Frase de varias palavras cobre as palavras sozinhas que tem as mesmas fontes.
function dropCoveredWords(kept) {
  const phrases = kept.filter(entry => entry.term.includes(' '));
  const covered = entry => phrases.some(phrase => phrase.sources.size === entry.sources.size
    && phrase.term.toLowerCase().split(' ').includes(entry.term.toLowerCase()));
  return kept.filter(entry => entry.term.includes(' ') || !covered(entry));
}

/**
 * @param {Array<{source?: string, heading?: string}>} chunks
 * @returns {string[]} termos ordenados por numero de fontes distintas
 */
export function deriveVocabulary(chunks, { max = 40 } = {}) {
  return dropCoveredWords(collectTerms(chunks))
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => b.entry.sources.size - a.entry.sources.size || a.index - b.index)
    .slice(0, Math.max(0, max))
    .map(({ entry }) => entry.term);
}

const termList = text => String(text ?? '').split(/[,;\n]+/).map(item => item.trim()).filter(Boolean);

/**
 * Prompt final: vocabulario curado primeiro, depois termos automaticos que ainda
 * nao estao nele, ate `limit` caracteres.
 * @returns {{prompt: string, curated: number, automatic: number, chars: number}}
 */
export function buildAsrPrompt(curated, automatic = [], limit = ASR_PROMPT_LIMIT) {
  let prompt = String(curated ?? '').trim().slice(0, limit);
  const terms = new Set(termList(prompt).map(item => item.toLowerCase()));
  const words = new Set(prompt.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const curatedCount = terms.size;
  let added = 0;
  for (const term of automatic) {
    const key = term.toLowerCase();
    // Compara por termo inteiro (não por trecho de texto): "IRM" não some por estar dentro de "FIRMA".
    if (terms.has(key) || (!key.includes(' ') && words.has(key))) continue;
    const next = prompt ? `${prompt}, ${term}` : term;
    if (next.length > limit) continue;
    prompt = next;
    terms.add(key);
    key.split(' ').forEach(word => words.add(word));
    added += 1;
  }
  return { prompt, curated: curatedCount, automatic: added, chars: prompt.length };
}
