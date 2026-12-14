import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, opendirSync, readFileSync, readSync,
  readdirSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync, writeSync,
} from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';

/**
 * Sincronizacao do Vault (Obsidian) para a base de conhecimento do Deixa.
 *
 * A copia e local, normalizada e sempre dentro de `<raiz>/confidencial/vault/<nome>/`
 * (ou `<raiz>/vault/<nome>/` quando a fonte nao e confidencial). So escreve e apaga
 * em diretorios com o marcador `.deixa-sync.json`; nunca toca no que nao e dele.
 */
export const MARKER = '.deixa-sync.json';
export const SOURCE_EXTENSIONS = ['.md', '.markdown', '.txt'];

const MAX_FILE_BYTES = 262144;
const MAX_WALK_ENTRIES = 20000;
const MAX_CONFIG_BYTES = 65536;
const MAX_SOURCES = 20;
const GLOBAL_CAPS = { maxFiles: 450, maxBytes: 3_200_000 };
const GLOBAL_DEFAULTS = { maxFiles: 400, maxBytes: 3_000_000, intervalMinutes: 5 };
const ALWAYS_EXCLUDED = ['_attachments', 'attachments'];
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DATAVIEW_FENCE = /^(dataview|dataviewjs|query|base)$/i;

const SECRET_PATTERNS = [
  /sk-ant-/,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/,
  /\bsk_(?:live|test)_[A-Za-z0-9]{8,}/,
  /\bgh[opsur]_[A-Za-z0-9]{8,}/,
  /github_pat_/,
  /\bglpat-[A-Za-z0-9_-]{16,}/,
  /xox[abposr]-/,
  /AKIA[0-9A-Z]{16}/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /\beyJ[\w-]{10,}\.[\w-]{10,}\./,
  /\bBearer\s+(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/i,
  /:\/\/[^\s:/@]+:[^\s@/]+@/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

/** Palavra-chave de credencial (com aspas/negrito/sufixo entre ela e o separador) seguida de um valor. */
const KEYWORD_ASSIGNMENT = /(?:password|passwd|senha|api[_-]?key|secret|token)[^\n:=]{0,25}?[:=]\s*["'`]?([^\s"'`]{8,})/gi;

/** O valor parece segredo (tem digito ou simbolo), e nao uma palavra comum como "obrigatoria"? */
const looksLikeCredential = value => /\d|[!@#$%^&*_/+=]/.test(value);

/* ------------------------------------------------------------------ segredo */

/** O texto parece conter uma credencial? Nunca devolve o trecho encontrado. */
export function containsSecret(text) {
  if (SECRET_PATTERNS.some(pattern => pattern.test(text))) return true;
  for (const match of text.matchAll(KEYWORD_ASSIGNMENT)) if (looksLikeCredential(match[1])) return true;
  return false;
}

/* ------------------------------------------------------------ normalizacao */

/** Obsidian -> Markdown limpo (frontmatter, wikilinks, embeds, comentarios, dataview). */
export function normalizeObsidian(text, name = '') {
  let body = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  body = body.replace(/^---[ \t]*\n(?:[\s\S]*?\n)?---[ \t]*(?:\n|$)/, '');
  body = splitFences(body).map(segment => (segment.code ? segment.text : cleanProse(segment.text))).join('');
  body = body.replace(/\n(?:[ \t]*\n){3,}/g, '\n\n\n').trim();
  const title = String(name).replace(/[\r\n]+/g, ' ').trim();
  if (title && !body.startsWith('# ')) body = `# ${title}\n\n${body}`.trim();
  return body ? `${body}\n` : '';
}

/** Separa o texto em trechos de prosa e blocos cercados; descarta os de dataview. */
function splitFences(text) {
  const segments = [];
  let prose = [];
  let fence = null;
  let block = [];
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const eol = index < lines.length - 1 ? '\n' : '';
    if (!fence) {
      const open = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
      if (!open) { prose.push(line + eol); return; }
      if (prose.length) segments.push({ code: false, text: prose.join('') });
      prose = [];
      fence = { mark: open[1], drop: DATAVIEW_FENCE.test(open[2]) };
      block = [line + eol];
      return;
    }
    block.push(line + eol);
    if (closesFence(line, fence.mark)) {
      if (!fence.drop) segments.push({ code: true, text: block.join('') });
      fence = null;
      block = [];
    }
  });
  if (fence && !fence.drop) segments.push({ code: true, text: block.join('') });
  if (prose.length) segments.push({ code: false, text: prose.join('') });
  return segments;
}

function closesFence(line, mark) {
  const trimmed = line.trim();
  return trimmed.length >= mark.length && trimmed === mark[0].repeat(trimmed.length);
}

function cleanProse(text) {
  return text
    .replace(/%%[\s\S]*?%%/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[\[[^\]\n]*\]\]/g, '')
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, '')
    .replace(/\[\[([^\]\n]+?)\]\]/g, (_all, inner) => wikilinkLabel(inner));
}

function wikilinkLabel(inner) {
  const [target, ...aliasParts] = inner.split(/\\?\|/);
  const alias = aliasParts.join('|').trim();
  if (alias) return alias;
  const hash = target.indexOf('#');
  const note = (hash < 0 ? target : target.slice(0, hash)).trim().split('/').pop();
  const section = hash < 0 ? '' : target.slice(hash + 1).trim();
  if (!section || section.startsWith('^')) return note;
  return note ? `${note} — ${section}` : section;
}

/* ------------------------------------------------------------ configuracao */

const patternToRegex = pattern => new RegExp(`^${pattern.split('*').map(escapeRegex).join('.*')}$`, 'i');
const escapeRegex = value => value.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const overlaps = (a, b) => a === b || a.startsWith(`${b}${sep}`) || b.startsWith(`${a}${sep}`);

/** realpath do ancestral existente mais proximo + o resto (o caminho pode ainda nao existir). */
function realOrResolved(path) {
  const absolute = resolve(path);
  try { return realpathSync(absolute); } catch { /* sobe ate um ancestral existente */ }
  const parent = dirname(absolute);
  return parent === absolute ? absolute : join(realOrResolved(parent), absolute.slice(parent.length + 1));
}

function patternList(value, label) {
  if (value === undefined) return { list: [] };
  const valid = Array.isArray(value) && value.length <= 50
    && value.every(item => typeof item === 'string' && item.trim() && item.length <= 100 && !/[\\/]/.test(item));
  if (!valid) return { error: `${label} deve ser uma lista de nomes simples (sem barras), com * opcional.` };
  return { list: value.map(item => item.trim()) };
}

function positiveInt(value, label, fallback, max) {
  if (value === undefined) return { value: fallback };
  if (!Number.isInteger(value) || value < 1 || value > max) return { error: `${label} deve ser um inteiro entre 1 e ${max}.` };
  return { value };
}

function expandPath(path, home) {
  if (typeof path !== 'string' || !path.trim()) return null;
  if (path === '~' || path.startsWith('~/')) return home ? resolve(home, path.slice(2)) : null;
  return path.startsWith('/') ? resolve(path) : null;
}

function validateSource(raw, ctx) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Cada fonte deve ser um objeto.' };
  if (typeof raw.name !== 'string' || !NAME_PATTERN.test(raw.name)) {
    return { error: 'Nome de fonte inválido: use letras minúsculas, números e hífen (até 40 caracteres).' };
  }
  const label = `Fonte "${raw.name}"`;
  if (ctx.names.has(raw.name)) return { error: `${label}: nome repetido.` };
  const path = expandPath(raw.path, ctx.home);
  if (!path) return { error: `${label}: o caminho deve ser absoluto ou começar com ~/.` };
  const pathError = checkSourcePath(path, ctx.root);
  if (pathError) return { error: `${label}: ${pathError}` };
  if (raw.confidential !== undefined && typeof raw.confidential !== 'boolean') return { error: `${label}: "confidential" deve ser verdadeiro ou falso.` };
  const options = sourceOptions(raw, label, ctx);
  if (options.error) return { error: options.error };
  ctx.names.add(raw.name);
  return { source: { name: raw.name, path, confidential: raw.confidential !== false, ...options.value } };
}

function sourceOptions(raw, label, ctx) {
  const include = patternList(raw.include, `${label}: "include"`);
  const exclude = patternList(raw.exclude, `${label}: "exclude"`);
  const files = positiveInt(raw.maxFiles, `${label}: "maxFiles"`, ctx.maxFiles, GLOBAL_CAPS.maxFiles);
  const bytes = positiveInt(raw.maxBytes, `${label}: "maxBytes"`, ctx.maxBytes, GLOBAL_CAPS.maxBytes);
  const error = include.error ?? exclude.error ?? files.error ?? bytes.error;
  if (error) return { error };
  return { value: { include: include.list, exclude: exclude.list, maxFiles: files.value, maxBytes: bytes.value } };
}

function checkSourcePath(path, root) {
  if (overlaps(path, root) || overlaps(realOrResolved(path), root)) {
    return 'o caminho não pode ficar dentro da base de conhecimento nem conter a base.';
  }
  let stat;
  try { stat = lstatSync(path); } catch { return null; }
  if (stat.isSymbolicLink()) return 'o caminho não pode ser um link simbólico.';
  if (!stat.isDirectory()) return 'o caminho precisa ser uma pasta.';
  return null;
}

function readConfigJson(file) {
  let stat;
  try { stat = lstatSync(file); } catch { return { missing: true }; }
  if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return { error: 'Arquivo de fontes inválido ou grande demais.' };
  try { return { json: JSON.parse(readFileSync(file, 'utf8')) }; } catch { return { error: 'Arquivo de fontes não é um JSON válido.' }; }
}

/**
 * Le e valida o arquivo de fontes.
 * @returns {{enabled: boolean, config?: object, error?: string, missing?: boolean}}
 */
export function loadSourcesConfig(file, { home, knowledgeRoot } = {}) {
  if (!knowledgeRoot) return { enabled: false, error: 'Raiz da base não informada.' };
  const read = readConfigJson(file);
  if (read.missing) return { enabled: false, missing: true };
  if (read.error) return { enabled: false, error: read.error };
  const json = read.json;
  if (!json || typeof json !== 'object' || Array.isArray(json) || json.version !== 1) {
    return { enabled: false, error: 'Arquivo de fontes precisa ter "version": 1.' };
  }
  const globals = globalLimits(json);
  if (globals.error) return { enabled: false, error: globals.error };
  if (!Array.isArray(json.sources) || json.sources.length === 0 || json.sources.length > MAX_SOURCES) {
    return { enabled: false, error: `"sources" deve listar de 1 a ${MAX_SOURCES} fontes.` };
  }
  const ctx = { home, root: realOrResolved(knowledgeRoot), names: new Set(), ...globals.limits };
  const sources = [];
  for (const raw of json.sources) {
    const checked = validateSource(raw, ctx);
    if (checked.error) return { enabled: false, error: checked.error };
    sources.push(checked.source);
  }
  return { enabled: true, config: { version: 1, ...globals.limits, sources } };
}

function globalLimits(json) {
  const files = positiveInt(json.maxFiles, '"maxFiles"', GLOBAL_DEFAULTS.maxFiles, GLOBAL_CAPS.maxFiles);
  const bytes = positiveInt(json.maxBytes, '"maxBytes"', GLOBAL_DEFAULTS.maxBytes, GLOBAL_CAPS.maxBytes);
  const interval = positiveInt(json.intervalMinutes, '"intervalMinutes"', GLOBAL_DEFAULTS.intervalMinutes, 60);
  const error = files.error ?? bytes.error ?? interval.error;
  if (error) return { error };
  return { limits: { maxFiles: files.value, maxBytes: bytes.value, intervalMinutes: interval.value } };
}

/* ----------------------------------------------------------- caminhada */

const toPosix = path => path.split(sep).join('/');
const inside = (root, file) => file.startsWith(`${root}${sep}`);

function entryMatches(patterns, name) {
  const bare = name.replace(/\.[^.]*$/, '');
  return patterns.some(regex => regex.test(name) || regex.test(bare));
}

function compileRules(source) {
  return {
    include: source.include.map(patternToRegex),
    exclude: [...source.exclude, ...ALWAYS_EXCLUDED].map(patternToRegex),
  };
}

/** Lista candidatos com o mesmo endurecimento do kb: sem symlink, dentro da raiz, sem dotfiles. */
function collectCandidates(base, rules, skipped) {
  const root = realpathSync(base);
  const state = { root, rules, skipped, found: [], pending: [root], entries: 0, visited: new Set(), failed: null };
  while (state.pending.length && !state.failed) {
    const dir = state.pending.pop();
    try { walkDirectory(dir, state); } catch { state.failed = 'unreadable'; }
  }
  if (!state.failed && state.entries >= MAX_WALK_ENTRIES && state.pending.length) state.failed = 'too-many';
  return state;
}

function walkDirectory(dir, state) {
  const stat = lstatSync(dir);
  const identity = `${stat.dev}:${stat.ino}`;
  const real = realpathSync(dir);
  if (stat.isSymbolicLink() || state.visited.has(identity) || (dir !== state.root && !inside(state.root, real))) return;
  state.visited.add(identity);
  const handle = opendirSync(dir);
  try {
    let entry;
    while (state.entries < MAX_WALK_ENTRIES && (entry = handle.readSync())) {
      state.entries += 1;
      try { visitEntry(dir, entry, state); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (state.entries >= MAX_WALK_ENTRIES) state.failed = 'too-many';
  } finally { handle.closeSync(); }
}

function visitEntry(dir, entry, state) {
  const { name } = entry;
  if (name.startsWith('.') || entry.isSymbolicLink()) return;
  const topLevel = dir === state.root;
  if (topLevel && state.rules.include.length && !entryMatches(state.rules.include, name)) return;
  if (entryMatches(state.rules.exclude, name)) { state.skipped.excluded += 1; return; }
  const file = join(dir, name);
  if (entry.isDirectory()) state.pending.push(file);
  else if (entry.isFile() && SOURCE_EXTENSIONS.includes(extname(name).toLowerCase())) addCandidate(file, state);
}

function addCandidate(file, state) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) return;
  if (stat.nlink !== 1) { state.skipped.excluded += 1; return; }
  if (stat.size > MAX_FILE_BYTES) { state.skipped.tooLarge += 1; return; }
  state.found.push({ file, rel: toPosix(relative(state.root, file)), mtimeMs: stat.mtimeMs, size: stat.size });
}

/** Leitura limitada: sem seguir symlink, confere identidade e permanencia dentro da raiz. */
function readSourceFile(file, root) {
  let fd;
  try {
    const before = lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > MAX_FILE_BYTES) return null;
    if (!inside(root, realpathSync(file))) return null;
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = fstatSync(fd);
    if (opened.ino !== before.ino || opened.dev !== before.dev || opened.nlink !== 1 || !inside(root, realpathSync(file))) return null;
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    const count = readSync(fd, buffer, 0, buffer.length, 0);
    if (count > MAX_FILE_BYTES) return null;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, count));
    return { text, mtimeMs: opened.mtimeMs, size: opened.size };
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

/* ------------------------------------------------------ destino (marcador) */

const sha256 = value => createHash('sha256').update(value).digest('hex');
const destinationDir = (root, source) => (source.confidential
  ? join(root, 'confidencial', 'vault', source.name)
  : join(root, 'vault', source.name));

function safeRelative(rel) {
  return typeof rel === 'string' && rel.length > 0 && rel.length < 1024 && !rel.includes('\0')
    && rel.split('/').every(part => part && part !== '.' && part !== '..' && !part.startsWith('.'));
}

function validEntry(entry) {
  return entry && Number.isFinite(entry.mtimeMs) && Number.isInteger(entry.size) && Number.isInteger(entry.bytes)
    && typeof entry.sha256 === 'string';
}

/** @returns {{state: 'absent'|'foreign'|'ok', marker?: object}} */
function readMarker(dest) {
  const stat = lstatOrNull(dest);
  if (!stat) return { state: 'absent' };
  if (!stat.isDirectory() || stat.isSymbolicLink()) return { state: 'foreign' };
  const marker = parseMarker(join(dest, MARKER));
  return marker ? { state: 'ok', marker } : { state: 'foreign' };
}

function parseMarker(file) {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4_000_000) return null;
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (raw?.version !== 1 || !raw.files || typeof raw.files !== 'object') return null;
    const files = {};
    for (const [rel, entry] of Object.entries(raw.files)) {
      if (!safeRelative(rel)) return null;
      if (validEntry(entry)) files[rel] = entry;
    }
    return { version: 1, source: String(raw.source ?? ''), files };
  } catch { return null; }
}

/** Cria `<base>/<partes>` um nivel por vez, recusando symlink ou arquivo no caminho. */
export function ensureDirectory(base, parts) {
  let current = base;
  for (const part of parts) {
    current = join(current, part);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Caminho de destino inseguro.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      mkdirSync(current, { mode: 0o700 });
    }
  }
  return current;
}

/** Escrita atomica: temp no mesmo diretorio, 0600, rename. */
export function writeAtomic(file, data) {
  const temp = join(dirname(file), `.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
  let fd;
  try {
    fd = openSync(temp, 'wx', 0o600);
    writeSync(fd, data);
    closeSync(fd);
    fd = undefined;
    const existing = lstatOrNull(file);
    if (existing?.isDirectory()) throw new Error('Destino é uma pasta.');
    renameSync(temp, file);
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temp); } catch { /* temp ja removido */ }
    throw error;
  }
}

function lstatOrNull(path) {
  try { return lstatSync(path); } catch { return null; }
}

/** O caminho relativo dentro do destino passa apenas por pastas reais? */
function parentIsSafe(dest, rel) {
  let current = dest;
  for (const part of rel.split('/').slice(0, -1)) {
    current = join(current, part);
    const stat = lstatOrNull(current);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return false;
  }
  return true;
}

function copyIsIntact(dest, rel, entry) {
  if (!parentIsSafe(dest, rel)) return false;
  const stat = lstatOrNull(join(dest, rel));
  return Boolean(stat) && stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size === entry.bytes;
}

function writeCopy(dest, rel, content) {
  const parts = rel.split('/');
  const dir = ensureDirectory(dest, parts.slice(0, -1));
  writeAtomic(join(dir, parts.at(-1)), content);
}

function removeCopy(dest, rel) {
  if (!parentIsSafe(dest, rel)) return;
  const file = join(dest, rel);
  const stat = lstatOrNull(file);
  if (stat && !stat.isDirectory()) unlinkSync(file);
  let dir = dirname(file);
  while (dir !== dest && inside(dest, dir)) {
    try { rmdirSync(dir); } catch { break; }
    dir = dirname(dir);
  }
}

/* ------------------------------------------------------------ selecao */

const emptySkipped = () => ({ tooLarge: 0, secret: 0, budget: 0, excluded: 0 });

function sumSkipped(target, extra) {
  for (const key of Object.keys(target)) target[key] += extra[key];
}

/** Decide, na ordem de mtime, quais candidatos cabem nos orcamentos. */
function selectFiles(candidates, ctx) {
  const { source, manifest, budget, root, dest, skipped } = ctx;
  const selected = [];
  let files = 0;
  let bytes = 0;
  const sorted = [...candidates].sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel));
  for (const [index, candidate] of sorted.entries()) {
    if (files >= source.maxFiles || budget.files >= budget.maxFiles) { skipped.budget += sorted.length - index; break; }
    const item = prepareItem(candidate, { manifest, root, dest, skipped });
    if (!item) continue;
    if (bytes + item.bytes > source.maxBytes || budget.bytes + item.bytes > budget.maxBytes) { skipped.budget += 1; continue; }
    files += 1; bytes += item.bytes; budget.files += 1; budget.bytes += item.bytes;
    selected.push(item);
  }
  return { selected, files, bytes };
}

function prepareItem(candidate, { manifest, root, dest, skipped }) {
  const previous = manifest.files[candidate.rel];
  if (previous && previous.mtimeMs === candidate.mtimeMs && previous.size === candidate.size && copyIsIntact(dest, candidate.rel, previous)) {
    return { rel: candidate.rel, bytes: previous.bytes, entry: previous, content: null };
  }
  const read = readSourceFile(candidate.file, root);
  if (!read) {
    if (previous && copyIsIntact(dest, candidate.rel, previous)) return { rel: candidate.rel, bytes: previous.bytes, entry: previous, content: null };
    skipped.excluded += 1;
    return null;
  }
  if (containsSecret(read.text)) { skipped.secret += 1; return null; }
  const content = normalizeObsidian(read.text, nameOf(candidate.rel));
  const bytes = Buffer.byteLength(content);
  return {
    rel: candidate.rel, bytes, content,
    entry: { mtimeMs: read.mtimeMs, size: read.size, bytes, sha256: sha256(content) },
  };
}

const nameOf = rel => rel.split('/').pop().replace(/\.[^.]*$/, '');

/* ------------------------------------------------------------ espelho */

function sourceUnavailable(source, root) {
  let stat;
  try { stat = lstatSync(source.path); } catch { return { status: 'unavailable', error: 'Fonte indisponível — mantendo a última cópia.' }; }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return { status: 'error', error: 'O caminho da fonte não é mais uma pasta comum; a cópia foi mantida.' };
  try {
    if (overlaps(realpathSync(source.path), root)) return { status: 'error', error: 'A fonte passou a se sobrepor à base; a cópia foi mantida.' };
  } catch { return { status: 'unavailable', error: 'Fonte indisponível — mantendo a última cópia.' }; }
  return null;
}

function snapshotTotals(manifest) {
  const entries = Object.values(manifest?.files ?? {});
  return { files: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0) };
}

function diffCounts(manifest, selected) {
  const keep = new Set(selected.map(item => item.rel));
  const added = selected.filter(item => !manifest.files[item.rel]).length;
  const updated = selected.filter(item => manifest.files[item.rel] && item.content !== null).length;
  const removed = Object.keys(manifest.files).filter(rel => !keep.has(rel));
  return { added, updated, removed };
}

function applyMirror(ctx, selected, removedRels) {
  const { dest, source, manifest } = ctx;
  const files = {};
  // Arquivos novos entram no manifesto antes de serem gravados: se a escrita falhar no meio,
  // o proximo ciclo ainda sabe que a copia e dele e consegue remove-la.
  const fresh = selected.filter(item => item.content !== null && !manifest.files[item.rel]);
  if (!ctx.dryRun && fresh.length) {
    const interim = { ...manifest.files, ...Object.fromEntries(fresh.map(item => [item.rel, item.entry])) };
    writeAtomic(join(dest, MARKER), `${JSON.stringify({ version: 1, source: source.path, files: interim })}\n`);
  }
  for (const item of selected) {
    if (item.content !== null) writeCopy(dest, item.rel, item.content);
    files[item.rel] = item.entry;
  }
  for (const rel of removedRels) removeCopy(dest, rel);
  const next = { version: 1, source: source.path, files };
  const same = manifest.source === source.path && Object.keys(manifest.files).length === Object.keys(files).length
    && selected.every(item => item.content === null) && removedRels.length === 0;
  if (!same) writeAtomic(join(dest, MARKER), `${JSON.stringify(next)}\n`);
}

function prepareDestination(ctx) {
  const { dest, root, source } = ctx;
  const parts = relative(root, dest).split(sep);
  if (ctx.dryRun) return;
  ensureDirectory(root, parts);
  if (!lstatOrNull(join(dest, MARKER))) {
    writeAtomic(join(dest, MARKER), `${JSON.stringify({ version: 1, source: source.path, files: {} })}\n`);
  }
}

function mirrorSource(ctx) {
  const { source, root, dest, budget } = ctx;
  const state = readMarker(dest);
  if (state.state === 'foreign') {
    return { name: source.name, status: 'error', files: 0, bytes: 0, error: 'A pasta de destino já existe e não pertence à sincronização; nada foi alterado.' };
  }
  const manifest = state.marker ?? { version: 1, source: '', files: {} };
  const own = snapshotTotals(manifest);
  budget.files -= own.files; // a reserva da propria copia sai: ela volta a ser contada pelo que for mantido ou gravado
  budget.bytes -= own.bytes;
  const blocked = sourceUnavailable(source, root);
  if (blocked) return keepSnapshot(source, manifest, blocked, budget);
  const skipped = emptySkipped();
  const walk = collectCandidates(source.path, compileRules(source), skipped);
  const incomplete = incompleteWalk(walk, manifest);
  if (incomplete) return keepSnapshot(source, manifest, incomplete, budget);
  const real = realpathSync(source.path);
  const picked = selectFiles(walk.found, { ...ctx, manifest, root: real, skipped });
  const { added, updated, removed } = diffCounts(manifest, picked.selected);
  if (!ctx.dryRun) {
    prepareDestination(ctx);
    applyMirror({ ...ctx, manifest }, picked.selected, removed);
  }
  return {
    name: source.name, status: 'ok', files: picked.files, bytes: picked.bytes, added, updated, removed: removed.length, skipped,
    ...(ctx.dryRun ? { listing: picked.selected.map(item => ({ path: item.rel, bytes: item.bytes })) } : {}),
  };
}

/** Leitura incompleta nunca pode virar remocao: mantem a copia anterior. */
function incompleteWalk(walk, manifest) {
  if (walk.failed === 'too-many') return { status: 'error', error: 'A fonte tem entradas demais; restrinja com "include" ou "exclude". A cópia foi mantida.' };
  if (walk.failed) return { status: 'unavailable', error: 'Fonte ilegível agora — mantendo a última cópia.' };
  // Pasta so com dotfiles (.stfolder, .DS_Store) ou sem arquivo elegivel nao pode apagar a copia inteira.
  if (walk.found.length === 0 && Object.keys(manifest.files).length > 0) return { status: 'unavailable', error: 'Fonte vazia ou desmontada — mantendo a última cópia.' };
  return null;
}

function keepSnapshot(source, manifest, blocked, budget) {
  const totals = snapshotTotals(manifest);
  budget.files += totals.files;
  budget.bytes += totals.bytes;
  return { name: source.name, status: blocked.status, ...totals, added: 0, updated: 0, removed: 0, skipped: emptySkipped(), error: blocked.error };
}

/** Diretorios com marcador cuja fonte saiu da configuracao (ou mudou de visibilidade). */
function orphanDirectories(root, sources) {
  const expected = new Set(sources.map(source => destinationDir(root, source)));
  const orphans = [];
  for (const parent of [join(root, 'confidencial', 'vault'), join(root, 'vault')]) {
    const stat = lstatOrNull(parent);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) continue;
    for (const name of readdirSync(parent)) {
      const dir = join(parent, name);
      if (expected.has(dir)) continue;
      const state = readMarker(dir);
      if (state.state === 'ok') orphans.push({ dir, files: Object.keys(state.marker.files).length });
    }
  }
  return orphans;
}

/**
 * Espelha as fontes configuradas na base. Nunca lanca por falha de uma fonte.
 * @returns {{ok: boolean, changed: boolean, added: number, updated: number, removed: number, files: number, bytes: number, sources: object[], skipped: object}}
 */
export function syncSources(config, { knowledgeRoot, now = Date.now(), dryRun = false } = {}) {
  const root = dryRun ? realOrResolved(knowledgeRoot) : realOrResolved(ensureRoot(knowledgeRoot));
  const budget = { files: 0, bytes: 0, maxFiles: config.maxFiles, maxBytes: config.maxBytes };
  const report = { ok: true, changed: false, added: 0, updated: 0, removed: 0, files: 0, bytes: 0, sources: [], skipped: emptySkipped(), at: now, dryRun };
  reserveSnapshots(budget, root, config.sources);
  for (const source of config.sources) {
    const entry = runSource({ source, root, dest: destinationDir(root, source), budget, dryRun });
    report.sources.push(entry);
    for (const key of ['added', 'updated', 'removed', 'files', 'bytes']) report[key] += entry[key] ?? 0;
    if (entry.skipped) sumSkipped(report.skipped, entry.skipped);
    if (entry.status !== 'ok') report.ok = false;
  }
  for (const orphan of orphanDirectories(root, config.sources)) {
    if (!dryRun) rmSync(orphan.dir, { recursive: true, force: true });
    report.removed += orphan.files;
  }
  report.changed = report.added + report.updated + report.removed > 0;
  return report;
}

/**
 * Antes de espelhar qualquer fonte, reserva o que as copias atuais ja ocupam: uma fonte
 * indisponivel (ou com erro) mantem a copia, e esta nao pode ser "emprestada" a outra fonte.
 */
function reserveSnapshots(budget, root, sources) {
  for (const source of sources) {
    const state = readMarker(destinationDir(root, source));
    if (state.state !== 'ok') continue;
    const totals = snapshotTotals(state.marker);
    budget.files += totals.files;
    budget.bytes += totals.bytes;
  }
}

const FAILURE_MESSAGES = {
  EACCES: 'Sem permissão para gravar a cópia',
  EPERM: 'Sem permissão para gravar a cópia',
  ENOSPC: 'Sem espaço em disco para gravar a cópia',
  ENOENT: 'Um arquivo mudou durante a sincronização',
  EROFS: 'A pasta da base está somente leitura',
};

/** Mensagem fixa em PT-BR por codigo de erro: nunca repassa o texto do fs (que traz caminho do Vault). */
function failureMessage(error) {
  const reason = FAILURE_MESSAGES[error?.code] ?? 'Falha ao gravar a cópia';
  return `${reason}; a última cópia foi mantida.`;
}

function runSource(ctx) {
  const before = { files: ctx.budget.files, bytes: ctx.budget.bytes };
  try {
    return mirrorSource(ctx);
  } catch (error) {
    // A copia anterior continua no disco: o orcamento volta a conta-la.
    Object.assign(ctx.budget, before);
    return { name: ctx.source.name, status: 'error', files: 0, bytes: 0, added: 0, updated: 0, removed: 0, skipped: emptySkipped(), error: failureMessage(error) };
  }
}

function ensureRoot(knowledgeRoot) {
  mkdirSync(knowledgeRoot, { recursive: true, mode: 0o700 });
  return knowledgeRoot;
}

