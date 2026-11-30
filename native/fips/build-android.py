"""Build the opted-in FIPS static library for one Android NDK ABI."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys

from toolchain import selected

root = Path(__file__).resolve().parent
targets = {
    "arm64-v8a": ("aarch64-linux-android", "aarch64-linux-android"),
    "armeabi-v7a": ("armv7-linux-androideabi", "armv7a-linux-androideabi"),
    "x86": ("i686-linux-android", "i686-linux-android"),
    "x86_64": ("x86_64-linux-android", "x86_64-linux-android"),
}

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--abi", required=True, choices=targets)
parser.add_argument("--tool-bin", type=Path, required=True)
parser.add_argument("--api", type=int, required=True)
parser.add_argument("--out", type=Path, required=True)
args = parser.parse_args()
target, platform = targets[args.abi]
cc = args.tool_bin / f"{platform}{args.api}-clang"
cxx = args.tool_bin / f"{platform}{args.api}-clang++"
ar = args.tool_bin / "llvm-ar"
for tool in (cc, cxx, ar):
    if not tool.is_file():
        sys.exit(f"Missing Android NDK tool: {tool}")
subprocess.run([sys.executable, root / "prepare.py"], check=True)
key = target.replace("-", "_")
env = dict(os.environ)
build_dir = Path(env.get("CARGO_TARGET_DIR", root / "target" / "android")).resolve()
env.update({f"CC_{key}": str(cc), f"CXX_{key}": str(cxx), f"AR_{key}": str(ar),
            f"CARGO_TARGET_{key.upper()}_LINKER": str(cc), "CARGO_TARGET_DIR": str(build_dir)})
subprocess.run(["cargo", selected(), "build", "--locked", "--lib", "--release", "--target", target],
               cwd=root, env=env, check=True)
args.out.parent.mkdir(parents=True, exist_ok=True)
shutil.copyfile(build_dir / target / "release" / "libhypergolic_fips.a", args.out)
