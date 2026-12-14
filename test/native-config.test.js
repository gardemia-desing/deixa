import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeEnvironment } from '../src/native-config.js';

test('a sessão nativa usa transcrição local e inicia sem IA automática', () => {
  const env = nativeEnvironment('/Users/test');
  assert.equal(env.MEETLY_PORT, '5289');
  assert.equal(env.MEETLY_LANGUAGE, 'auto');
  assert.equal(env.MEETLY_VAD_MAX_SEGMENT_MS, '6000');
  assert.equal(env.MEETLY_AUTO_ANSWER, '0');
  assert.equal(env.MEETLY_INSIGHTS, '0');
  assert.equal(env.MEETLY_PROVIDER, 'ollama');
  assert.equal(env.MEETLY_WHISPER_MODEL, '/Users/test/.cache/whisper/ggml-large-v3-turbo.bin');
});


test('o bundle resolve helpers/modelo internos e base externa sem depender do checkout', () => {
  const env = nativeEnvironment('/Users/test', '/Applications/Deixa.app/Contents/Resources');
  assert.equal(env.MEETLY_WHISPER_BIN, '/Applications/Deixa.app/Contents/Helpers/whisper-server');
  assert.equal(env.MEETLY_CAPTURE_BIN, '/Applications/Deixa.app/Contents/Helpers/meetly-capture');
  assert.equal(env.MEETLY_WHISPER_MODEL, '/Applications/Deixa.app/Contents/Resources/models/ggml-large-v3-turbo-q8_0.bin', 'bundle usa o turbo q8_0 (0.2.10)');
  assert.equal(env.MEETLY_KNOWLEDGE_ROOT, '/Users/test/Library/Application Support/Meetly/knowledge');
  assert.equal(env.MEETLY_KNOWLEDGE_SOURCES, '/Users/test/Library/Application Support/Meetly/knowledge-sources.json');
  assert.equal(nativeEnvironment('/Users/test').MEETLY_KNOWLEDGE_SOURCES, undefined, 'fora do bundle o sync fica desligado');
  assert.equal(env.MEETLY_AUTO_ANSWER, '0');
  assert.equal(env.MEETLY_INSIGHTS, '0');
  assert.equal(env.MEETLY_AGENTS_CONFIG, '/Users/test/Library/Application Support/Meetly/agents.json');
  assert.equal(env.MEETLY_AGENTS_ROOT, '/Users/test/Library/Application Support/Meetly/agentes');
  assert.equal(nativeEnvironment('/Users/test').MEETLY_AGENTS_CONFIG, undefined, 'fora do bundle não há override de agentes');
});


test('o processo nativo encerra quando não pertence mais ao launcher declarado', async () => {
  const { spawn } = await import('node:child_process');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = await mkdtemp(join(tmpdir(), 'meetly-parent-'));
  const child = spawn(process.execPath, ['src/native-server.js'], {
    env: { HOME: home, PATH: '/usr/bin:/bin', MEETLY_PARENT_PID: String(process.pid + 1000000) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 2500);
  try {
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    assert.match(output, /captura desligada/);
    assert.equal(code, 0);
  } finally { clearTimeout(timer); child.kill(); await rm(home, { recursive: true, force: true }); }
});

test('0.2.9: app nativo usa gemma4 na pista dedicada', () => {
  const env = nativeEnvironment('/h', '/r/Resources');
  assert.equal(env.MEETLY_MODEL, 'gemma4:12b-it-qat');
  assert.equal(env.MEETLY_LLM_LANE, '1');
  assert.equal(env.MEETLY_LLM_LANE_PARALLEL, '2');
});

test('0.2.11: app nativo poe a transcricao antes da base e usa 4 trechos', () => {
  const env = nativeEnvironment('/h', '/r/Resources');
  assert.equal(env.MEETLY_PROMPT_ORDER, 'transcript');
  assert.equal(env.MEETLY_KB_SNIPPETS, '4');
});

test('0.2.12: app nativo ancora a janela da transcricao (20 a 59 falas, salto de 40)', () => {
  const env = nativeEnvironment('/h', '/r/Resources');
  assert.equal(env.MEETLY_TRANSCRIPT_WINDOW, '20');
  assert.equal(env.MEETLY_TRANSCRIPT_STEP, '40');
});
