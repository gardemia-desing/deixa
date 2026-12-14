import assert from 'node:assert/strict';
import test from 'node:test';
import { createProvider, PRESETS } from '../src/providers/index.js';

test('presets não restauram provedores/modelos aposentados e remoto exige modelo explícito', async () => {
  assert.equal(PRESETS.kimi, undefined);
  assert.doesNotMatch(PRESETS.ollama.model, /qwen/i);
  assert.throws(() => createProvider({ provider: 'ollama', model: 'qwen3:14b' }), /aposentado/);
  assert.throws(() => createProvider({ provider: 'openai', model: 'fixture', baseUrl: 'http://127.0.0.1:11434/v1' }), /permitido/);
  assert.throws(() => createProvider({ provider: 'ollama', model: 'fixture', baseUrl: 'http://127.0.0.1:9999/v1' }), /permitido/);
  const remote = createProvider({ provider: 'openai', maxTokens: 100 });
  await assert.rejects(remote.complete({ system: 'fixture', user: 'fixture' }), /modelo explícito/);
});
