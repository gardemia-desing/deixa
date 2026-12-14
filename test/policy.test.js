import assert from 'node:assert/strict';
import test from 'node:test';
import { config, confidentialAllowed } from '../src/config.js';
import { EgressPolicy } from '../src/policy.js';
import { splitMarkdown } from '../src/kb.js';
import { spawnSync } from 'node:child_process';

test('CLI começa local e sem IA automática, como a sessão nativa', () => {
  assert.equal(config.copilot.provider, 'ollama');
  assert.equal(config.copilot.autoAnswer, false);
  assert.equal(config.insights.enabled, false);
});

test('operação desconhecida e proxy loopback fora dos serviços aprovados falham fechado', () => {
  const policy = new EgressPolicy();
  policy.consent({ confirmed: true, dataClass: 'public' });
  assert.throws(() => policy.assert('unknown', 'http://127.0.0.1:11434/v1'), /permitid/);
  assert.throws(() => policy.assert('llm', 'http://127.0.0.1:9999/v1'), /permitid/);
});

test('chunk zero/negativo não pode iniciar loop infinito', () => {
  for (const size of [0, -1, NaN, Infinity]) {
    const code = `import {splitMarkdown} from './src/kb.js'; import assert from 'node:assert/strict'; assert.throws(()=>splitMarkdown('fixture',${String(size)}),/limite/i);`;
    const result = spawnSync(process.execPath, ['--max-old-space-size=32', '--input-type=module', '-e', code], { timeout: 1000, maxBuffer: 8192 });
    assert.equal(result.status, 0, 'entrada inválida deve terminar no orçamento, por RangeError');
  }
});

test('URL remota com substring loopback não libera conteúdo confidencial', () => {
  const original = { ...config.copilot };
  try {
    config.copilot.provider = 'openai';
    for (const baseUrl of ['https://127.0.0.1.example.invalid/v1', 'https://localhost.example.invalid/v1', 'https://example.invalid/localhost']) {
      config.copilot.baseUrl = baseUrl;
      assert.equal(confidentialAllowed(), false, baseUrl);
    }
  } finally { Object.assign(config.copilot, original); }
});
