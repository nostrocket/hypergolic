"""Materialize and verify the pinned inputs for the native FIPS build."""
import fcntl
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
SOURCES = [
    ("fips", "https://github.com/jmcorgan/fips.git", "14e4cfe9fd6c211e1a5288a373e0c61b6d5c9f95"),
    ("myco", "https://github.com/Origami74/myco.git", "f18b5eacf38776a214cbf3d7779fe2207580cbee"),
]


def git(path, *args, capture=False):
    return subprocess.run(["git", "-C", str(path), *args], check=True, text=True,
                          stdout=subprocess.PIPE if capture else None).stdout


def status(checkout):
    return git(checkout, "status", "--porcelain", "--untracked-files=normal", capture=True)


def verified_stamp(checkout):
    metadata = checkout / ".git"
    stamp_file = metadata / "hypergolic-source"
    if not stamp_file.is_file():
        raise SystemExit(f"Existing directory is not a prepared native input: {checkout}")
    stamp = stamp_file.read_text().strip()
    expected_revision = stamp.split(":", 1)[0]
    if (git(checkout, "rev-parse", "HEAD", capture=True).strip() != expected_revision
            or git(checkout, "write-tree", capture=True) != (metadata / "hypergolic-tree").read_text()
            or status(checkout) != (metadata / "hypergolic-status").read_text()):
        raise SystemExit(f"Local changes in prepared native input: {checkout}")
    return stamp


def materialize(checkout, url, revision, patch, stamp):
    checkout.mkdir()
    git(checkout, "init", "--quiet")
    git(checkout, "fetch", "--quiet", "--depth=1", url, revision)
    git(checkout, "checkout", "--quiet", "--detach", "FETCH_HEAD")
    if git(checkout, "rev-parse", "HEAD", capture=True).strip() != revision:
        raise SystemExit(f"Native source did not resolve to {revision}")
    if patch:
        git(checkout, "apply", "--index", str(patch))
    metadata = checkout / ".git"
    (metadata / "hypergolic-tree").write_text(git(checkout, "write-tree", capture=True))
    (metadata / "hypergolic-status").write_text(status(checkout))
    (metadata / "hypergolic-source").write_text(stamp)


def prepare():
    vendor = ROOT / "vendor"
    vendor.mkdir(exist_ok=True)
    with (vendor / ".prepare.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for name, url, revision in SOURCES:
            checkout = vendor / name
            patch = ROOT / "mobile.patch" if name == "fips" else None
            stamp = revision + (":" + hashlib.sha256(patch.read_bytes()).hexdigest() if patch else "")
            if checkout.exists() and verified_stamp(checkout) == stamp:
                continue
            with tempfile.TemporaryDirectory(dir=vendor) as temporary:
                fresh = Path(temporary) / "source"
                previous = Path(temporary) / "previous"
                source = os.environ.get("HYPERGOLIC_" + name.upper() + "_SOURCE", url)
                materialize(fresh, source, revision, patch, stamp)
                if checkout.exists():
                    checkout.rename(previous)
                try:
                    fresh.rename(checkout)
                except OSError:
                    if previous.exists():
                        previous.rename(checkout)
                    raise


if __name__ == "__main__":
    prepare()
