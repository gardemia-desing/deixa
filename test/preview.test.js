import assert from 'node:assert/strict';
import test from 'node:test';

import { Copilot } from '../src/copilot.js';
import { previewSnippets } from '../src/preview.js';

test('previa traz os dois melhores trechos, sem separador de tabela, mantendo quebra de linha', () => {
  const previa = previewSnippets([
    { source: 'ofertas.md', heading: 'Precos', text: '| Oferta | Preco |\n| --- | --- |\n| A | 10 |' },
    { source: 'b.md', text: 'segundo trecho' },
    { source: 'c.md', text: 'terceiro fora' },
  ]);
  assert.equal(previa.length, 2);
  assert.equal(previa[0].text, '| Oferta | Preco |\n| A | 10 |');
  assert.equal(previa[1].source, 'b.md');
});

test('previa limita linhas e tamanho', () => {
  const texto = Array.from({ length: 20 }, (_, i) => `linha ${i}`).join('\n');
  const [item] = previewSnippets([{ source: 'x.md', text: texto }], { maxLinhas: 3, maxChars: 10 });
  assert.ok(item.text.length <= 11);
  assert.deepEqual(previewSnippets([]), []);
});

test('answer reaproveita a recuperacao da previa e nao busca de novo', async () => {
  const chunk = { source: 'produto.md', text: 'O limite e 12 eventos por segundo.', id: 'c1', revision: 'r1' };
  let buscas = 0;
  const copilot = new Copilot({ kbSnippets: 3, transcriptWindow: 10 },
    { search: () => { buscas += 1; return [chunk]; } },
    { provider: { label: 'fake', stream: async () => ({ text: 'O limite e 12 eventos por segundo. [produto.md]', usage: {} }) } });
  const previa = copilot.retrieve('qual o limite?');
  assert.equal(buscas, 1);
  const result = await copilot.answer({ question: 'qual o limite?', transcript: [], snippets: previa }, () => {});
  assert.equal(buscas, 1);
  assert.deepEqual(result.sources, ['produto.md']);
});
