#!/usr/bin/env python3
"""Compile the delayed-peer proof against the assembled Android release and run it on a host JVM."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
PACKAGE = 'org/nostrocket/hypergolic/host'
PROOF = 'org.nostrocket.hypergolic.host.NeighborOutboxReceiptProof'


def dependencies(build):
    kotlin = build / 'tmp/kotlin-classes/release'
    owner = kotlin / PACKAGE / 'OutboxPublicationOwner.class'
    if not owner.is_file():
        raise FileNotFoundError(f'Build the Android Release Kotlin classes first: {owner}')
    java = [path.parents[len(Path(PACKAGE).parts)] for path in (build / 'intermediates/javac').rglob('ApprovalLeaseRegistry.class')
            if 'compileReleaseJavaWithJavac' in path.parts]
    if len(java) != 1:
        raise FileNotFoundError('Expected one Android Release Java class directory')
    inventory = json.loads((build / 'notice-review/selected-artifacts.json').read_text())
    stdlib = [Path(row['file']) for row in inventory if row['component'].startswith('org.jetbrains.kotlin:kotlin-stdlib:')]
    if len(stdlib) != 1 or not stdlib[0].is_file():
        raise FileNotFoundError('Expected the Android release Kotlin standard library from the notice inventory')
    return [kotlin, java[0], stdlib[0]]


def run(proof_dir, build, json_jar):
    platform_classes = dependencies(build)
    adapters = HERE / 'android-host'
    stub_files = [adapters / name for name in ['SystemClock.java', 'Handler.java', 'Looper.java']]
    cp = os.pathsep.join(map(str, [proof_dir, *platform_classes, json_jar]))
    subprocess.run(['javac', '-Xlint:all', '-Werror', '-cp', cp, '-d', proof_dir, *stub_files,
                    HERE / 'NeighborOutboxReceiptProof.java'], cwd=ROOT, check=True, timeout=60)
    subprocess.run(['java', '-cp', cp, PROOF, HERE / 'fixtures.json'], cwd=ROOT, check=True, timeout=60)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--json-jar', type=Path, required=True, help='Existing pinned host org.json fixture jar')
    parser.add_argument('--android-build', type=Path, default=ROOT / 'modules/napplet-host/android/build')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='hypergolic-android-neighbor-receipt-') as temp:
        run(Path(temp), args.android_build.resolve(), args.json_jar.resolve(strict=True))


if __name__ == '__main__':
    main()
