/**
 * Prova o motor de insights e o radar de assunto com uma transcricao canned,
 * sem microfone. Uso: node scripts/selftest-insights.js
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { InsightEngine } from '../src/insights.js';
import { KnowledgeBase } from '../src/kb.js';
import { createProvider } from '../src/providers/index.js';
import { PRESETS } from '../src/providers/index.js';
import { config } from '../src/config.js';

const required = PRESETS[config.copilot.provider]?.apiKeyEnv;
if (required && !process.env[required]) {
  process.stderr.write(`${config.copilot.provider} exige ${required} no ambiente\n`);
  process.exit(1);
}

// Base sintetica com um fato que so existe aqui: se ele aparecer no cartao,
// a recuperacao funcionou (nao e memoria do modelo).
const dir = mkdtempSync(join(tmpdir(), 'meetly-insight-'));
writeFileSync(
  join(dir, 'produto-ingestao.md'),
  '# Ingestao de dados\nO conector suporta ate 12 mil eventos por segundo por tenant. ' +
    'Acima disso a recomendacao e particionar por unidade de negocio.\n\n' +
    '# Entrega de eventos\nA garantia e at-least-once; o consumidor precisa ser idempotente. ' +
    'Nao ha exactly-once nativo.\n',
);

const knowledge = new KnowledgeBase([dir], config.knowledge.maxChunkChars);
process.stdout.write(`base sintetica: ${knowledge.load()} trechos\n`);

// Transcricao tipica: a conversa caminha para streaming ANTES de virar pergunta.
const transcript = [
  { speaker: 'me', text: 'Boa tarde, obrigado pelo tempo de voces.' },
  { speaker: 'remote', text: 'Boa tarde. A gente queria fechar o escopo da fase um hoje.' },
  { speaker: 'remote', text: 'O time de dados levantou uma preocupacao sobre volume.' },
  { speaker: 'remote', text: 'Hoje a gente gera muito evento de transacao, e a ideia era mandar isso continuo, em streaming de dados, nao em lote noturno.' },
  { speaker: 'me', text: 'Entendi, faz sentido.' },
  { speaker: 'remote', text: 'O Rodrigo falou que consegue liberar o ambiente de homologacao ate sexta.' },
  { speaker: 'remote', text: 'Uma coisa que ficou em aberto: quem assume o custo da infraestrutura no piloto?' },
  { speaker: 'remote', text: 'E tem o risco de a janela de manutencao bater com o fechamento contabil.' },
];

const provider = createProvider(config.copilot);
const engine = new InsightEngine(config.insights, provider, knowledge);

process.stdout.write(`copiloto: ${provider.label}\n\n`);

engine.on('error', (error) => process.stderr.write(`[erro] ${error.message}\n`));
engine.on('briefing', (card) => {
  process.stdout.write(`\n=== CARTÃO DE ASSUNTO: ${card.topic} (${card.kind})${card.grounded ? '' : ' — fora da base'} ===\n`);
  process.stdout.write(`${card.headline}\n`);
  for (const point of card.points) process.stdout.write(`  - ${point}\n`);
  if (card.authority) process.stdout.write(`  Autoridade: ${card.authority}\n`);
  if (card.sources.length) process.stdout.write(`  base: ${card.sources.join(', ')}\n`);
});

const started = Date.now();
await engine.run(transcript);

const state = engine.state;
process.stdout.write('\n=== ESTADO DA REUNIAO ===\n');
process.stdout.write(`assuntos:      ${state.topics.map((topic) => `${topic.label} (${topic.kind})`).join(', ') || '—'}\n`);
for (const [field, label] of [
  ['decisions', 'decisoes'],
  ['commitments', 'compromissos'],
  ['openQuestions', 'em aberto'],
  ['risks', 'riscos'],
  ['actions', 'acoes'],
]) {
  const items = state[field];
  process.stdout.write(`${label.padEnd(14)} ${items.length ? '' : '—'}\n`);
  for (const item of items) {
    process.stdout.write(`  · ${item.text}${item.owner ? ` [${item.owner}]` : ''}${item.due ? ` (${item.due})` : ''}\n`);
  }
}
process.stdout.write(`\nciclo completo em ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
