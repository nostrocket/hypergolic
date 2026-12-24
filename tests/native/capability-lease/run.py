#!/usr/bin/env python3
"""Check request limits, expiry, focus and one-use claims in the Android and iOS lease registries."""
import argparse, os, subprocess, tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
HOST = HERE.parents[2] / 'modules/napplet-host'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--platform', choices=['android', 'ios'], help='run one half; both run by default')
platform = parser.parse_args().platform
with tempfile.TemporaryDirectory(prefix='hg-capability-lease-') as directory:
    out = Path(directory)
    if platform != 'ios':
        source = HOST / 'android/src/main/java/org/nostrocket/hypergolic/host/CapabilityLeaseRegistry.java'
        subprocess.run(['javac', '--release', '11', '-d', out, source, HERE / 'CapabilityLeaseProof.java'], check=True)
        subprocess.run(['java', '-cp', out, 'CapabilityLeaseProof'], check=True)
    if platform != 'android':
        compiler = ['xcrun', 'swiftc'] if os.uname().sysname == 'Darwin' else ['swiftc']
        subprocess.run([*compiler, '-swift-version', '6', '-warnings-as-errors', '-parse-as-library', HOST / 'ios/CapabilityLeaseRegistry.swift',
            HERE / 'CapabilityLeaseProof.swift', '-o', out / 'proof'], check=True)
        subprocess.run([out / 'proof'], check=True)
