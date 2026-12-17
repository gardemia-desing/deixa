import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EgressGuard, findSensitiveMatch, isValidCnpj, isValidCpf, loadSensitiveTerms, redactForRemote } from '../src/egress-guard.js';

test('EgressGuard bloqueia qualquer trecho de knowledge/confidencial/ antes da rede', () => {
  const guard = new EgressGuard({ terms: [] });
  const checked = guard.prepare(
    { system: 's', user: 'Pergunta publica sobre arquitetura.' },
    { snippets: [{ source: 'confidencial/vault/conta/nota.md', text: 'conteudo interno' }] },
  );
  assert.equal(checked.allowed, false);
  assert.equal(checked.reason, 'confidential_source');
});

test('EgressGuard bloqueia termo sensivel da blocklist local (sem acento/caixa) e nunca expoe o termo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'deixa-guard-'));
  try {
    const file = join(dir, 'sensitive-guard.txt');
    writeFileSync(file, '# comentario\nProjeto Omega\nConta-Alfa\n');
    const terms = loadSensitiveTerms(file);
    assert.deepEqual(terms, ['Projeto Omega', 'Conta-Alfa']);
    assert.equal(findSensitiveMatch('falamos sobre o projeto ômega ontem', terms), true);
    assert.equal(findSensitiveMatch('reuniao publica sobre postgres', terms), false);
    const guard = new EgressGuard({ sensitiveFile: file });
    const blocked = guard.prepare({ system: 's', user: 'eles: sobre o Projeto Omega, qual o prazo?' });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, 'sensitive_term');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('redactForRemote redige credenciais coladas e senhas faladas preservando texto publico', () => {
  const fakeGh = `${'ghp'}_1234567890abcdef123456`;
  const input = [
    '- eles: a arquitetura usa filas assincronas',
    '- eu: a senha do ambiente e Xk9pQ2mZ7vL',
    `- eu: token=${fakeGh}`,
    '- eles: podemos seguir com o plano',
  ].join('\n');
  const out = redactForRemote(input);
  assert.equal(out.redacted, 2);
  assert.match(out.text, /filas assincronas/);
  assert.match(out.text, /podemos seguir/);
  assert.doesNotMatch(out.text, new RegExp(`Xk9pQ2mZ7vL|${'ghp'}_`));
});

test('redactForRemote redige CPF e CNPJ (formatados e crus validos) sem falso positivo em IDs/timestamps', () => {
  assert.equal(isValidCpf('52998224725'), true);
  assert.equal(isValidCpf('12345678901'), false);
  assert.equal(isValidCnpj('11222333000181'), true);
  assert.equal(isValidCnpj('11222333000180'), false);

  const input = [
    '- eles: o CPF formatado e 123.456.789-00 e o CNPJ e 11.222.333/0001-81',
    '- eu: sem pontos fica 52998224725 e empresa 11222333000181',
    '- eles: protocolo 12345678901 e timestamp 1734440000000 seguem publicos',
  ].join('\n');
  const guard = new EgressGuard({ terms: [] });
  const checked = guard.prepare({ system: 's', user: input });
  assert.equal(checked.allowed, true);
  assert.equal(checked.redacted, 4);
  assert.match(checked.prompt.user, /\[CPF redigido\]/);
  assert.match(checked.prompt.user, /\[CNPJ redigido\]/);
  assert.doesNotMatch(checked.prompt.user, /123\.456\.789-00|11\.222\.333\/0001-81|52998224725|11222333000181/);
  assert.match(checked.prompt.user, /12345678901/);
  assert.match(checked.prompt.user, /1734440000000/);
});

test('sessão local (ollama) envia zero conteúdo para fora de 127.0.0.1 e recusa host externo', async () => {
  const { createProvider } = await import('../src/providers/index.js');
  const seenUrls = [];
  const fakeFetch = async (url) => {
    seenUrls.push(String(url));
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const local = createProvider({ provider: 'ollama', model: 'gemma4:12b-it-qat' }, { fetchImpl: fakeFetch });
  await local.complete({ system: 's', user: 'transcricao privada da reuniao' });
  assert.equal(seenUrls.length, 1);
  assert.match(seenUrls[0], /^http:\/\/127\.0\.0\.1:11434\//);
  assert.throws(() => createProvider({ provider: 'ollama', baseUrl: 'https://api.deepseek.com/v1', model: 'gemma4:12b-it-qat' }), /não permitido/);
});
