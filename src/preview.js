// Linha de separacao de tabela markdown (`| --- | --- |`): nao carrega
// informacao e, achatada, come metade do espaco da previa.
const SEPARADOR_DE_TABELA = /^\s*\|?[\s\-:|]+\|?\s*$/;

function short(text, limit) {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/**
 * Previa da base para a tela: os dois trechos mais bem ranqueados, ANTES do
 * modelo responder. A busca (BM25) e local; so a geracao demora.
 *
 * Preserva a quebra de linha: tabelas de oferta/preco ficam legiveis. E so
 * texto literal da base ja filtrada pelo gate de confidencialidade.
 *
 * @param {Array<{source: string, heading?: string, text: string}>} snippets
 * @returns {Array<{source: string, heading?: string, text: string}>}
 */
export function previewSnippets(snippets, { maxLinhas = 5, maxChars = 320 } = {}) {
  return snippets.slice(0, 2).map((snippet) => (
    { source: snippet.source, heading: snippet.heading, text: cleanSnippet(snippet.text, { maxLinhas, maxChars }) }));
}

/** Texto de um trecho sem linhas vazias nem separadores de tabela, limitado em linhas e caracteres (com reticências). */
export function cleanSnippet(text, { maxLinhas = 5, maxChars = 320 } = {}) {
  const linhas = String(text ?? '')
    .split('\n')
    .map((linha) => linha.trim())
    .filter((linha) => linha && !SEPARADOR_DE_TABELA.test(linha))
    .slice(0, maxLinhas);
  return short(linhas.join('\n'), maxChars);
}
