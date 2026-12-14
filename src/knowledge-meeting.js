import { join } from 'node:path';
import { CONFIDENTIAL_DIR } from './kb.js';
import { ensureDirectory, writeAtomic } from './knowledge-sync.js';

/** Onde as reuniões salvas ficam: sempre sob `confidencial/`, nunca indexadas para modelo remoto. */
export const MEETINGS_DIR = 'reunioes';

/** Ciclos e prazo da extração única feita ao salvar (Radar desligado na reunião). */
export const EXTRACT_LIMITS = { maxCycles: 4, timeoutMs: 90000 };

/** Radar sem nada registrado: nem assunto, nem decisão, nem cartão. */
export function radarIsEmpty(engine) {
  const { topics, decisions, commitments, openQuestions, risks } = engine.state;
  return engine.briefings.length === 0 && [topics, decisions, commitments, openQuestions, risks].every((list) => list.length === 0);
}

/**
 * Roda o Radar sobre a transcrição já encerrada, em ciclos, até consumir tudo
 * ou bater no teto. Nunca lança: o resultado diz o que aconteceu, e o chamador
 * salva o que houver (o clique do usuário não se perde).
 *
 * @returns {Promise<{ok: boolean, reason?: 'timeout'|'error'|'incomplete'}>}
 */
export async function extractInsights(engine, transcript, { maxCycles, timeoutMs } = EXTRACT_LIMITS) {
  const step = Math.max(1, engine.config.windowSegments);
  let timedOut = false;
  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(() => { timedOut = true; resolve(); }, timeoutMs); timer.unref?.(); });
  try {
    for (let cycle = 0; cycle < maxCycles && engine.consumedCount(transcript) < transcript.length; cycle++) {
      const before = engine.consumedCount(transcript);
      await Promise.race([engine.run(transcript.slice(0, Math.min(transcript.length, before + step))), deadline]);
      if (timedOut) { engine.stop(); return { ok: false, reason: 'timeout' }; }
      if (engine.consumedCount(transcript) <= before) return { ok: false, reason: 'error' };
    }
    return engine.consumedCount(transcript) >= transcript.length ? { ok: true } : { ok: false, reason: 'incomplete' };
  } catch {
    return { ok: false, reason: 'error' };
  } finally {
    clearTimeout(timer);
  }
}

/** Grava a nota (0600, atômica) em `<raiz>/confidencial/reunioes/`, recusando symlink no caminho. */
export function writeMeetingNote(root, filename, markdown) {
  const dir = ensureDirectory(root, [CONFIDENTIAL_DIR, MEETINGS_DIR]);
  writeAtomic(join(dir, filename), markdown);
  return `${CONFIDENTIAL_DIR}/${MEETINGS_DIR}/${filename}`;
}
