/**
 * A ata: o que sobra da reuniao depois que ela acaba.
 *
 * Numa call de 108 minutos o radar acumulou 81 itens — 12 decisoes, 20
 * compromissos, 22 riscos, 27 acoes — e a unica forma de tirar isso de la era
 * `curl` devolvendo JSON cru. O trabalho estava feito e ninguem conseguia usar.
 *
 * Formatacao pura: nada aqui inventa, resume ou reescreve. Se o radar nao
 * capturou, a ata nao inventa — a mesma regra que vale no resto do app. Por
 * isso e funcao pura e testavel, sem chamada de modelo.
 */

import { containsSecret } from './knowledge-sync.js';

const TITULO = {
  decisions: 'Decisões',
  commitments: 'Compromissos',
  risks: 'Riscos e objeções',
  openQuestions: 'Perguntas em aberto',
};

/** Ordem por utilidade depois da reuniao, nao pela ordem interna do estado. */
const SECOES = ['decisions', 'commitments', 'risks', 'openQuestions'];

const DONO = { eu: 'eu', eles: 'eles' };

function relogio(at, inicio) {
  if (!inicio || !at) return '';
  const segundos = Math.max(0, Math.round((at - inicio) / 1000));
  return `${Math.floor(segundos / 60)}:${String(segundos % 60).padStart(2, '0')}`;
}

function duracao(minutos) {
  if (minutos < 60) return `${minutos} min`;
  return `${Math.floor(minutos / 60)}h${String(minutos % 60).padStart(2, '0')}`;
}

/** Compromisso sem dono nem prazo e um lembrete; com, e uma cobranca. */
function linhaDeItem(item, inicio) {
  const marca = relogio(item.at, inicio);
  const dono = DONO[item.owner];
  const detalhes = [dono && `dono: ${dono}`, item.due && `prazo: ${item.due}`, marca && `+${marca}`]
    .filter(Boolean)
    .join(' · ');
  return `- ${item.text}${detalhes ? ` _(${detalhes})_` : ''}`;
}

/**
 * @param {object} entrada
 * @param {object} entrada.state estado acumulado do radar
 * @param {Array} entrada.transcript falas, para datar a reuniao
 * @param {Array} entrada.answers respostas que o copiloto deu
 * @param {Array} entrada.briefings cartões de assunto
 * @param {string} [entrada.titulo]
 * @returns {string} Markdown
 */
export function buildMinutes({ state = {}, transcript = [], answers = [], briefings = [], steering = [], titulo }) {
  const inicio = transcript[0]?.at ?? 0;
  const fim = transcript.at(-1)?.at ?? inicio;
  const minutos = Math.max(0, Math.round((fim - inicio) / 60000));
  const partes = [];

  partes.push(`# ${titulo || 'Ata da reunião'}`);
  partes.push(
    [
      inicio ? `**Quando:** ${new Date(inicio).toLocaleString('pt-BR')}` : null,
      minutos ? `**Duração:** ${duracao(minutos)}` : null,
      `**Falas transcritas:** ${transcript.length}`,
    ]
      .filter(Boolean)
      .join(' · '),
  );

  for (const secao of SECOES) {
    const itens = state[secao] ?? [];
    if (itens.length === 0) continue;
    partes.push(`## ${TITULO[secao]} (${itens.length})`);
    partes.push(itens.map((item) => linhaDeItem(item, inicio)).join('\n'));
  }

  if (state.topics?.length) {
    partes.push(`## Assuntos discutidos (${state.topics.length})`);
    partes.push(
      state.topics
        .map((topic) => `- ${topic.label}${topic.mentions > 1 ? ` _(${topic.mentions} vezes)_` : ''}`)
        .join('\n'),
    );
  }

  if (answers.length > 0) {
    partes.push(`## O que o copiloto respondeu (${answers.length})`);
    // A resposta interessa depois porque e o que ele DISSE, ou quase disse.
    partes.push(
      answers
        .map((answer) => {
          const marca = relogio(answer.at, inicio);
          const fontes = answer.sources?.length ? [...new Set(answer.sources)].join(', ') : null;
          return [
            `### ${marca ? `+${marca} · ` : ''}${answer.question}`,
            answer.text,
            fontes ? `_base: ${fontes}_` : '_sem trecho da base_',
          ].join('\n\n');
        })
        .join('\n\n'),
    );
  }

  if (briefings.length > 0) {
    partes.push(`## Cartões de assunto (${briefings.length})`);
    partes.push(
      briefings
        .map((card) => {
          const linhas = [`### ${card.topic}${card.grounded ? '' : ' _(sem fonte na sua base)_'}`, card.headline];
          if (card.points?.length) linhas.push(card.points.map((ponto) => `- ${ponto}`).join('\n'));
          if (card.authority) linhas.push(`**Autoridade:** ${card.authority}`);
          return linhas.filter(Boolean).join('\n\n');
        })
        .join('\n\n'),
    );
  }

  if (steering.length > 0) {
    partes.push(`## Movimentos de condução sugeridos (${steering.length})`);
    partes.push(
      steering
        .map((move) => {
          const marca = relogio(move.at, inicio);
          const itens = [
            move.pulse && `Leitura: ${move.pulse}`,
            move.deepen?.ask && `Aprofundar (${move.deepen.topic || 'tema'}): ${move.deepen.ask}`,
            move.open?.ask && `Abrir (${move.open.topic || 'ângulo'}): ${move.open.ask}`,
            move.bridge?.line && `Ponte (${move.bridge.to || 'tema'}): ${move.bridge.line}`,
          ].filter(Boolean);
          return itens.length ? `- ${marca ? `**+${marca}** · ` : ''}${itens.join(' | ')}` : '';
        })
        .filter(Boolean)
        .join('\n'),
    );
  }

  partes.push('---');
  partes.push('_Gerado pela Deixa a partir do que foi efetivamente dito. Nada aqui foi inferido._');
  return `${partes.join('\n\n')}\n`;
}

/**
 * So as respostas, sem o resto da ata: serve para colar num follow-up. Sai da
 * memoria da sessao direto para o navegador; o servidor nao grava nada.
 */
export function buildAnswersExport({ answers = [], transcript = [], titulo } = {}) {
  const inicio = transcript[0]?.at ?? answers[0]?.at ?? 0;
  const partes = [`# ${titulo || 'Respostas do copiloto'}`];
  if (answers.length === 0) {
    partes.push('_Nenhuma resposta nesta sessão._');
    return `${partes.join('\n\n')}\n`;
  }
  partes.push(`${answers.length} resposta(s)`);
  for (const answer of answers) {
    const marca = relogio(answer.at, inicio);
    partes.push(`## ${marca ? `+${marca} · ` : ''}${answer.question}`);
    partes.push(answer.text);
    const fontes = answer.sources?.length ? [...new Set(answer.sources)].join(', ') : null;
    partes.push(fontes ? `_base: ${fontes}_` : '_sem trecho da base_');
  }
  return `${partes.join('\n\n')}\n`;
}

/** Nome de arquivo estavel e ordenavel, sem depender de locale. */
export function minutesFilename(at = Date.now()) {
  const d = new Date(at);
  const p = (n) => String(n).padStart(2, '0');
  return `ata-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.md`;
}

// --- Salvar na base (fatia C) ---

/** Seções da nota da base, na ordem em que ajudam a achar a decisão depois. */
const NOTA_SECOES = [
  ['decisions', 'Decisões'],
  ['commitments', 'Compromissos'],
  ['openQuestions', 'Em aberto'],
  ['risks', 'Riscos e objeções'],
];

const umaLinha = (texto, max = 400) => String(texto ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Assunto principal: o mais citado; empate fica com o que apareceu primeiro. */
export function mainTopic(state = {}) {
  let melhor = null;
  for (const topic of state.topics ?? []) {
    if (!melhor || (topic.mentions ?? 1) > (melhor.mentions ?? 1)) melhor = topic;
  }
  return umaLinha(melhor?.label, 120);
}

/** Slug ASCII estável para o nome do arquivo (até 40 caracteres). */
export function slugify(texto) {
  const slug = String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  return slug || 'sem-assunto';
}

const pad = (n) => String(n).padStart(2, '0');

/** `AAAA-MM-DD-HHMM-<slug>.md`: ordenável e determinístico para a mesma reunião. */
export function meetingNoteFilename(at, state) {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}-${slugify(mainTopic(state))}.md`;
}

/** Primeira linha da resposta, sem as marcas [arquivo.md] (que apontam para a base, não para o assunto). */
function primeiraLinha(texto) {
  const limpo = String(texto ?? '').replace(/\s*\[[^\]\n]+\.(?:md|markdown|txt)\]/gi, '');
  return umaLinha(limpo.split('\n').find((linha) => linha.trim()) ?? '', 280);
}

/**
 * Nota para a base de conhecimento: o que a reunião DECIDIU, nunca o que foi dito.
 *
 * Esta função não recebe a transcrição: só o estado do Radar, as respostas do
 * copiloto e os cartões. Sem a fala na entrada, ela não tem como vazar na saída.
 * Linhas que parecem credencial são descartadas (a base é indexada e citada).
 *
 * @param {{state?: object, answers?: Array, briefings?: Array, at: number}} entrada
 * @returns {{markdown: string, sections: number, redacted: number}}
 */
export function buildMeetingNote({ state = {}, answers = [], briefings = [], at }) {
  const d = new Date(at);
  const quando = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  let redacted = 0;
  const seguro = (linhas) => linhas.filter((linha) => {
    if (!containsSecret(linha)) return true;
    redacted += 1;
    return false;
  });
  const partes = [`# Reunião ${quando} — ${mainTopic(state) || 'sem assunto'}`];
  let secoes = 0;
  const secao = (titulo, linhas) => {
    const kept = seguro(linhas.filter(Boolean));
    if (kept.length === 0) return;
    secoes += 1;
    partes.push(`## ${titulo}`, kept.join('\n'));
  };

  for (const [campo, titulo] of NOTA_SECOES) {
    secao(titulo, (state[campo] ?? []).map((item) => {
      const detalhes = [DONO[item.owner] && `dono: ${DONO[item.owner]}`, item.due && `prazo: ${umaLinha(item.due, 80)}`].filter(Boolean).join(' · ');
      return umaLinha(item.text) ? `- ${umaLinha(item.text)}${detalhes ? ` _(${detalhes})_` : ''}` : '';
    }));
  }
  secao('Assuntos discutidos', (state.topics ?? []).map((topic) => (umaLinha(topic.label, 120) ? `- ${umaLinha(topic.label, 120)}` : '')));
  // A pergunta vem da fala (auto-resposta ou ultima fala remota): nunca vai para a nota. So a resposta do copiloto,
  // que sai da base do usuario, e guardada.
  secao('Respostas do copiloto', answers.map((answer) => {
    const resposta = umaLinha(primeiraLinha(answer.text), 280);
    return resposta ? `- ${resposta}` : '';
  }));
  // Cartão sem fonte na base é palpite geral do modelo: não vira conhecimento do usuário.
  secao('Cartões de assunto', briefings.filter((card) => card.grounded).map((card) => {
    const topico = umaLinha(card.topic, 120);
    return topico ? `- **${topico}** — ${umaLinha(card.headline, 280)}` : '';
  }));

  if (secoes > 0) partes.push('---', '_Resumo salvo pela Deixa a partir do que o Radar registrou. A transcrição não é guardada._');
  return { markdown: `${partes.join('\n\n')}\n`, sections: secoes, redacted };
}
