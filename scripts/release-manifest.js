import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const sha = value => createHash('sha256').update(value).digest('hex');

export function assertPublicContent(path, text) {
  if (/(\/Users\/[a-zA-Z0-9_-]+|Projects\/\.keys\.env|@gmail\.com|BEGIN [A-Z ]*PRIVATE KEY)/i.test(text)) {
    throw new Error(`Referência privada em input público: ${path}`);
  }
}

export async function createReleaseManifest(root) {
  const metadata = JSON.parse(readFileSync(join(root, 'release.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const plist = readFileSync(join(root, 'macos/Info.plist'), 'utf8');
  const value = key => new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plist)?.[1];
  if (pkg.version !== metadata.version || lock.version !== metadata.version || lock.packages[''].version !== metadata.version ||
      value('CFBundleShortVersionString') !== metadata.version || value('CFBundleVersion') !== metadata.build ||
      value('LSMinimumSystemVersion') !== metadata.target.minimumDeclared) throw new Error('Versões/target divergentes.');
  if (metadata.product && [value('CFBundleName'), value('CFBundleDisplayName'), value('CFBundleExecutable')].some(name => name !== metadata.product)) throw new Error('Nome de produto divergente.');
  if (metadata.bundleIdentifier && value('CFBundleIdentifier') !== metadata.bundleIdentifier) throw new Error('Identidade técnica divergente.');
  const files = [];
  function visit(path) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error('Symlink não permitido nos inputs de release.');
    if (stat.isDirectory()) { for (const entry of readdirSync(path)) visit(join(path, entry)); return; }
    const bytes = readFileSync(path);
    assertPublicContent(relative(root, path), bytes.toString('utf8'));
    files.push({ path: relative(root, path), bytes: stat.size, sha256: sha(bytes) });
  }
  for (const name of ['src', 'web', 'capture', 'macos', 'models', 'Makefile', 'scripts/release-manifest.js', 'scripts/verify-model.js', 'scripts/doctor.js', 'scripts/build-macos.py', 'licenses', 'package.json', 'package-lock.json', 'release.json', 'README.md']) visit(join(root, name));
  for (const file of files) {
    if (/(^|\/)(knowledge|reports|build|\.brain|node_modules|\.env)(\/|$|\.)/.test(file.path)) throw new Error('Input privado não permitido.');
  }
  return { ...metadata, distributionReady: false, observedNode: process.versions.node, files: files.sort((a, b) => a.path.localeCompare(b.path)),
    dependencies: Object.entries(lock.packages).filter(([name]) => name).map(([name, info]) => ({
      path: name, version: info.version, integrity: info.integrity ?? null, license: info.license ?? 'not-declared', source: info.resolved ?? null,
    })),
    externalAssets: ['whisper-server', 'whisper model', 'capture/probe helpers'].map(name => ({ name, bundled: false, redistribution: 'F2 verification required' })),
    gates: ['self-contained bundle/signing in F2', 'native/model licensing and trusted-source verification', 'real capture/installer/compatibility matrix'],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(import.meta.dirname, '..');
  const manifest = await createReleaseManifest(root);
  const at = process.argv.indexOf('--output');
  if (at !== -1) writeFileSync(resolve(process.argv[at + 1]), JSON.stringify(manifest, null, 2) + '\n');
  process.stdout.write(`Manifesto ${manifest.version}/${manifest.build}: ${manifest.files.length} inputs, caminhos privados excluídos e conteúdo próprio conferido; distribuição depende dos gates do artefato.\n`);
}
