import assert from 'node:assert/strict';
import test from 'node:test';
import { EgressPolicy } from '../src/policy.js';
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

test('preset deepseek-flash envia reasoning_effort=none por padrao para baixa latencia', async () => {
  assert.equal(PRESETS['deepseek-flash'].reasoningEffort, 'none');
  const sent = [];
  const fetchImpl = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const previous = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'fixture-only-never-sent';
  try {
    const policy = new EgressPolicy();
    policy.consent({ confirmed: true, dataClass: 'public' });
    const provider = createProvider({ provider: 'deepseek-flash', maxTokens: 200 }, { policy, fetchImpl });
    const res = await provider.complete({ system: 's', user: 'u' });
    assert.equal(res.text, 'ok');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].reasoning_effort, 'none');
    assert.equal(sent[0].model, 'deepseek-flash');
  } finally {
    if (previous === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previous;
  }
});
