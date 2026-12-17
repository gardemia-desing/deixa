import assert from 'node:assert/strict';
import test from 'node:test';
import { createReleaseManifest, assertPublicContent } from '../scripts/release-manifest.js';

test('manifesto F0 alinha versões e exclui bases pessoais/env/logs/outputs', async () => {
  const manifest = await createReleaseManifest(new URL('..', import.meta.url).pathname);
  assert.equal(manifest.version, '0.3.1');
  assert.equal(manifest.build, '18');
  assert.equal(manifest.distributionReady, false);
  assert.ok(manifest.files.some(file => file.path === 'src/server.js'));
  for (const file of manifest.files) {
    assert.doesNotMatch(file.path, /(^|\/)(knowledge|reports|build|\.brain|node_modules|\.env)(\/|$|\.)/);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
  }
});


test('conteúdo público recusa identificadores privados mesmo em caminho permitido', () => {
  assert.throws(() => assertPublicContent('src/config.js', 'email user@gmail.com interno'), /privad/i);
  assert.throws(() => assertPublicContent('README.md', '/Users/example/Projects'), /privad/i);
  assert.doesNotThrow(() => assertPublicContent('src/config.js', 'Base local escolhida pelo usuário'));
});
