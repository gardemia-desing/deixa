#!/usr/bin/env python3
"""Notarize Deixa for macOS distribution outside your local machine.

Steps: verify codesign, notarize the app (.zip), staple ticket, build DMG with stapled app,
sign and notarize the DMG, staple the DMG, and verify Gatekeeper on both artifacts.

Required environment variables:
  APPLE_DEVELOPER_ID  e.g. "Developer ID Application: Your Name (TEAMID)"
  ASC_KEY_ID          App Store Connect API Key ID
  ASC_ISSUER_ID       App Store Connect Issuer UUID
  ASC_KEY_PATH        Path to AuthKey_<ID>.p8
Secret values are never printed or written to receipts.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys

IDENTITY = os.environ.get('APPLE_DEVELOPER_ID', '').strip()
CREDENTIALS = ('ASC_KEY_ID', 'ASC_ISSUER_ID', 'ASC_KEY_PATH', 'APPLE_DEVELOPER_ID')


def run(*args, check=True):
    result = subprocess.run([str(a) for a in args], text=True, capture_output=True)
    if check and result.returncode != 0:
        raise RuntimeError(f'{args[0]} {args[1] if len(args) > 1 else ""} falhou ({result.returncode}): {result.stderr.strip()[-600:]}')
    return result


def digest(path):
    value = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(chunk)
    return value.hexdigest()


def credentials():
    missing = [name for name in CREDENTIALS if not os.environ.get(name)]
    if missing:
        raise RuntimeError('Missing required environment variables: ' + ', '.join(missing))
    key = Path(os.path.expanduser(os.environ['ASC_KEY_PATH']))
    if not key.is_file():
        raise RuntimeError('ASC_KEY_PATH nao aponta para um arquivo')
    return ['--key', str(key), '--key-id', os.environ['ASC_KEY_ID'], '--issuer', os.environ['ASC_ISSUER_ID']]


def preflight(app):
    run('codesign', '--verify', '--deep', '--strict', app)
    info = run('codesign', '-dvvv', app).stderr
    if 'runtime' not in info or 'Timestamp=' not in info or 'Developer ID Application' not in info:
        raise RuntimeError('App sem hardened runtime, carimbo de tempo ou Developer ID')
    with (app / 'Contents/Info.plist').open('rb') as stream:
        plist = plistlib.load(stream)
    return plist['CFBundleShortVersionString'], plist['CFBundleVersion']


def notarize(artifact, auth, out_dir):
    result = run('xcrun', 'notarytool', 'submit', artifact, *auth, '--wait', '--output-format', 'json', check=False)
    try:
        answer = json.loads(result.stdout)
    except json.JSONDecodeError:
        raise RuntimeError(f'notarytool sem resposta JSON (exit {result.returncode}): {result.stderr.strip()[-400:]}')
    submission = {'artifact': Path(artifact).name, 'sha256': digest(artifact), 'bytes': Path(artifact).stat().st_size,
                  'id': answer.get('id'), 'status': answer.get('status')}
    if answer.get('id'):
        log = run('xcrun', 'notarytool', 'log', answer['id'], *auth, check=False).stdout
        (out_dir / f'notary-log-{Path(artifact).stem}.json').write_text(log)
    if answer.get('status') != 'Accepted':
        raise RuntimeError(f'Notarizacao recusada: {submission}. Veja o log em {out_dir}')
    return submission


def staple(path):
    run('xcrun', 'stapler', 'staple', path)
    run('xcrun', 'stapler', 'validate', path)


def gatekeeper(path, kind):
    args = ['spctl', '-a', '-vv', '--type', kind]
    if kind == 'open':
        args += ['--context', 'context:primary-signature']
    result = run(*args, path, check=False)
    verdict = (result.stdout + result.stderr).strip().replace(str(path), Path(path).name)
    if result.returncode != 0 or 'Notarized Developer ID' not in verdict:
        raise RuntimeError(f'Gatekeeper recusou {Path(path).name}: {verdict}')
    return verdict


def build_dmg(app, version, out_dir):
    stage = out_dir / 'dmg-stage'
    shutil.rmtree(stage, ignore_errors=True)
    stage.mkdir()
    run('ditto', app, stage / app.name)
    (stage / 'Applications').symlink_to('/Applications')
    dmg = out_dir / f'Deixa-{version}-arm64.dmg'
    dmg.unlink(missing_ok=True)
    run('hdiutil', 'create', '-volname', f'Deixa {version}', '-srcfolder', stage, '-ov', '-format', 'UDZO', dmg)
    shutil.rmtree(stage)
    run('codesign', '--sign', IDENTITY, '--timestamp', dmg)
    return dmg


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--app', required=True, type=Path, help='Deixa.app assinado (sera copiado, nao alterado)')
    parser.add_argument('--out-dir', required=True, type=Path)
    args = parser.parse_args()
    auth = credentials()
    args.out_dir.mkdir(parents=True, exist_ok=True)
    version, build = preflight(args.app)
    app = args.out_dir / 'Deixa.app'
    shutil.rmtree(app, ignore_errors=True)
    run('ditto', args.app, app)
    archive = args.out_dir / f'Deixa-{version}-app.zip'
    run('ditto', '-c', '-k', '--keepParent', app, archive)
    receipt = {'version': version, 'build': build, 'app_submission': notarize(archive, auth, args.out_dir)}
    archive.unlink()
    staple(app)
    receipt['app_gatekeeper'] = gatekeeper(app, 'exec')
    dmg = build_dmg(app, version, args.out_dir)
    receipt['dmg_submission'] = notarize(dmg, auth, args.out_dir)
    staple(dmg)
    receipt['dmg_gatekeeper'] = gatekeeper(dmg, 'open')
    receipt['dmg'] = {'name': dmg.name, 'sha256': digest(dmg), 'bytes': dmg.stat().st_size}
    (args.out_dir / f'Deixa-{version}-notarization.json').write_text(json.dumps(receipt, indent=1, ensure_ascii=False))
    print(json.dumps(receipt, indent=1, ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as error:
        print(f'ERRO: {error}', file=sys.stderr)
        sys.exit(1)
