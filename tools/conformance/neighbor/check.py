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


def android_codec(out, json_jar, kotlin_jar):
    paths = [out, ANDROID / 'build/tmp/kotlin-classes/release', json_jar, kotlin_jar]
    cp = os.pathsep.join(map(str, paths))
    subprocess.run(['javac', '-Xlint:all', '-Werror', '-cp', cp, '-d', out, HERE / 'NeighborControlCodec.java'], check=True)
    return {'name': 'Android', 'command': ['java', '-cp', cp, 'org.nostrocket.hypergolic.host.NeighborControlCodec']}


def ios_codec(out):
    advertisement = out / 'fips-advertisement-proof'
    subprocess.run(['xcrun', 'swiftc', '-swift-version', '6', '-warnings-as-errors', '-parse-as-library',
                    IOS / 'FipsAdvertisement.swift', HERE / 'FipsAdvertisementProof.swift', '-o', advertisement], check=True)
    subprocess.run([advertisement], check=True)
    codec = out / 'neighbor-control-codec'
    subprocess.run(['xcrun', 'swiftc', '-swift-version', '6', '-warnings-as-errors', '-parse-as-library',
                    IOS / 'NeighborBluetoothControl.swift', IOS / 'FipsPsm.swift', HERE / 'NeighborControlCodec.swift', '-o', codec], check=True)
    return {'name': 'iOS', 'command': [str(codec)]}


def replay_wire(out, codecs):
    # The Bluetooth SIG reserves lower values for assigned services. FIPS has no fixed assignment.
    cases = {'': 'invalid', '80': 'invalid', '0000': 'invalid', '7f00': 'invalid',
             '8000': '128', '8500': '133', 'ff00': '255', '0001': 'invalid',
             'ffff': 'invalid', '850001020304': '133', '7f0001020304': 'invalid'}
    for codec in codecs:
        for data, expected in cases.items():
            actual = subprocess.check_output([*codec['command'], 'psm'], input=bytes.fromhex(data)).decode()
            if actual != expected:
                raise ValueError(f"{codec['name']} decoded FIPS PSM {data!r} as {actual}, expected {expected}")
    config = out / 'codecs.json'
    config.write_text(json.dumps(codecs))
    subprocess.run(['node', '--experimental-test-module-mocks', HERE / 'replay-encounter-wire.mts', config],
                   cwd=ROOT, check=True, timeout=120)


def android(out, args):
    # The host-JVM proof needs class files only. Leave both phones' runtime bundles intact.
    subprocess.run(['./gradlew', ':hypergolic-napplet-host:compileReleaseJavaWithJavac',
                    '-x', ':hypergolic-napplet-host:embedHypergolicRuntime',
                    '--offline', '--console=plain', '--quiet'], cwd=ROOT / 'android',
                   env={**os.environ, 'HYPERGOLIC_VARIANT': 'development'}, check=True)
    gradle = Path(os.environ.get('GRADLE_USER_HOME', Path.home() / '.gradle'))
    jars = gradle / 'caches/modules-2/files-2.1'
    json_jar = next((jars / 'org.json/json/20180813').glob('*/*.jar'))
    kotlin_jar = next((jars / 'org.jetbrains.kotlin/kotlin-stdlib/2.1.20').glob('*/*.jar'))
    cp = os.pathsep.join(str(p) for p in [
        out, ANDROID / 'build/tmp/kotlin-classes/release',
        ANDROID / 'build/intermediates/javac/release/compileReleaseJavaWithJavac/classes',
        json_jar, kotlin_jar, next((jars / 'com.google.zxing/core/3.5.3').glob('*/*.jar'))])
    subprocess.run(['javac', '-Xlint:all', '-Werror', '-cp', cp, '-d', out, HERE / 'NeighborProof.java', HERE / 'NeighborInviteCarrierProof.java'], check=True)
    subprocess.run(['java', '-cp', cp, 'org.nostrocket.hypergolic.host.NeighborProof', *args], check=True)
    subprocess.run(['java', '-cp', cp, 'org.nostrocket.hypergolic.host.NeighborInviteCarrierProof'], check=True)
    return android_codec(out, json_jar, kotlin_jar)


def ios(out, args):
    sources = ['NeighborBleApproval', 'NeighborBleHandshake', 'NeighborBleRecovery', 'NativeOutboxPlan', 'NativeCommonPlan',
               'NativeCommonNpub', 'NativeCanonicalJSON', 'NativeAppDataPolicy', 'PublishedRelayWebSocketClientFrames']
    binary = out / 'neighbor-proof'
    subprocess.run(['xcrun', 'swiftc', '-swift-version', '6', '-warnings-as-errors', '-parse-as-library',
                    *[IOS / (name + '.swift') for name in sources], HERE / 'NeighborProof.swift', '-o', binary], check=True)
    subprocess.run([binary, *args], check=True)
    subprocess.run(['python3', '-B', ROOT / 'tests/native/ios-nearby-invite/runner.py'], cwd=ROOT, check=True)
    return ios_codec(out)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--lean', default='lean', help='Lean 4.36.0 executable')
    parser.add_argument('--platform', choices=['android', 'ios', 'both'], default='both')
    parser.add_argument('--models-only', action='store_true', help='verify generated fixtures without native toolchains or package installs')
    parser.add_argument('--wire-only', action='store_true', help='replay checked-in Lean outcomes using the selected native codec')
    parser.add_argument('--json-jar', type=Path, help='host org.json JAR for an already-built Android release')
    options = parser.parse_args()
    if options.wire_only:
        with tempfile.TemporaryDirectory(prefix='hypergolic-neighbor-wire-') as temp:
            out = Path(temp)
            codecs = []
            if options.platform in ('ios', 'both'):
                codecs.append(ios_codec(out))
            if options.platform in ('android', 'both'):
                if not options.json_jar:
                    parser.error('Android --wire-only requires --json-jar')
                inventory = json.loads((ANDROID / 'build/notice-review/selected-artifacts.json').read_text())
                stdlib = next(row['file'] for row in inventory if row['component'].startswith('org.jetbrains.kotlin:kotlin-stdlib:'))
                codecs.append(android_codec(out, options.json_jar, stdlib))
            replay_wire(out, codecs)
        return
    check_fixture([options.lean, '--run', HERE / 'NeighborPairing.lean'], HERE / 'trace.json')
    check_fixture(['node', HERE / 'vectors.mjs'], HERE / 'vectors.json')
    check_fixture([options.lean, '--run', HERE / 'FipsCarrier.lean'], HERE / 'fips-carrier.txt')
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
        codecs = []
        if options.platform in ('ios', 'both'):
            codecs.append(ios(out, args))
        if options.platform in ('android', 'both'):
            codecs.append(android(out, args))
        replay_wire(out, codecs)


if __name__ == '__main__':
    main()
