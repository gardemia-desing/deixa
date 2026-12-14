import assert from 'node:assert/strict';
import test from 'node:test';
import { SteeringEngine, parseSteer, steerSignature } from '../src/steering.js';

test('parseSteer rejeita perguntas genericas e aceita movimentos estruturados validos', () => {
  assert.equal(parseSteer('{"deepen":{"topic":"x","ask":"Pode falar mais sobre isso?"}}'), null);
  const ok = parseSteer(JSON.stringify({
    pulse: 'Discussao travada sem dono definido.',
    deepen: { topic: 'rollback', ask: 'Qual o tempo maximo aceitavel para voltar a versao?', reveals: 'criterio real de corte' },
    open: { topic: 'observabilidade', ask: 'Quem monitora o erro nas primeiras 24h?', why: 'evita apagao silencioso' },
    bridge: { to: 'governanca', line: 'Ja que voce citou o risco de travar, vale definir quem assina o corte.' },
  }));
  assert.equal(ok.pulse, 'Discussao travada sem dono definido.');
  assert.match(ok.deepen.ask, /tempo maximo/);
  assert.match(ok.bridge.line, /risco de travar/);
});

test('SteeringEngine guarda historico, evita retrabalho por assinatura e respeita force', async () => {
  let calls = 0;
  const provider = {
    async complete() {
      calls += 1;
      return {
        text: JSON.stringify({ pulse: `Momento ${calls}`, deepen: { topic: 'api', ask: `Pergunta ${calls} com numero?`, reveals: 'criterio' } }),
        engine: 'deepseek',
        usage: { input: 50, output: 20, cacheRead: 30 },
      };
    },
  };
  const engine = new SteeringEngine({ intervalMs: 60_000 }, provider, () => ({ search: () => [] }));
  const input = { state: { topics: [{ label: 'api' }], decisions: [], openQuestions: [], risks: [] }, context: { mode: 'reuniao', theme: 'API' }, window: [{ speaker: 'eles', text: 'A API precisa escalar', at: 1000 }] };

  const first = await engine.run(input);
  assert.equal(first.pulse, 'Momento 1');
  assert.equal(calls, 1);

  // Sem force e mesma assinatura: nao gasta chamada.
  const skipped = await engine.run(input);
  assert.equal(skipped, null);
  assert.equal(calls, 1);

  // Com force: gera novo e empurra o anterior para o historico.
  const second = await engine.run({ ...input, force: true });
  assert.equal(second.pulse, 'Momento 2');
  assert.equal(engine.state().history.length, 1);
  assert.equal(engine.state().history[0].pulse, 'Momento 1');
  assert.notEqual(steerSignature(input.state, { mode: 'reuniao' }, 1), steerSignature(input.state, { mode: 'cliente' }, 1));
});
