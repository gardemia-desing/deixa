import { lstatSync, readFileSync } from 'node:fs';
import { isConfidential } from './kb.js';
import { containsSecret } from './knowledge-sync.js';
import { spokenCredential } from './agents.js';

const MAX_GUARD_BYTES = 65536;
const MAX_TERMS = 200;

const fold = value => String(value ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const escapeRegex = value => value.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/**
 * Carrega lista local opcional de termos sensiveis (fora do Git) que nunca podem sair
 * para provedor remoto. Arquivo ausente ou invalido falha fechado como lista vazia.
 */
export function loadSensitiveTerms(filePath) {
  if (!filePath) return [];
  try {
    const stat = lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_GUARD_BYTES) return [];
    const lines = readFileSync(filePath, 'utf8').split('\n');
    return lines
      .map(line => line.trim())
      .filter(line => line.length >= 2 && !line.startsWith('#'))
      .slice(0, MAX_TERMS);
  } catch {
    return [];
  }
}

/** Verifica se o texto cita algum termo bloqueado (sem nunca devolver qual termo casou). */
export function findSensitiveMatch(text, terms) {
  if (!text || !terms?.length) return false;
  const normalized = fold(text);
  for (const raw of terms) {
    const term = fold(raw).trim();
    if (term.length < 2) continue;
    const pattern = new RegExp(`(?<![a-z0-9])${escapeRegex(term)}(?![a-z0-9])`, 'i');
    if (pattern.test(normalized)) return true;
  }
  return false;
}

/**
 * Redige credenciais e senhas faladas linha a linha antes de qualquer envio remoto.
 * Reaproveita as heuristicas ja testadas da Deixa (containsSecret + spokenCredential).
 */
export function redactForRemote(text) {
  const lines = String(text ?? '').split('\n');
  let redacted = 0;
  let suspectNext = false;
  const kept = lines.map(line => {
    const { drop, expectValue } = spokenCredential(line);
    const shouldDrop = drop || suspectNext || containsSecret(line);
    suspectNext = expectValue;
    if (!shouldDrop) return line;
    redacted += 1;
    return '[conteúdo sensível redigido]';
  });
  return { text: kept.join('\n'), redacted };
}

/** Garante por construcao que nenhum trecho de `confidencial/` entra em chamada remota. */
export function hasConfidentialSource(snippets) {
  return (snippets ?? []).some(snippet => isConfidential(String(snippet?.source ?? '')));
}

/**
 * Guarda deterministico de saida remota (DeepSeek e similares):
 * 1. Recusa se qualquer trecho confidencial da base estiver presente.
 * 2. Recusa se detectar termo da blocklist local (`sensitive-guard.txt`).
 * 3. Redige linhas com padrao de senha/chave/token falado ou colado.
 */
export class EgressGuard {
  constructor({ sensitiveFile = '', terms = null } = {}) {
    this.sensitiveFile = sensitiveFile;
    this.explicitTerms = Array.isArray(terms) ? terms : null;
  }

  terms() {
    return this.explicitTerms ?? loadSensitiveTerms(this.sensitiveFile);
  }

  prepare(prompt, { snippets = [] } = {}) {
    if (hasConfidentialSource(snippets)) {
      return { allowed: false, reason: 'confidential_source', prompt, redacted: 0 };
    }
    const activeTerms = this.terms();
    const userText = String(prompt?.user ?? '');
    if (findSensitiveMatch(userText, activeTerms)) {
      return { allowed: false, reason: 'sensitive_term', prompt, redacted: 0 };
    }
    const cleaned = redactForRemote(userText);
    return {
      allowed: true,
      reason: null,
      redacted: cleaned.redacted,
      prompt: { ...prompt, user: cleaned.text },
    };
  }
}
