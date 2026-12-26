#!/usr/bin/env python3
"""Exercise Android Nearby permits, exact Outbox plans and receipts on the JVM without a device or key."""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[4]
ANDROID = ROOT / 'modules/napplet-host/android/src'
PACKAGE = Path('org/nostrocket/hypergolic/host')
HOST = ANDROID / 'main/java' / PACKAGE
PROOF = ANDROID / 'test/kotlin' / PACKAGE / 'NearbySessionSigningProof.kt'
JSON_SHA256 = '518080049ba83181914419d11a25d9bc9833a2d729b6a6e7469fa52851356da8'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tools', type=Path, default=ROOT / '.tools', help='Existing Android toolchain directory')
    parser.add_argument('--json-jar', type=Path, help='Existing org.json:json:20180813 JVM fixture jar')
    args = parser.parse_args()
    tools = args.tools.resolve()
    jdk = tools / 'jdk/Contents/Home/bin'
    cache = tools / 'gradle-home/caches/modules-2/files-2.1'
    sdk = tools / 'android-sdk/platforms/android-37.0/android.jar'

    def jar(coord):
        files = list((cache / coord).glob('*/*.jar'))
        if len(files) != 1:
            raise FileNotFoundError(f'Expected one cached artifact for {coord}')
        return files[0]

    fixture = args.json_jar or jar('org.json/json/20180813')
    if hashlib.sha256(fixture.read_bytes()).hexdigest() != JSON_SHA256:
        raise ValueError('Unexpected org.json JVM fixture')
    compiler = [jar(f'org.jetbrains.kotlin/kotlin-{name}/2.2.21') for name in
                ('compiler-embeddable', 'stdlib', 'script-runtime', 'daemon-embeddable')]
    compiler += [jar('org.jetbrains.kotlin/kotlin-reflect/1.6.10'), jar('org.jetbrains/annotations/23.0.0'),
                 jar('org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm/1.8.1')]
    java = ['UploadJsonBounds', 'NativeApprovalAuthority', 'PublishedRelayWebSocketClientFrames', 'PublishedRelayWssQuery']
    kotlin = ['NearbySessionSigning', 'NeighborRoutes', 'NativeOutboxPlan', 'NativeCanonicalJSON',
              'NativeCommonPlan', 'NativeCommonNpub', 'NativeAppDataPolicy']
    with tempfile.TemporaryDirectory(prefix='hypergolic-android-nearby-signing-') as classes:
        cp = os.pathsep.join(map(str, [classes, fixture, compiler[1], sdk]))
        subprocess.run([jdk / 'javac', '-sourcepath', ANDROID / 'main/java', '-cp', cp, '-d', classes,
                        *(HOST / f'{name}.java' for name in java)], check=True, timeout=120)
        subprocess.run([jdk / 'java', '-cp', os.pathsep.join(map(str, compiler)), 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
                        '-no-stdlib', '-no-reflect', '-jvm-target', '17', '-classpath', cp, '-d', classes,
                        *(HOST / f'{name}.kt' for name in kotlin), PROOF], check=True, timeout=180)
        subprocess.run([jdk / 'java', '-cp', cp, 'org.nostrocket.hypergolic.host.NearbySessionSigningProof'],
                       check=True, timeout=60)


if __name__ == '__main__':
    main()
