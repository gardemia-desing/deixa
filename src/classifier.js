import { looksLikeQuestion } from './copilot.js';

const normalize = text => String(text ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const LOGISTICS = /\b(essa|esta|dessa|desta) (call|reuniao)\b|\b(outra call|marcar|remarcar|convite|microfone|camera|compartilhar tela|me ouvindo|estao me ouvindo|bom dia|boa tarde|boa noite|ate amanha)\b/;

const OBJECTION = /\b(acima do budget|sem budget|muito caro|caro demais|a conta nao fecha|nao fecha a conta|vai contra a politica|com receio|meu medo|minha preocupacao|ta no limite|pode travar|ja tentamos|nao deu certo|muito complexo|sem equipe|sem braco|nao temos tempo|risco alto|preocupa|dificil aprovar|nao vejo valor|nao faz sentido|vai atrasar|too expensive|out of budget|already tried|concern|worried about|risk of)\b/;

const CLAIM = /\b(hoje a gente (usa|controla|faz|roda)|hoje roda no|controla numa planilha|na planilha|no legado|desde janeiro|desde o ano passado|tivemos \d+ chamados|nosso sla e|o concorrente|a ferramenta atual|atualmente custa|demora \d+ (dias|horas|semanas))\b/;

const INSTRUCTIONS = {
  question: {
    heading: 'PERGUNTA A RESPONDER AGORA',
    instruction: 'Responda de forma direta na primeira linha (o que falar agora) e sustente nos detalhes.',
  },
  objection: {
    heading: 'OBJECAO A TRATAR AGORA',
    instruction: 'A outra ponta levantou uma objecao ou receio. Reconheca em 1 frase o que ha de valido, responda com mecanismo/evidencia objetiva e feche com uma pergunta curta de avanco.',
  },
  claim: {
    heading: 'AFIRMACAO A VALIDAR AGORA',
    instruction: 'A outra ponta afirmou um fato ou estado atual. Confirme ou corrija com base objetiva e aponte o que vale verificar ou aprofundar.',
  },
};

/**
 * Classificador instantaneo (0 ms, sem custo de modelo) para diferenciar pergunta,
 * objecao e afirmacao em falas de reuniao PT-BR/EN.
 */
export function classifyUtterance(text) {
  const normalized = normalize(text);
  if (normalized.length < 8 || (LOGISTICS.test(normalized) && !normalized.includes('?'))) {
    return { kind: 'none', ...INSTRUCTIONS.question };
  }
  if (OBJECTION.test(normalized)) return { kind: 'objection', ...INSTRUCTIONS.objection };
  if (looksLikeQuestion(text)) return { kind: 'question', ...INSTRUCTIONS.question };
  if (CLAIM.test(normalized)) return { kind: 'claim', ...INSTRUCTIONS.claim };
  return { kind: 'none', ...INSTRUCTIONS.question };
}

export function triggerInstruction(kind) {
  return INSTRUCTIONS[kind] ?? INSTRUCTIONS.question;
}
