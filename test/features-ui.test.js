import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  actionTagLabel, engineButtonView, engineTagLabel, featureView, formatClock,
  isSearchShortcut, matchesSearch, readinessView, selectionChipLabel, toggleSelection,
} from '../web/meeting-ui.js';

const root = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

test('helpers puros 0.3.0: formatClock, readinessView, engineButtonView e tags', () => {
  assert.equal(formatClock(65_000, 0), '+01:05');
  assert.equal(formatClock(1000, null), '');
  assert.equal(readinessView({ level: 'cold' }).label, 'Sem contexto');
  assert.equal(readinessView({ level: 'partial' }).tone, 'partial');
  assert.equal(readinessView({ level: 'ready' }).label, 'Calibrado');

  const localBtn = engineButtonView({ engine: { active: 'local', remoteConfigured: true } });
  assert.equal(localBtn.remote, false);
  assert.equal(localBtn.label, 'Motor: Local');

  const remoteBtn = engineButtonView({ engine: { active: 'deepseek', remoteConfigured: true } });
  assert.equal(remoteBtn.remote, true);
  assert.match(remoteBtn.label, /DeepSeek/);

  assert.equal(engineTagLabel('deepseek'), 'DeepSeek');
  assert.equal(engineTagLabel('local', 'sensitive_term'), 'Local (protegido)');
  assert.equal(engineTagLabel('local', 'remote_error'), 'Local (reserva)');
  assert.equal(actionTagLabel('rebut'), 'Objeção');
  assert.equal(actionTagLabel('answer'), 'Resposta');

  const fv = featureView({ config: { steering: true, mode: 'cliente' } });
  assert.equal(fv.steering, true);
  assert.equal(fv.mode, 'cliente');
});

test('toggleSelection suporta seleção individual e intervalo com Shift+Clique', () => {
  const allIds = ['a', 'b', 'c', 'd'];
  let set = toggleSelection(new Set(), 'a', { allIds });
  assert.deepEqual([...set], ['a']);

  set = toggleSelection(set, 'c', { allIds, lastId: 'a', shiftKey: true });
  assert.deepEqual([...set], ['a', 'b', 'c']);

  set = toggleSelection(set, 'b', { allIds, lastId: 'c', shiftKey: false });
  assert.deepEqual([...set], ['a', 'c']);

  assert.equal(selectionChipLabel({ ids: ['a', 'c'], attachmentIds: ['att-1'] }), '2 falas + 1 anexo');
  assert.equal(selectionChipLabel({ text: 'Latência alta no checkout' }), '"Latência alta no checkout"');
});

test('matchesSearch e isSearchShortcut funcionam com acento e ⌘K', () => {
  assert.equal(matchesSearch('Decisão de arquitetura sobre filas', 'decisao fila'), true);
  assert.equal(matchesSearch('Decisão de arquitetura', 'custo'), false);
  assert.equal(isSearchShortcut({ metaKey: true, key: 'k' }), true);
  assert.equal(isSearchShortcut({ ctrlKey: true, key: 'K' }), true);
  assert.equal(isSearchShortcut({ metaKey: true, shiftKey: true, key: 'k' }), false);
});

test('web/features-ui.js respeita zero innerHTML e acentuação PT-BR correta', () => {
  const src = read('web/features-ui.js');
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML/);
  const proibidas = /\b(transcricao|municao|municoes|voce|voces|ultima|ultimo|reuniao|reunioes|decisoes|analises|cartao|cartoes|conexao|objecoes|acoes|acao|nao|ja|so|tambem|sessao|opcoes|numero|conteudo|configuracao|informacao|atencao|saida|disponivel|possivel|nenhuma\s+fala|pagina|proximo|area)\b/i;
  for (const m of src.matchAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g)) {
    if (/^(\/\*|\/\/)/.test(m[0])) continue;
    const text = m[0].slice(1, -1).replace(/\$\{[^}]*\}/g, ' ');
    assert.doesNotMatch(text, proibidas, `web/features-ui.js: "${text}"`);
  }
});
