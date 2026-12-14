import assert from 'node:assert/strict';
import test from 'node:test';
import { AttachmentStore, detectAttachmentKind } from '../src/attachments.js';

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('detectAttachmentKind valida magic bytes reais (PNG, PDF, texto) e rejeita binario desconhecido', () => {
  assert.equal(detectAttachmentKind(Buffer.from(PNG_1X1, 'base64'), 'slide.png')?.kind, 'image');
  assert.equal(detectAttachmentKind(Buffer.from('%PDF-1.7\n...'), 'spec.pdf')?.kind, 'pdf');
  assert.equal(detectAttachmentKind(Buffer.from('# Notas\nitem 1\n'), 'notas.md')?.kind, 'text');
  assert.equal(detectAttachmentKind(Buffer.from([0x00, 0x01, 0x02, 0x03]), 'malware.bin'), null);
});

test('AttachmentStore ancora print/arquivo na fala, extrai OCR e redige segredo para contexto remoto', async () => {
  const store = new AttachmentStore({
    extractor: async ({ kind, buffer }) => ({
      text: kind === 'image' ? 'Arquitetura API Gateway\npassword=SuperSecret123!' : buffer.toString('utf8'),
      status: 'ok',
    }),
  });
  const img = await store.add({ name: 'slide-arq.png', dataBase64: PNG_1X1, anchorSegmentId: 'seg-42', note: 'Slide do cliente' });
  assert.equal(img.kind, 'image');
  assert.equal(img.anchorSegmentId, 'seg-42');
  assert.equal(img.hasSecret, true);
  assert.match(img.textPreview, /Arquitetura API Gateway/);

  const remoteCtx = store.contextItems([img.id], { remote: true });
  assert.equal(remoteCtx.length, 1);
  assert.match(remoteCtx[0].text, /Slide do cliente/);
  assert.doesNotMatch(remoteCtx[0].text, /SuperSecret123/);

  assert.equal(store.remove(img.id), true);
  assert.equal(store.list().length, 0);
});
