#!/usr/bin/env python3
"""Replay Hypergolic's BLE pairing oracle and known-answer vectors, without a radio."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
ANDROID = ROOT / 'modules/napplet-host/android'
IOS = ROOT / 'modules/napplet-host/ios'


def check_fixture(command, path):
    result = subprocess.check_output(command, cwd=ROOT)
    if result != path.read_bytes():
        raise RuntimeError(f'{path.name} differs from its generator')


def plan_fixture():
    fixture = json.loads((ROOT / 'tests/native/outbox/publication/fixtures.json').read_text())
    snapshot, plan = json.loads(fixture['snapshot']), fixture['plan']
    registration = snapshot['registration']
    registration.update(publisher='a' * 64, appId='test', fixture='published', epoch=1, generation='gen',
                        sessionId='app-session', instanceId='instance', version='b' * 64)
    registration['domains'].append('neighbor')
    address = 'neighborhood://' + 'c' * 64
    request = json.loads(snapshot['request'])
    request['options'] = {'relays': [address], 'toOutbox': False}
    snapshot['request'] = json.dumps(request, ensure_ascii=False)
    plan['event']['destinations'] = [address]
    plan.update(ownSource='skipped', requiredInboxes=[], ancillary=None,
                destinations=[{'relay': address, 'sources': [{'kind': 'explicit'}]}])
    return {'snapshot': json.dumps(snapshot, ensure_ascii=False), 'plan': json.dumps(plan, ensure_ascii=False),
            'event': json.dumps(fixture['primary'], ensure_ascii=False), 'address': address}


def android(out, args):
    # The host-JVM proof needs class files only. Leave both phones' runtime bundles intact.
    subprocess.run(['./gradlew', ':hypergolic-napplet-host:compileReleaseJavaWithJavac',
                    '-x', ':hypergolic-napplet-host:embedHypergolicRuntime',
                    '--offline', '--console=plain', '--quiet'], cwd=ROOT / 'android',
                   env={**os.environ, 'HYPERGOLIC_VARIANT': 'development'}, check=True)
    gradle = Path(os.environ.get('GRADLE_USER_HOME', Path.home() / '.gradle'))
    jars = gradle / 'caches/modules-2/files-2.1'
    cp = os.pathsep.join(str(p) for p in [
        out, ANDROID / 'build/tmp/kotlin-classes/release',
        ANDROID / 'build/intermediates/javac/release/compileReleaseJavaWithJavac/classes',
        next((jars / 'org.json/json/20180813').glob('*/*.jar')),
        next((jars / 'com.google.zxing/core/3.5.3').glob('*/*.jar')),
        next((jars / 'org.jetbrains.kotlin/kotlin-stdlib/2.1.20').glob('*/*.jar'))])
    subprocess.run(['javac', '-Xlint:all', '-Werror', '-cp', cp, '-d', out, HERE / 'NeighborProof.java', HERE / 'NeighborInviteCarrierProof.java'], check=True)
    subprocess.run(['java', '-cp', cp, 'org.nostrocket.hypergolic.host.NeighborProof', *args], check=True)
    subprocess.run(['java', '-cp', cp, 'org.nostrocket.hypergolic.host.NeighborInviteCarrierProof'], check=True)


def ios(out, args):
    sources = ['NeighborBleApproval', 'NeighborBleHandshake', 'NeighborBleRecovery', 'NativeOutboxPlan', 'NativeCommonPlan',
               'NativeCommonNpub', 'NativeCanonicalJSON', 'NativeAppDataPolicy', 'PublishedRelayWebSocketClientFrames']
    binary = out / 'neighbor-proof'
    subprocess.run(['xcrun', 'swiftc', '-swift-version', '6', '-warnings-as-errors', '-parse-as-library',
                    *[IOS / (name + '.swift') for name in sources], HERE / 'NeighborProof.swift', '-o', binary], check=True)
    subprocess.run([binary, *args], check=True)
    subprocess.run(['python3', '-B', ROOT / 'tests/native/ios-nearby-invite/runner.py'], cwd=ROOT, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--lean', default='lean', help='Lean 4.36.0 executable')
    parser.add_argument('--platform', choices=['android', 'ios', 'both'], default='both')
    parser.add_argument('--models-only', action='store_true', help='verify generated fixtures without native toolchains or package installs')
    options = parser.parse_args()
    check_fixture([options.lean, '--run', HERE / 'NeighborPairing.lean'], HERE / 'trace.json')
    check_fixture(['node', HERE / 'vectors.mjs'], HERE / 'vectors.json')
    for model, fixture in [('NeighborIsolation', 'isolation'), ('NeighborPolicy', 'policy'), ('NeighborEncounter', 'encounter')]:
        path = HERE / (fixture + '.json')
        check_fixture([options.lean, '--run', HERE / (model + '.lean')], path)
        if not options.models_only:
            subprocess.run(['node', HERE / ('replay-' + fixture + '.mts')], input=path.read_bytes(), cwd=ROOT, check=True)
    if options.models_only:
        return
    with tempfile.TemporaryDirectory(prefix='hypergolic-neighbor-proof-') as temp:
        out = Path(temp)
        plan = out / 'plan.json'
        plan.write_text(json.dumps(plan_fixture()))
        args = [HERE / 'trace.json', HERE / 'vectors.json', plan]
        if options.platform in ('ios', 'both'):
            ios(out, args)
        if options.platform in ('android', 'both'):
            android(out, args)


if __name__ == '__main__':
    main()
