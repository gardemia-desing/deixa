/**
 * Checagem de pre-requisitos. Nao inicia captura nem envia audio para lugar nenhum.
 * Uso: node scripts/doctor.js
 */
import { existsSync } from 'node:fs';

import { config, confidentialAllowed, resolvedModel } from '../src/config.js';
import { PRESETS } from '../src/providers/index.js';
import { KnowledgeBase, eligibleKnowledgePaths } from '../src/kb.js';
import { EgressPolicy } from '../src/policy.js';

const checks = [];

function check(name, ok, detail) {
  checks.push({ name, ok, detail });
}

check('helper de captura compilado', existsSync(config.capture.binary), config.capture.binary);
check('whisper-server instalado', existsSync(config.asr.binary), config.asr.binary);
check('modelo de transcricao presente', existsSync(config.asr.model), config.asr.model);

// Apenas presenca da variavel: o valor nunca e lido nem impresso.
const required = PRESETS[config.copilot.provider]?.apiKeyEnv;
const hasKey = !required || Boolean(process.env[required]);
check(
  'credencial da API de IA no ambiente',
  hasKey,
  required ? `${required} ${hasKey ? 'definida' : 'ausente — exporte no shell ou salve no Keychain'}` : 'provedor local, sem credencial',
);

const knowledge = new KnowledgeBase(eligibleKnowledgePaths(config.knowledge, confidentialAllowed()), config.knowledge.maxChunkChars, confidentialAllowed());
const chunks = knowledge.load();
check('base de conhecimento indexada (opcional)', true, `${chunks} trechos em ${config.knowledge.paths.join(', ')}`);
check(
  'material confidencial',
  true,
  knowledge.allowConfidential
    ? 'liberado apenas para serviço Ollama local confiado'
    : `${knowledge.skippedConfidential} arquivo(s) fora do indice — provedor remoto`,
);

let asrUp = false;
try {
  const url = new EgressPolicy().assert('asr', config.asr.url);
  const response = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'error' });
  asrUp = response.status < 500;
  await response.body?.cancel();
} catch {
  asrUp = false;
}
check('whisper-server respondendo', asrUp, `${config.asr.url}${asrUp ? '' : ' (sobe sozinho no start)'}`);

const failures = checks.filter((entry) => !entry.ok && entry.name !== 'whisper-server respondendo');
for (const entry of checks) {
  process.stdout.write(`${entry.ok ? 'ok  ' : 'FALTA'} ${entry.name} — ${entry.detail}\n`);
}
process.stdout.write(`\ncopiloto: ${config.copilot.provider}:${resolvedModel()} · effort ${config.copilot.effort}${config.copilot.fast ? ' · fast mode' : ''}\n`);
process.exit(failures.length === 0 ? 0 : 1);
