/**
 * Sincroniza as fontes do Vault para a base de conhecimento (cópia local normalizada).
 * Uso: node scripts/knowledge-sync.js --config <json> --root <pasta da base> [--dry-run]
 * Não inicia captura de áudio nem usa rede. Saída: relatório em JSON.
 * Exit 0 = sucesso, 1 = alguma fonte com erro, 2 = configuração inválida.
 */
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadSourcesConfig, syncSources } from '../src/knowledge-sync.js';

export function parseArgs(argv) {
  const options = { dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--config') options.config = argv[++index];
    else if (arg === '--root') options.root = argv[++index];
    else return { error: `Argumento desconhecido: ${arg}` };
  }
  if (!options.config || !options.root) return { error: 'Informe --config <json> e --root <pasta da base>.' };
  return { options };
}

export function run(argv, { home = homedir(), out = text => process.stdout.write(text) } = {}) {
  const parsed = parseArgs(argv);
  if (parsed.error) return fail(parsed.error, out);
  const { config, root, dryRun } = { config: resolve(parsed.options.config), root: resolve(parsed.options.root), dryRun: parsed.options.dryRun };
  const loaded = loadSourcesConfig(config, { home, knowledgeRoot: root });
  if (!loaded.enabled) return fail(loaded.error ?? 'Arquivo de fontes não encontrado.', out);
  const report = syncSources(loaded.config, { knowledgeRoot: root, dryRun });
  out(`${JSON.stringify(report, null, 2)}\n`);
  return report.sources.some(source => source.status === 'error') ? 1 : 0;
}

function fail(error, out) {
  out(`${JSON.stringify({ ok: false, error }, null, 2)}\n`);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = run(process.argv.slice(2));
}
