#!/usr/bin/env python3
"""Compile the shipped NIP-49 backup source on this host and compare it with independent implementations."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
CORE = ROOT / 'modules/signer-core'
SECP = CORE / 'vendor/secp256k1'
MONOCYPHER = CORE / 'vendor/monocypher'
compile_pin = json.loads((CORE / 'vendor/secp256k1-manifest.json').read_text())['compile']
flags = [os.environ.get('CC', 'clang' if sys.platform == 'darwin' else 'cc'), '-std=c99', '-O2', '-Wall', '-Wextra', '-Werror', '-Wno-unused-function',
         '-fsanitize=address,undefined', '-fno-omit-frame-pointer', '-I' + str(CORE / 'shared/include'),
         '-I' + str(SECP / 'include'), '-I' + str(SECP / 'src'), '-I' + str(MONOCYPHER / 'src')]
flags += ['-D' + definition for definition in compile_pin['definitions']]
backup = CORE / 'shared/hypergolic_nip49.c'
sources = [backup, CORE / 'shared/hypergolic_signer.c', CORE / 'shared/hypergolic_nip44.c',
           MONOCYPHER / 'src/monocypher.c', HERE / 'backup_test.c'] + [SECP / name for name in compile_pin['sources']]
with tempfile.TemporaryDirectory(prefix='hypergolic-encrypted-backup-') as temporary:
    def compile_source(item):
        index, source = item
        obj = str(Path(temporary) / f'{index}.o')
        extra = ['-Dmalloc=backup_test_malloc', '-Dfree=backup_test_free', '-DHYPERGOLIC_NIP49_TEST=1',
                 '-include', 'stdlib.h'] if source == backup else []
        subprocess.run(flags + extra + ['-c', str(source), '-o', obj], check=True)
        return obj

    with ThreadPoolExecutor(4) as pool:
        objects = list(pool.map(compile_source, enumerate(sources)))
    program = str(Path(temporary) / 'backup-test')
    subprocess.run(flags + objects + ['-o', program], check=True)
    own = int(subprocess.run([program, 'check'], check=True, capture_output=True, text=True).stdout)
    compared = int(subprocess.run(['node', str(HERE / 'independent.mjs'), program], cwd=ROOT, check=True,
                                  capture_output=True, text=True).stdout)
print(json.dumps({'status': 'passed', 'assertions': own, 'independentComparisons': compared}))
