"""Use the pinned Rust release, including installations named 'stable'."""
from pathlib import Path
import os
import subprocess
import sys

VERSION = (Path(__file__).resolve().parent / "rust-version").read_text().strip()


def selected():
    # Inspect tools without making rustup fetch a duplicate compiler for a probe.
    env = dict(os.environ, RUSTUP_AUTO_INSTALL="0")
    pinned = subprocess.run(["rustup", "run", VERSION, "cargo", "--version"],
                            capture_output=True, env=env)
    if pinned.returncode == 0:
        return "+" + VERSION
    stable = subprocess.run(["rustup", "run", "stable", "rustc", "--version"],
                            capture_output=True, text=True, env=env)
    if stable.returncode == 0 and stable.stdout.split()[:2] == ["rustc", VERSION]:
        return "+stable"
    raise SystemExit(f"Install Rust {VERSION} with Cargo, rust-docs and the intended target first.")


if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] not in {"cargo", "rustc"}:
        raise SystemExit("Usage: toolchain.py cargo|rustc [arguments...]")
    os.execvp(sys.argv[1], [sys.argv[1], selected(), *sys.argv[2:]])
