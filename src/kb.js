import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, join, relative, resolve, sep } from 'node:path';

const STOPWORDS = new Set([
  'a', 'o', 'as', 'os', 'de', 'do', 'da', 'dos', 'das', 'e', 'em', 'no', 'na', 'nos', 'nas',
  'um', 'uma', 'para', 'por', 'com', 'que', 'se', 'ao', 'aos', 'pra', 'the', 'of', 'to', 'in',
  'is', 'it', 'and', 'or', 'for', 'on', 'we', 'you', 'our', 'this', 'that', 'are', 'be', 'as',
  // Palavras de função (sem acento, como o tokenize deixa): não dizem o assunto em nenhuma busca.
  // Só função: termo que pode ser assunto (Deixa, gente, SEM, São Paulo, out of the box, like…) fica no índice; as muletas de
  // fala que só atrapalham o contexto ao vivo ficam em src/live-context.js.
  'como', 'quem', 'qual', 'quais', 'quando', 'onde', 'porque', 'pois', 'mas', 'mais', 'menos', 'muito', 'muita',
  'muitos', 'muitas', 'isso', 'isto', 'esse', 'essa', 'esses', 'essas', 'este', 'esta', 'estes', 'estas', 'aquele',
  'aquela', 'ele', 'ela', 'eles', 'elas', 'voce', 'voces', 'tem', 'ter', 'tenho', 'temos', 'tinha', 'era',
  'foi', 'sendo', 'estar', 'estao', 'estamos', 'vai', 'vao', 'vamos', 'vou', 'fica', 'ficar', 'fazer', 'faz', 'pode',
  'podem', 'poderia', 'precisa', 'precisam', 'precisamos', 'antes', 'depois', 'agora', 'entao', 'tambem', 'sobre',
  'nao', 'ainda', 'bem', 'aqui', 'ali', 'seu', 'sua', 'seus', 'suas', 'meu', 'minha', 'nosso', 'nossa', 'dele',
  'dela', 'pelo', 'pela', 'pelos', 'pelas', 'num', 'numa', 'entre', 'ate', 'cada', 'todo', 'toda', 'todos', 'todas',
  'outro', 'outra', 'mesmo', 'mesma', 'assim', 'what', 'how', 'who', 'when', 'where', 'which', 'there', 'have', 'was',
  'were', 'does', 'but', 'with', 'about', 'they', 'them', 'their', 'its', 'also', 'then', 'than', 'into',
  // Auxiliar, modal, sim/não: pergunta só com estas palavras não pode puxar seção nenhuma para o copiloto.
  'can', 'will', 'not', 'just', 'all', 'from', 'has', 'had', 'your', 'ser', 'sim', 'ver',
]);

/**
 * Base de conhecimento de produto/processo em Markdown.
 *
 * Recuperacao por BM25 simplificado: sem dependencia de embeddings, roda em
 * microssegundos e e suficiente para dezenas de documentos — que e a escala de
 * uma base de produto/processo de uma pessoa.
 */
/** Pasta cujo conteudo so entra no indice quando o destino e confiavel. */
export const CONFIDENTIAL_DIR = 'confidencial';

export function eligibleKnowledgePaths(knowledge, allowPrivate) {
  if (allowPrivate) return knowledge.paths;
  const publicRoots = new Set((knowledge.publicPaths ?? []).map(path => resolve(path)));
  return knowledge.paths.filter(path => publicRoots.has(resolve(path)));
}

export class KnowledgeBase {
  /**
   * @param {string[]} paths
   * @param {number} maxChunkChars
   * @param {boolean} allowConfidential o provedor pode receber material sensivel?
   */
  constructor(paths, maxChunkChars, allowConfidential = false, limits = {}) {
    this.paths = paths;
    this.maxChunkChars = maxChunkChars;
    this.allowConfidential = allowConfidential;
    this.chunks = [];
    this.skippedConfidential = 0;
    this.averageLength = 1;
    this.documentFrequency = new Map();
    this.limits = { maxFileBytes: 262144, maxTotalBytes: 4194304, maxFiles: 512, maxEntries: 4096, ...limits };
  }

  load() {
    this.chunks = [];
    this.skippedConfidential = 0;
    const budget = { bytes: 0, files: 0, entries: 0 };
    for (const base of this.paths) {
      if (!this.allowConfidential && isConfidential(base)) { this.skippedConfidential += 1; continue; }
      for (const { file, root } of markdownFiles(base, this.limits, budget)) {
        const label = relative(root, file);
        if (isConfidential(label) && !this.allowConfidential) {
          this.skippedConfidential += 1;
          continue;
        }
        const raw = readBounded(file, root, this.limits, budget);
        if (raw === null) continue;
        const revision = digest(raw);
        let index = 0;
        for (const chunk of splitMarkdown(raw, this.maxChunkChars)) {
          this.chunks.push({ id: digest(`${root}:${label}:${revision}:${index++}`), revision, source: label, path: file, heading: chunk.heading, text: chunk.text });
        }
      }
    }
    this.#index();
    return this.chunks.length;
  }

  /**
   * Impressao digital da raiz (caminho, mtime e tamanho de cada arquivo indexavel).
   * Barata e sem ler conteudo: serve para recarregar o indice so quando algo mudou.
   */
  fingerprint() {
    const budget = { bytes: 0, files: 0, entries: 0 };
    const lines = [];
    for (const base of this.paths) {
      if (!this.allowConfidential && isConfidential(base)) continue;
      for (const { file, root } of markdownFiles(base, this.limits, budget)) {
        const label = relative(root, file);
        if (isConfidential(label) && !this.allowConfidential) continue;
        try { const stat = lstatSync(file); lines.push(`${root}\0${label}\0${stat.mtimeMs}\0${stat.size}`); } catch { /* sumiu no meio */ }
      }
    }
    return digest(lines.sort().join('\n'));
  }

  #index() {
    this.documentFrequency = new Map();
    let totalLength = 0;
    for (const chunk of this.chunks) {
      chunk.tokens = tokenize(`${chunk.heading} ${chunk.text}`);
      chunk.frequencies = new Map();
      for (const token of chunk.tokens) {
        chunk.frequencies.set(token, (chunk.frequencies.get(token) ?? 0) + 1);
      }
      for (const token of new Set(chunk.tokens)) {
        this.documentFrequency.set(token, (this.documentFrequency.get(token) ?? 0) + 1);
      }
      totalLength += chunk.tokens.length;
    }
    this.averageLength = this.chunks.length ? totalLength / this.chunks.length : 1;
  }

  /**
   * @param {string} query
   * @param {number} limit
   * @param {{explain?: boolean}} options explain: acrescenta `matched` (nº de termos distintos da consulta no trecho) e `matchedTerms`
   * @returns {Array<{source: string, heading: string, text: string, score: number}>}
   */
  search(query, limit = 6, { explain = false } = {}) {
    const terms = tokenize(query);
    if (terms.length === 0 || this.chunks.length === 0) return [];

    const k1 = 1.5;
    const b = 0.75;
    const scored = this.chunks.map((chunk) => {
      let score = 0;
      const matchedTerms = [];
      for (const term of new Set(terms)) {
        const frequency = chunk.frequencies.get(term);
        if (!frequency) continue;
        matchedTerms.push(term);
        const df = this.documentFrequency.get(term) ?? 0;
        const idf = Math.log(1 + (this.chunks.length - df + 0.5) / (df + 0.5));
        const norm = 1 - b + (b * chunk.tokens.length) / this.averageLength;
        score += idf * ((frequency * (k1 + 1)) / (frequency + k1 * norm));
      }
      const entry = { id: chunk.id, revision: chunk.revision, source: chunk.source, heading: chunk.heading, text: chunk.text, score };
      return explain ? { ...entry, matched: matchedTerms.length, matchedTerms } : entry;
    });

    return scored
      .filter((entry) => entry.score > 0)
      .sort((left, right) => right.score - left.score)
      .slice(0, limit);
  }
}

export function tokenize(text) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2 && !STOPWORDS.has(token));
}

/** Quebra por cabecalho e depois por tamanho, preservando o titulo da secao. */
export function splitMarkdown(raw, maxChars) {
  if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > 65536) throw new RangeError('Limite de chunk inválido.');
  const lines = raw.split('\n');
  const sections = [];
  let heading = '';
  let body = [];

  const flush = () => {
    const text = body.join('\n').trim();
    if (text) sections.push({ heading, text });
    body = [];
  };

  for (const line of lines) {
    const match = /^(#{1,6})\s+(.*)$/.exec(line);
    if (match) {
      flush();
      heading = match[2].trim();
      continue;
    }
    body.push(line);
  }
  flush();

  const chunks = [];
  for (const section of sections) {
    if (section.text.length <= maxChars) {
      chunks.push(section);
      continue;
    }
    const paragraphs = section.text.split(/\n{2,}/);
    let current = '';
    for (const paragraph of paragraphs) {
      if (current && current.length + paragraph.length > maxChars) {
        chunks.push({ heading: section.heading, text: current.trim() });
        current = '';
      }
      current += `${paragraph}\n\n`;
    }
    if (current.trim()) chunks.push({ heading: section.heading, text: current.trim() });
  }
  return chunks.flatMap(chunk => {
    const bounded = [];
    for (let start = 0; start < chunk.text.length; start += maxChars) {
      bounded.push({ heading: chunk.heading, text: chunk.text.slice(start, start + maxChars) });
    }
    return bounded;
  });
}

/** Um arquivo e confidencial se qualquer nivel do caminho for a pasta reservada. */
export function isConfidential(label) {
  return label.normalize('NFKC').toLowerCase().split(/[/\\]/).includes(CONFIDENTIAL_DIR);
}

const digest = value => createHash('sha256').update(value).digest('hex');
const inside = (root, file) => file.startsWith(`${root}${sep}`);

function* markdownFiles(base, limits, budget) {
  let root;
  try {
    if (!lstatSync(base).isDirectory() || lstatSync(base).isSymbolicLink()) return;
    root = realpathSync(base);
  } catch { return; }
  const pending = [root];
  const visited = new Set();
  while (pending.length && remaining(limits, budget)) {
    const dir = pending.pop();
    try {
      if (!directoryAllowed(dir, root)) continue;
      const stat = lstatSync(dir);
      const identity = `${stat.dev}:${stat.ino}`;
      if (visited.has(identity)) continue;
      visited.add(identity);
      yield* directoryFiles(dir, { root, pending, limits, budget });
    } catch { /* An unreadable or replaced path is not indexed. */ }
  }
}

function remaining(limits, budget) { return budget.entries < limits.maxEntries && budget.files < limits.maxFiles; }
function directoryAllowed(dir, root) {
  return !lstatSync(dir).isSymbolicLink() && (dir === root || inside(root, realpathSync(dir)));
}

function* directoryFiles(dir, { root, pending, limits, budget }) {
  const handle = opendirSync(dir);
  try {
    let entry;
    while (remaining(limits, budget) && (entry = handle.readSync())) {
      budget.entries += 1;
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const file = join(dir, entry.name);
      if (entry.isDirectory()) pending.push(file);
      else if (entry.isFile() && ['.md', '.markdown', '.txt'].includes(extname(entry.name).toLowerCase())) {
        budget.files += 1;
        yield { file, root };
      }
    }
  } finally { handle.closeSync(); }
}

function readBounded(file, root, limits, budget) {
  let fd;
  try {
    const before = lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > limits.maxFileBytes) return null;
    if (!inside(root, realpathSync(file))) return null;
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = fstatSync(fd);
    if (opened.ino !== before.ino || opened.dev !== before.dev || opened.nlink !== 1 || !inside(root, realpathSync(file))) return null;
    const buffer = Buffer.alloc(limits.maxFileBytes + 1);
    const count = readSync(fd, buffer, 0, buffer.length, 0);
    if (count > limits.maxFileBytes || budget.bytes + count > limits.maxTotalBytes) return null;
    budget.bytes += count;
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, count));
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}
