import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const asset = JSON.parse(readFileSync(new URL('../models/whisper-large-v3-turbo.json', import.meta.url), 'utf8'));

export async function verifyModel(path) {
  if (statSync(path).size !== asset.bytes) throw new Error('Tamanho do modelo não corresponde ao manifesto.');
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  if (digest.digest('hex') !== asset.sha256) throw new Error('Checksum do modelo não corresponde ao manifesto.');
  return { name: asset.name, sha256: asset.sha256, bytes: asset.bytes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await verifyModel(process.argv[2] || join(homedir(), '.cache/whisper', asset.name));
  process.stdout.write('Modelo local corresponde ao manifesto; nenhuma inferência ou download executado.\n');
}
