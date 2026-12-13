#!/usr/bin/env python3
"""Run the production Upload wire's terminal-response checks against platform code."""
import argparse
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
IOS = ROOT / 'modules/napplet-host/ios'
ANDROID = ROOT / 'modules/napplet-host/android'
PACKAGE = 'org/nostrocket/hypergolic/host'


def run(args):
    subprocess.run(args, cwd=ROOT, check=True, timeout=60)


def android(out, build, json_jar):
    kotlin = build/'tmp/kotlin-classes/release'
    if not (kotlin/PACKAGE/'UploadWire.class').is_file():
        raise FileNotFoundError('Build the Android Release module before running this proof')
    java = [file.parents[len(Path(PACKAGE).parts)] for file in
            (build/'intermediates/javac').rglob('UploadJsonBounds.class')
            if 'compileReleaseJavaWithJavac' in file.parts]
    if len(java)!=1:
        raise FileNotFoundError('Expected one Android Release Java class directory')
    inventory = json.loads((build/'notice-review/selected-artifacts.json').read_text())
    stdlib = [Path(row['file']) for row in inventory
              if row['component'].startswith('org.jetbrains.kotlin:kotlin-stdlib:')]
    if len(stdlib)!=1:
        raise FileNotFoundError('Expected one release Kotlin standard library')
    paths = [out,kotlin,*java,*stdlib,json_jar]
    cp = os.pathsep.join(map(str,paths))
    run(['javac','-Xlint:all','-Werror','-cp',cp,'-d',out,HERE/'NeighborUploadReceiptProof.java'])
    run(['java','-cp',cp,'org.nostrocket.hypergolic.host.NeighborUploadReceiptProof'])


def ios(out, simulator_binary):
    target = []
    binary = out/'neighbor-upload-receipt'
    if simulator_binary is not None:
        sdk = subprocess.check_output(['xcrun','--sdk','iphonesimulator','--show-sdk-path'],text=True).strip()
        target = ['-target','arm64-apple-ios18.4-simulator','-sdk',sdk]
        binary = simulator_binary
    run(['swiftc','-swift-version','6','-warnings-as-errors','-module-cache-path',out/'cache',*target,
         *[IOS/file for file in ('UploadPngProfile.swift','UploadPngMetadata.swift','UploadFileProfile.swift',
                                 'NativeUploadAuthority.swift','UploadWire.swift','PublishedPinnedHTTPS.swift',
                                 'PublishedHTTPResponse.swift','PublicAddressPolicy.swift')],
         HERE/'NeighborUploadReceiptProof.swift','-o',binary])
    if simulator_binary is None:
        run([binary])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--platform',required=True,choices=['android','ios'])
    parser.add_argument('--json-jar',type=Path)
    parser.add_argument('--android-build',type=Path,default=ANDROID/'build')
    parser.add_argument('--simulator-binary',type=Path,help='Compile an arm64 Simulator executable instead of running on macOS')
    args=parser.parse_args()
    if args.platform=='android' and args.json_jar is None:
        parser.error('--json-jar is required for the Android Release proof')
    with TemporaryDirectory(prefix='hypergolic-neighbor-upload-receipt-') as path:
        out=Path(path)
        if args.platform=='android':
            android(out,args.android_build.resolve(),args.json_jar.resolve(strict=True))
        else:
            ios(out,args.simulator_binary.resolve() if args.simulator_binary else None)


if __name__=='__main__':
    main()
