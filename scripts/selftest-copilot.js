/**
 * Prova o caminho base de conhecimento -> API de IA -> streaming, sem audio.
 * Uso: node scripts/selftest-copilot.js "sua pergunta"
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Copilot } from '../src/copilot.js';
import { KnowledgeBase } from '../src/kb.js';
import { PRESETS } from '../src/providers/index.js';
import { config } from '../src/config.js';

// So o provedor escolhido define qual credencial e necessaria — o Ollama local
// nao usa nenhuma.
const required = PRESETS[config.copilot.provider]?.apiKeyEnv;
if (required && !process.env[required]) {
  process.stderr.write(
    `${config.copilot.provider} exige ${required} no ambiente — exporte ${required} antes de rodar node scripts/selftest-copilot.js\n`,
  );
  process.exit(1);
}

// Base sintetica: o teste precisa de fatos verificaveis que so existem aqui,
// para provar que a resposta veio da base e nao do conhecimento do modelo.
const dir = mkdtempSync(join(tmpdir(), 'meetly-selftest-'));
writeFileSync(
  join(dir, 'processo-suporte.md'),
  '# Prazo de resposta\nIncidente critico tem resposta em 4 horas uteis e contorno em 12 horas uteis.\n\n' +
    '# Janela de manutencao\nA janela de manutencao e no primeiro sabado do mes, das 22h as 2h.\n',
);
writeFileSync(
  join(dir, 'produto-limites.md'),
  '# O que o produto nao faz\nNao ha integracao nativa com mainframe; a ponte e via arquivo, com latencia de 15 minutos.\n',
);

const knowledge = new KnowledgeBase([dir], config.knowledge.maxChunkChars);
process.stdout.write(`base sintetica: ${knowledge.load()} trechos em ${dir}\n`);

const copilot = new Copilot(config.copilot, knowledge);
const question = process.argv[2] || 'qual o prazo de resposta para incidente critico?';
const transcript = [
  { speaker: 'me', text: 'Boa tarde, obrigado pelo tempo.' },
  { speaker: 'remote', text: 'Antes de fechar, uma duvida de processo.' },
  { speaker: 'remote', text: question },
];

process.stdout.write(`\npergunta: ${question}\n`);
process.stdout.write(`copiloto: ${copilot.label} · effort ${config.copilot.effort}${config.copilot.fast ? ' · fast' : ''}\n`);
process.stdout.write(`thinking: ${config.copilot.thinking}\n\n--- resposta ---\n`);

const started = Date.now();
let firstToken = 0;

const result = await copilot.answer({ question, transcript }, (delta) => {
  if (!firstToken) firstToken = Date.now() - started;
  process.stdout.write(delta);
});

process.stdout.write('\n--- fim ---\n');
process.stdout.write(`\nprimeiro token: ${firstToken}ms · total: ${Date.now() - started}ms\n`);
process.stdout.write(`tokens: ${result.usage.input} entrada / ${result.usage.output} saida`);
process.stdout.write(` · cache: ${result.usage.cacheRead} lido, ${result.usage.cacheWrite} escrito\n`);
process.stdout.write(`fontes citadas na recuperacao: ${[...new Set(result.sources)].join(', ') || 'nenhuma'}\n`);
