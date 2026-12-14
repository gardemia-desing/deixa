import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EgressGuard, findSensitiveMatch, loadSensitiveTerms, redactForRemote } from '../src/egress-guard.js';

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
