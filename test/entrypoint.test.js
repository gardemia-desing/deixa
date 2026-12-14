import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

test('entrypoint real sobe sem credencial/áudio, autentica UI e encerra sem sessão persistida', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'meetly-entry-'));
  const child = spawn(process.execPath, ['src/server.js'], { cwd: new URL('..', import.meta.url),
    env: { HOME: root, PATH: process.env.PATH, MEETLY_PORT: '0', MEETLY_KNOWLEDGE_ROOT: root, MEETLY_WHISPER_AUTOSTART: '0', MEETLY_INSTANCE_ID: 'synthetic-native-fixture' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGTERM');
    await exited;
    rmSync(root, { recursive: true, force: true });
  });
  let text = '';
  const address = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Boot excedeu o orçamento.')), 5000);
    child.stdout.on('data', chunk => { text += chunk; const match = /http:\/\/127\.0\.0\.1:\d+/.exec(text); if (match) { clearTimeout(timeout); resolve(match[0]); } });
    child.on('error', reject);
  });
  assert.equal((await fetch(`${address}/health`)).status, 200);
  assert.equal((await fetch(`${address}/api/transcript`)).status, 401);
  assert.equal((await fetch(address)).status, 401);
  const page = await fetch(address, { headers: { 'x-meetly-instance': 'synthetic-native-fixture' } });
  const cookie = page.headers.get('set-cookie').split(';', 1)[0];
  await page.body.cancel();
  const status = await (await fetch(`${address}/api/status`, { headers: { cookie } })).json();
  assert.equal(status.capturing, false);
  assert.equal(status.config.provider, 'ollama');
  assert.equal(status.privacy.remotePublic, false);
  assert.equal(status.privacy.storage, 'ephemeral');
  assert.equal(status.transcriptEntries, 0);
});
