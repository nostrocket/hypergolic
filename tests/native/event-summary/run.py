#!/usr/bin/env python3
"""Hold the Android and iOS event summaries to the app's own TypeScript, for every event kind."""
import argparse, os, subprocess, tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SIGNER = HERE.parents[2] / 'modules/signer-core'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--platform', choices=['android', 'ios'], help='run one half; both run by default')
platform = parser.parse_args().platform
with tempfile.TemporaryDirectory(prefix='hg-event-summary-') as directory:
    out = Path(directory)
    vectors = out / 'vectors.tsv'
    subprocess.run(['node', '--experimental-strip-types', HERE / 'vectors.mjs', vectors], check=True)
    if platform != 'ios':
        source = SIGNER / 'android/src/main/java/org/nostrocket/hypergolic/signercore/NativeEventSummary.java'
        subprocess.run(['javac', '--release', '11', '-d', out, source, HERE / 'EventSummaryProof.java'], check=True)
        subprocess.run(['java', '-cp', out, 'org.nostrocket.hypergolic.signercore.EventSummaryProof', vectors], check=True)
    if platform != 'android':
        compiler = ['xcrun', 'swiftc'] if os.uname().sysname == 'Darwin' else ['swiftc']
        subprocess.run([*compiler, SIGNER / 'ios/NativeEventSummary.swift', HERE / 'EventSummaryProof.swift', '-o', out / 'proof'], check=True)
        subprocess.run([out / 'proof', vectors], check=True)
