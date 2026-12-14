import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyUtterance } from '../src/classifier.js';

test('classifyUtterance distingue objecao, pergunta, afirmacao e logistica', () => {
  assert.equal(classifyUtterance('Isso esta acima do budget e pode travar o trimestre').kind, 'objection');
  assert.equal(classifyUtterance('Qual o prazo de implantacao da primeira fase?').kind, 'question');
  assert.equal(classifyUtterance('Hoje a gente controla numa planilha e tivemos 40 chamados').kind, 'claim');
  assert.equal(classifyUtterance('Bom dia pessoal, estao me ouvindo bem').kind, 'none');
});
