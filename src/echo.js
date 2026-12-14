/**
 * Supressao de eco entre canais.
 *
 * Sem fone, o microfone capta o alto-falante: a fala do outro lado aparece
 * duas vezes, como "eles" (audio do sistema) e como "eu" (mic). O eco e
 * detectado no texto: um trecho do mic cujas palavras estao quase todas num
 * trecho remoto proximo no tempo e descartado. Fala genuina quase
 * nunca repete 70%+ das palavras do interlocutor na mesma janela.
 */

export const ECHO_DEFAULTS = Object.freeze({ enabled: true, windowMs: 4000, minWords: 3, containment: 0.7 });

export function words(text) {
  return (text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/[\p{L}\p{N}]+/gu) || []);
}

/** Fracao das palavras de `echo` que aparecem em `source` (multiconjunto). */
export function containment(echo, source) {
  const pool = new Map();
  for (const word of source) pool.set(word, (pool.get(word) || 0) + 1);
  let hits = 0;
  for (const word of echo) {
    const left = pool.get(word);
    if (left) { hits += 1; pool.set(word, left - 1); }
  }
  return echo.length ? hits / echo.length : 0;
}

function overlaps(a, b, windowMs) {
  const aEnd = a.at + (a.durationMs || 0);
  const bEnd = b.at + (b.durationMs || 0);
  return a.at <= bEnd + windowMs && b.at <= aEnd + windowMs;
}

/**
 * `mic` e eco do audio remoto? Compara com a UNIAO dos trechos remotos que
 * se sobrepoem no tempo: o VAD corta mic (mais baixo) e sistema em pontos
 * diferentes, entao um trecho do mic costuma cobrir pedacos de dois remotos.
 */
export function isEcho(mic, remotes, options = ECHO_DEFAULTS) {
  if (!options.enabled || mic.speaker !== 'me') return false;
  const sources = (Array.isArray(remotes) ? remotes : [remotes])
    .filter(other => other.speaker === 'remote' && overlaps(mic, other, options.windowMs));
  if (!sources.length) return false;
  const micWords = words(mic.text);
  if (micWords.length < options.minWords) return false;
  return containment(micWords, sources.flatMap(other => words(other.text))) >= options.containment;
}

/**
 * Para um trecho novo, devolve o que fazer com ele e com o historico recente:
 * - trecho do mic que ecoa algo remoto -> `{ drop: true }`
 * - trecho remoto que revela eco ja publicado do mic -> `{ retract: [ids] }`
 */
export function echoVerdict(entry, recent, options = ECHO_DEFAULTS) {
  if (!options.enabled) return { drop: false, retract: [] };
  if (entry.speaker === 'me') return { drop: isEcho(entry, recent, options), retract: [] };
  const remotes = [...recent.filter(other => other.speaker === 'remote'), entry];
  return { drop: false, retract: recent.filter(other => other.speaker === 'me' && isEcho(other, remotes, options)).map(other => other.id) };
}
