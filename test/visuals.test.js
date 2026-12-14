import assert from 'node:assert/strict';
import test from 'node:test';
import { VisualEngine, normalizeVisualSpec, parseMermaidFallback, renderVisualSvg } from '../src/visuals.js';

test('normalizeVisualSpec e renderVisualSvg geram SVG limpo sem XSS para todos os 5 tipos', () => {
  const flow = normalizeVisualSpec({
    kind: 'flowchart',
    title: 'Fluxo <script>alert(1)</script>',
    direction: 'LR',
    nodes: [{ id: 'a', label: 'Entrada & Auth', tone: 'accent' }, { id: 'b', label: 'Motor Local', tone: 'me' }],
    edges: [{ from: 'a', to: 'b', label: 'valido' }],
  });
  const svg = renderVisualSvg(flow, { theme: 'dark' });
  assert.ok(svg.startsWith('<svg '));
  assert.doesNotMatch(svg, /<script>/i);
  assert.match(svg, /&lt;script&gt;/);
  assert.match(svg, /Entrada &amp; Auth/);

  const seq = normalizeVisualSpec({ kind: 'sequence', title: 'API', actors: ['App', 'API'], steps: [{ from: 'App', to: 'API', label: 'POST /ask' }] });
  assert.match(renderVisualSvg(seq, { theme: 'light' }), /POST \/ask/);

  const tbl = normalizeVisualSpec({ kind: 'table', title: 'Comparativo', columns: ['Item', 'Local', 'Remoto'], rows: [['Privacidade', 'Total', 'Publica']], highlightCol: 1 });
  assert.match(renderVisualSvg(tbl), /Privacidade/);

  const mtx = normalizeVisualSpec({ kind: 'matrix', title: 'Prioridade', items: [{ label: 'Radar', quadrant: 0 }] });
  assert.match(renderVisualSvg(mtx), /Radar/);

  const ph = normalizeVisualSpec({ kind: 'phases', title: 'Fases', phases: [{ title: 'F1', subtitle: 'Agora', items: ['Base'] }] });
  assert.match(renderVisualSvg(ph), /Base/);
});

test('parseMermaidFallback converte flowchart e sequenceDiagram para spec estruturada', () => {
  const flow = parseMermaidFallback('```mermaid\nflowchart LR\nA[Usuario] --> B[Deixa]\n```');
  assert.equal(flow.kind, 'flowchart');
  assert.equal(flow.nodes.length, 2);
  assert.equal(flow.edges.length, 1);

  const seq = parseMermaidFallback('sequenceDiagram\nApp->>API: Enviar trecho\nAPI-->>App: Insights');
  assert.equal(seq.kind, 'sequence');
  assert.equal(seq.steps.length, 2);
});

test('VisualEngine gera e refina visual preservando historico em RAM', async () => {
  let step = 0;
  const provider = {
    async complete() {
      step += 1;
      return {
        text: JSON.stringify({
          kind: 'phases',
          title: step === 1 ? 'Plano v1' : 'Plano v2 simplificado',
          phases: [{ title: 'Fase 1', subtitle: 'Hoje', items: ['Captura', 'Radar'] }],
        }),
        engine: 'deepseek',
        usage: { input: 60, output: 30, cacheRead: 40 },
      };
    },
  };
  const engine = new VisualEngine(provider);
  const v1 = await engine.generate({ promptText: 'desenhe as fases', context: { mode: 'reuniao', theme: 'Deixa' } });
  assert.equal(v1.title, 'Plano v1');
  assert.ok(v1.svgDark.startsWith('<svg '));
  assert.ok(v1.svgLight.startsWith('<svg '));

  const v2 = await engine.generate({ promptText: 'simplifica', refineId: v1.id });
  assert.equal(v2.title, 'Plano v2 simplificado');
  assert.equal(engine.list().length, 2);
});
