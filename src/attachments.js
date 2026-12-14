import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { containsSecret } from './knowledge-sync.js';
import { redactForRemote } from './egress-guard.js';

const execFileAsync = promisify(execFile);

export const ATTACHMENT_LIMITS = Object.freeze({
  maxImageBytes: 8 * 1024 * 1024,
  maxPdfBytes: 5 * 1024 * 1024,
  maxTextBytes: 1 * 1024 * 1024,
  maxTotalBytes: 40 * 1024 * 1024,
  maxItems: 24,
  maxTextChars: 12_000,
  previewChars: 280,
});

const TEXT_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.csv', '.json', '.yaml', '.yml', '.log']);

/** Identifica formato real pelos magic bytes (nunca confia cegamente no MIME do navegador). */
export function detectAttachmentKind(buffer, name = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { kind: 'image', mime: 'image/png', ext: '.png', maxBytes: ATTACHMENT_LIMITS.maxImageBytes };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { kind: 'image', mime: 'image/jpeg', ext: '.jpg', maxBytes: ATTACHMENT_LIMITS.maxImageBytes };
  }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { kind: 'image', mime: 'image/webp', ext: '.webp', maxBytes: ATTACHMENT_LIMITS.maxImageBytes };
  }
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { kind: 'pdf', mime: 'application/pdf', ext: '.pdf', maxBytes: ATTACHMENT_LIMITS.maxPdfBytes };
  }
  const ext = extname(String(name)).toLowerCase();
  if (!buffer.includes(0) && (TEXT_EXTENSIONS.has(ext) || !ext)) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      return { kind: 'text', mime: 'text/plain', ext: ext || '.txt', maxBytes: ATTACHMENT_LIMITS.maxTextBytes };
    } catch {
      return null;
    }
  }
  return null;
}

/** Roda o helper nativo macOS (Vision OCR / PDFKit) sobre arquivo temporario 0600 e apaga imediatamente. */
export async function defaultExtractor({ kind, buffer, ext, binary }) {
  if (kind === 'text') return { text: buffer.toString('utf8').slice(0, ATTACHMENT_LIMITS.maxTextChars), status: 'ok' };
  if (!binary || !existsSync(binary)) return { text: '', status: 'unavailable' };
  const mode = kind === 'image' ? 'ocr' : 'pdf';
  const temp = join(tmpdir(), `deixa-ext-${randomUUID()}${ext}`);
  try {
    writeFileSync(temp, buffer, { mode: 0o600 });
    const { stdout } = await execFileAsync(binary, [mode, temp], { timeout: 12_000, maxBuffer: 256 * 1024 });
    const parsed = JSON.parse(stdout);
    if (!parsed?.ok) return { text: '', status: 'failed' };
    return { text: String(parsed.text ?? '').trim().slice(0, ATTACHMENT_LIMITS.maxTextChars), status: 'ok' };
  } catch {
    return { text: '', status: 'failed' };
  } finally {
    try { unlinkSync(temp); } catch { /* ja removido */ }
  }
}

const cleanName = (raw, fallback) => String(raw ?? '').replace(/[\0/\\]/g, '').trim().slice(0, 120) || fallback;
const cleanNote = raw => String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);

/** Armazenamento efemero em RAM de prints e arquivos ancorados na linha do tempo da reuniao. */
export class AttachmentStore {
  constructor({ extractBinary = '', extractor = defaultExtractor } = {}) {
    this.extractBinary = extractBinary;
    this.extractor = extractor;
    this.items = [];
    this.totalBytes = 0;
  }

  reset() {
    this.items = [];
    this.totalBytes = 0;
  }

  list() {
    return this.items.map(item => this.summary(item));
  }

  get(id) {
    return this.items.find(item => item.id === id) ?? null;
  }

  remove(id) {
    const index = this.items.findIndex(item => item.id === id);
    if (index === -1) return false;
    const [removed] = this.items.splice(index, 1);
    this.totalBytes = Math.max(0, this.totalBytes - removed.bytes);
    return true;
  }

  summary(item) {
    const preview = item.text.length > ATTACHMENT_LIMITS.previewChars
      ? `${item.text.slice(0, ATTACHMENT_LIMITS.previewChars - 1)}…`
      : item.text;
    return {
      id: item.id,
      kind: item.kind,
      name: item.name,
      mime: item.mime,
      bytes: item.bytes,
      anchorSegmentId: item.anchorSegmentId,
      at: item.at,
      note: item.note,
      textPreview: preview,
      textChars: item.text.length,
      hasSecret: item.hasSecret,
      extractStatus: item.extractStatus,
    };
  }

  /** Contexto textual dos anexos (ou de um subconjunto selecionado). Para remoto, redige segredos. */
  contextItems(ids = null, { remote = false } = {}) {
    const picked = ids?.length ? this.items.filter(item => ids.includes(item.id)) : this.items;
    return picked.map(item => {
      const raw = [item.note ? `Nota: ${item.note}` : '', item.text].filter(Boolean).join('\n');
      const text = remote ? redactForRemote(raw).text : raw;
      return { id: item.id, kind: item.kind, name: item.name, anchorSegmentId: item.anchorSegmentId, at: item.at, text, summary: text.slice(0, 600) };
    });
  }

  /** Data URLs de imagens selecionadas (apenas para visao local opt-in). */
  imagePayloads(ids = []) {
    return this.items
      .filter(item => item.kind === 'image' && ids.includes(item.id))
      .slice(0, 2)
      .map(item => ({ id: item.id, mime: item.mime, dataUrl: `data:${item.mime};base64,${item.buffer.toString('base64')}` }));
  }

  async add({ name, dataBase64, text: rawText, anchorSegmentId = null, note = '', at = Date.now() }) {
    if (this.items.length >= ATTACHMENT_LIMITS.maxItems) {
      throw new Error(`Limite de ${ATTACHMENT_LIMITS.maxItems} anexos nesta reunião atingido.`);
    }
    const buffer = typeof rawText === 'string' && !dataBase64
      ? Buffer.from(rawText, 'utf8')
      : decodeBase64(dataBase64);
    if (!buffer || buffer.length === 0) throw new Error('Arquivo vazio ou inválido.');
    const detected = detectAttachmentKind(buffer, name);
    if (!detected) throw new Error('Formato não suportado. Use PNG, JPEG, WebP, PDF, MD, TXT, CSV ou JSON.');
    if (buffer.length > detected.maxBytes) throw new Error('Arquivo excede o tamanho máximo permitido.');
    if (this.totalBytes + buffer.length > ATTACHMENT_LIMITS.maxTotalBytes) {
      throw new Error('Limite de memória para anexos desta reunião atingido (40 MB).');
    }

    const extracted = await this.extractor({ kind: detected.kind, buffer, ext: detected.ext, binary: this.extractBinary });
    const text = String(extracted?.text ?? '').trim().slice(0, ATTACHMENT_LIMITS.maxTextChars);
    const item = {
      id: randomUUID(),
      kind: detected.kind,
      name: cleanName(name, detected.kind === 'image' ? `print-${this.items.length + 1}${detected.ext}` : `arquivo-${this.items.length + 1}${detected.ext}`),
      mime: detected.mime,
      bytes: buffer.length,
      buffer,
      anchorSegmentId: typeof anchorSegmentId === 'string' && anchorSegmentId ? anchorSegmentId : null,
      at: Number.isFinite(at) ? at : Date.now(),
      note: cleanNote(note),
      text,
      hasSecret: containsSecret(text),
      extractStatus: extracted?.status ?? 'ok',
    };
    this.items.push(item);
    this.totalBytes += buffer.length;
    return this.summary(item);
  }
}

function decodeBase64(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const cleaned = raw.replace(/^data:[^;]+;base64,/, '').trim();
  if (cleaned.length > 12 * 1024 * 1024) return null;
  try { return Buffer.from(cleaned, 'base64'); } catch { return null; }
}
