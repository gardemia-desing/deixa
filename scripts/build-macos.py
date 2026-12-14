#!/usr/bin/env python3
"""Build a closed macOS bundle from explicit, already reviewed local inputs."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess


ROOT = Path(__file__).resolve().parent.parent


def run(*args):
    return subprocess.check_output([str(a) for a in args], text=True, stderr=subprocess.STDOUT)


def digest(path):
    value = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(chunk)
    return value.hexdigest()


def dependencies(path):
    return [line.strip().split(' (compatibility')[0] for line in run('otool', '-L', path).splitlines()[1:]]


def rpaths(path):
    return re.findall(r'cmd LC_RPATH\s+cmdsize \d+\s+path (.*?) \(offset', run('otool', '-l', path))


def system(path):
    return path.startswith(('/usr/lib/', '/System/Library/'))


def resolve_dependency(name, owner):
    if name.startswith('@loader_path/'):
        return (owner.parent / name.removeprefix('@loader_path/')).resolve(strict=True)
    if name.startswith('@rpath/'):
        suffix = name.removeprefix('@rpath/')
        for base in rpaths(owner) + [str(owner.parent), str(owner.parent.parent / 'lib')]:
            base = base.replace('@loader_path', str(owner.parent)).replace('@executable_path', str(owner.parent))
            candidate = Path(base) / suffix
            if candidate.is_file():
                return candidate.resolve()
        raise RuntimeError('Unresolved runtime library: ' + suffix)
    if not name.startswith('/'):
        raise RuntimeError('Unsupported dependency: ' + name)
    return Path(name).resolve(strict=True)


def closure(roots):
    edges, pending = {}, list(roots)
    while pending:
        source = pending.pop().resolve()
        if source in edges:
            continue
        linked = {}
        for name in dependencies(source):
            if system(name):
                continue
            target = resolve_dependency(name, source)
            if target == source:  # LC_ID_DYLIB appears in otool -L
                continue
            linked[name] = target
            pending.append(target)
        edges[source] = linked
    return edges


def copy_runtime(whisper, contents):
    (contents / 'Frameworks').mkdir(parents=True, exist_ok=True)
    edges = closure([whisper])
    destinations = {}
    for source in edges:
        dest = contents / ('Helpers/whisper-server' if source == whisper else 'Frameworks/' + source.name)
        if dest in destinations.values():
            raise RuntimeError('Library name collision')
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, dest)
        dest.chmod(0o755)
        destinations[source] = dest
    for source, linked in edges.items():
        dest = destinations[source]
        run('codesign', '--remove-signature', dest)
        for old, target in linked.items():
            relative = os.path.relpath(destinations[target], dest.parent)
            run('install_name_tool', '-change', old, '@loader_path/' + relative, dest)
        if dest.parent.name == 'Frameworks' and dest.suffix == '.dylib':
            run('install_name_tool', '-id', '@rpath/' + dest.name, dest)
        for old in rpaths(source):
            if old.startswith('/opt/'):
                run('install_name_tool', '-delete_rpath', old, dest)
        if any(not system(x) and not x.startswith(('@loader_path/', '@rpath/')) for x in dependencies(dest)):
            raise RuntimeError('External dependency remains')
    return destinations


def licenses(contents, args):
    target = contents / 'Resources/licenses'
    target.mkdir(parents=True)
    sources = {
        'Node.txt': args.node_license,
        'whisper.cpp.txt': args.whisper_source / 'LICENSE',
        'ggml.txt': args.whisper_source / 'LICENSE',
        'cpp-httplib.txt': ROOT / 'licenses/cpp-httplib.txt',
        'nlohmann-json.txt': ROOT / 'licenses/nlohmann-json.txt',
        'Whisper-model.txt': ROOT / 'models/WHISPER-LICENSE.txt',
    }
    for name, source in sources.items():
        if not source.is_file():
            raise RuntimeError('Missing license: ' + name)
        shutil.copy2(source, target / name)
    lock = json.loads((ROOT / 'package-lock.json').read_text())
    for name in lock['packages']:
        if not name:
            continue
        source = ROOT / name
        notices = [p for p in source.iterdir() if p.is_file() and p.name.upper().startswith(('LICENSE', 'COPYING', 'NOTICE'))]
        if not notices:
            raise RuntimeError('Missing npm license: ' + name)
        for notice in notices:
            shutil.copy2(notice, target / (name.replace('/', '_') + '-' + notice.name))


def sign(path, identity, entitlements=None):
    args = ['codesign', '--force', '--sign', identity, '--options', 'runtime']
    if identity != '-':
        args.append('--timestamp')
    if entitlements:
        args += ['--entitlements', str(entitlements)]
    run(*args, path)


def compile_helpers(contents):
    helpers = contents / 'Helpers'
    helpers.mkdir(exist_ok=True)
    for output, source, library in [
        ('meetly-capture', 'capture/MeetlyCapture.swift', True),
        ('meetly-call-probe', 'macos/CallProbe.swift', False),
        ('meetly-extract', 'macos/ExtractTool.swift', False),
    ]:
        cmd = ['xcrun', 'swiftc', '-O', '-target', 'arm64-apple-macos15.0']
        if library:
            cmd += ['-parse-as-library']
        run(*cmd, ROOT / source, '-o', helpers / output)
    (contents / 'MacOS').mkdir()
    executable = plistlib.loads((ROOT / 'macos/Info.plist').read_bytes())['CFBundleExecutable']
    run('xcrun', 'swiftc', '-O', '-target', 'arm64-apple-macos15.0', '-parse-as-library',
        ROOT / 'macos/MeetlyApp.swift', '-o', contents / 'MacOS' / executable)


def quantized_model(args, metadata):
    """Confere licenca e sha256 do turbo fp16 e gera o q8_0 do bundle (0.2.10), conferido contra bundledVariant."""
    if metadata.get('license') != 'MIT' or not metadata.get('licenseEvidenceUrls'):
        raise RuntimeError('Model redistribution license not verified')
    if digest(args.model) != metadata['sha256']:
        raise RuntimeError('Model checksum mismatch')
    variant = metadata['bundledVariant']
    if variant['derivedFromSha256'] != metadata['sha256']:
        raise RuntimeError('Model variant does not derive from the verified model')
    quantized = args.output.parent / variant['name']
    if quantized.exists():
        raise RuntimeError('Quantized model already exists; use a new candidate directory')
    quantized.parent.mkdir(parents=True, exist_ok=True)
    run(args.quantize, args.model, quantized, variant['quantization'])
    if quantized.stat().st_size != variant['bytes'] or digest(quantized) != variant['sha256']:
        raise RuntimeError('Quantized model does not match bundledVariant (bytes/sha256)')
    return quantized


def create_bundle(args):
    args.whisper = args.whisper.resolve(strict=True)
    if args.output.exists():
        raise RuntimeError('Output already exists; use a new candidate directory')
    metadata = json.loads((ROOT / 'models/whisper-large-v3-turbo.json').read_text())
    quantized = quantized_model(args, metadata)
    if args.node_receipt:
        node_receipt = json.loads(args.node_receipt.read_text())
        if digest(args.node) != node_receipt['node_sha256'] or digest(args.node_license) != node_receipt['license_sha256']:
            raise RuntimeError('Node input checksum mismatch')
    else:
        node_receipt = {'node_sha256': digest(args.node), 'license_sha256': digest(args.node_license)}
    run('node', ROOT / 'scripts/release-manifest.js', '--check')
    contents = args.output / 'Contents'
    app = contents / 'Resources/app'
    app.mkdir(parents=True)
    for name in ['src', 'web', 'node_modules']:
        shutil.copytree(ROOT / name, app / name, symlinks=False)
    shutil.copy2(ROOT / 'package.json', app / 'package.json')
    models = contents / 'Resources/models'
    models.mkdir()
    shutil.copy2(quantized, models / quantized.name)
    shutil.copy2(ROOT / 'macos/Info.plist', contents / 'Info.plist')
    shutil.copy2(ROOT / 'macos/AppIcon.icns', contents / 'Resources/AppIcon.icns')  # CFBundleIconFile=AppIcon
    native = copy_runtime(args.whisper, contents)
    compile_helpers(contents)
    shutil.copy2(args.node, contents / 'Helpers/node')
    licenses(contents, args)
    work = args.output.parent
    jit = work / 'node-entitlements.plist'
    jit.write_bytes(plistlib.dumps({'com.apple.security.cs.allow-jit': True}))
    audio = work / 'audio-entitlements.plist'
    audio.write_bytes(plistlib.dumps({'com.apple.security.device.audio-input': True}))
    for path in list((contents / 'Frameworks').iterdir()) + list((contents / 'Helpers').iterdir()):
        entitlement = jit if path.name == 'node' else (audio if path.name == 'meetly-capture' else None)
        sign(path, args.identity, entitlement)
    sources = [{'name': s.name, 'original_sha256': digest(s), 'bundled': str(p.relative_to(contents))} for s, p in native.items()]
    if args.whisper_receipt:
        whisper_receipt = json.loads(args.whisper_receipt.read_text())
        whisper_meta = {key: whisper_receipt[key] for key in ['tag', 'commit', 'source', 'sha256', 'CMAKE_OSX_DEPLOYMENT_TARGET', 'BUILD_SHARED_LIBS', 'GGML_NATIVE', 'GGML_OPENMP', 'GGML_BACKEND_DL', 'GGML_METAL_EMBED_LIBRARY'] if key in whisper_receipt}
    else:
        whisper_meta = {'binary_sha256': digest(args.whisper)}
    release = json.loads((ROOT / 'release.json').read_text())
    source_manifest = {'product': release.get('product', 'Deixa'), 'version': release['version'], 'build': release['build'], 'node_source': node_receipt,
                       'whisper_source': whisper_meta,
                       'native_inputs': sources, 'model': {**metadata, 'bundled': True}, 'capture_default': False,
                       'automatic_ai_default': False, 'private_data_bundled': False}
    (contents / 'Resources/BUILD-MANIFEST.json').write_text(json.dumps(source_manifest, indent=2) + '\n')
    validate_deployment(contents, '15.0')
    sign(args.output, args.identity, audio)
    run('codesign', '--verify', '--deep', '--strict', args.output)
    print(json.dumps({'app': str(args.output), 'native_files': len(native), 'signed': args.identity != '-',
                      'notarized': False, 'distribution_ready': False}))


def validate_deployment(contents, maximum):
    limit = tuple(map(int, (maximum + '.0.0').split('.')[:3]))
    for folder in ['Helpers', 'Frameworks', 'MacOS']:
        for path in (contents / folder).iterdir():
            output = run('otool', '-l', path)
            match = re.search(r'cmd LC_BUILD_VERSION\s+cmdsize \d+\s+platform \S+\s+minos (\S+)', output)
            if not match or tuple(map(int, (match.group(1) + '.0.0').split('.')[:3])) > limit:
                raise RuntimeError('Minimum macOS exceeds declared target: ' + path.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', type=Path, required=True)
    parser.add_argument('--node-license', type=Path, required=True)
    parser.add_argument('--whisper', type=Path, required=True)
    parser.add_argument('--model', type=Path, required=True)
    parser.add_argument('--quantize', type=Path, default=Path('/opt/homebrew/bin/whisper-quantize'))
    parser.add_argument('--whisper-source', type=Path, required=True)
    parser.add_argument('--node-receipt', type=Path, default=None)
    parser.add_argument('--whisper-receipt', type=Path, default=None)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--identity', required=True, help='Existing Developer ID identity; - is local-only')
    create_bundle(parser.parse_args())


if __name__ == '__main__':
    main()
