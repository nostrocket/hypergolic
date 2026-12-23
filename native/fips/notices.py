"""Build attribution for the exact target's resolved Rust input and toolchain."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile

from toolchain import selected

ROOT = Path(__file__).resolve().parent
SUPPLEMENTS = ROOT / "notice-sources"
ORIGINAL = re.compile(r"^(licen[cs]es?|copying|copyright|notices?|unlicense)(?:[._ -]|$)", re.IGNORECASE)
IGNORE_SUFFIX = {".c", ".h", ".rs", ".cc", ".js", ".py", ".sh", ".toml", ".json", ".lock", ".gif", ".png"}
UPSTREAM = {
    "fips-core": ("fips", "https://github.com/jmcorgan/fips", "14e4cfe9fd6c211e1a5288a373e0c61b6d5c9f95"),
    "fips-mesh": ("fips", "https://github.com/jmcorgan/fips", "14e4cfe9fd6c211e1a5288a373e0c61b6d5c9f95"),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def resolved(target, toolchain):
    data = json.loads(subprocess.check_output([
        "cargo", toolchain, "metadata", "--locked", "--format-version", "1",
        "--filter-platform", target, "--manifest-path", ROOT / "Cargo.toml",
    ]))
    packages = {p["id"]: p for p in data["packages"]}
    nodes = {n["id"]: n for n in data["resolve"]["nodes"]}
    pending = [data["resolve"]["root"]]
    seen = set()
    while pending:
        key = pending.pop()
        if key in seen:
            continue
        seen.add(key)
        pending.extend(d["pkg"] for d in nodes[key]["deps"]
                       if any(k["kind"] in (None, "build") for k in d["dep_kinds"]))
    return sorted((packages[k] for k in seen), key=lambda p: (p["name"], p["version"]))


def original_files(package):
    base = Path(package["manifest_path"]).parent
    found = {}
    if package["license_file"]:
        name = Path(package["license_file"])
        found[name.name] = (base / name).read_bytes()
    for path in base.rglob("*"):
        if ".git" in path.parts or not path.is_file() or path.is_symlink() or path.suffix.lower() in IGNORE_SUFFIX:
            continue
        rel = path.relative_to(base)
        if ORIGINAL.match(path.name) or any(p.lower() in {"licenses", "licences"} for p in rel.parts[:-1]):
            content = path.read_bytes()
            if content and b"\x00" not in content:
                found[rel.as_posix()] = content
    return found


def package_notices(package, base, key, by_version, supplements):
    name, version = package["name"], package["version"]
    source = f"https://crates.io/crates/{name}/{version}"
    supplement_url = None
    if name in UPSTREAM:
        directory, repo, commit = UPSTREAM[name]
        source = f"{repo}/tree/{commit}"
        letters = {"workspace/LICENSE": (ROOT / "vendor" / directory / "LICENSE").read_bytes()}
    elif name == "fips-host":
        source = "https://github.com/Origami74/myco/tree/f18b5eacf38776a214cbf3d7779fe2207580cbee/fips-host"
        letters = {"LICENSE": (base / "LICENSE").read_bytes()}
    elif name == "hypergolic-fips":
        source = "https://github.com/nostrocket/hypergolic"
        letters = {"LICENSE": (ROOT.parents[1] / "LICENSE").read_bytes()}
    else:
        letters = original_files(package)
    if not letters and key in supplements:
        supplement = supplements[key]
        supplement_url = supplement["source"]
        expected = supplement["sha256"]
        data = (SUPPLEMENTS / (expected + ".txt")).read_bytes()
        if digest(data) != expected:
            raise ValueError(f"Supplement changed for {key}")
        letters["upstream/LICENSE"] = data
    if not letters and key == "defmt@0.3.101":
        # The facade and implementation are published from one workspace revision.
        other = Path(by_version[("defmt", "1.2.0")]["manifest_path"]).parent
        vcs = ".cargo_vcs_info.json"
        if json.loads((other / vcs).read_text())["git"] != json.loads((base / vcs).read_text())["git"]:
            raise ValueError("defmt workspace revision mismatch")
        letters = {f"workspace/{p.name}":p.read_bytes() for p in other.glob("LICENSE-*")}
    if not letters and key == "tun@0.8.11":
        data = (base / "src" / "lib.rs").read_bytes().split(b"mod error;", 1)[0]
        if b"TERMS AND CONDITIONS" not in data or len(data) > 2048:
            raise ValueError("Unexpected tun source notice")
        letters["src/lib.rs (leading license)"] = data
    if not letters:
        raise ValueError(f"Missing original notice for {key}")
    return source, letters, supplement_url


def create(target, destination):
    rust = selected()
    packages = resolved(target, rust)
    by_version = {(p["name"], p["version"]): p for p in packages}
    supplements = json.loads((SUPPLEMENTS / "sources.json").read_text())
    # Cargo validates the lock prior to metadata. Read only its generated scalar
    # fields here, including on the Python supplied by Xcode.
    checksums = {}
    for block in (ROOT / "Cargo.lock").read_text().split("[[package]]")[1:]:
        fields = dict(re.findall(r'^(name|version|checksum) = "([^"]+)"$', block, re.MULTILINE))
        if "checksum" in fields:
            if not re.fullmatch(r"[0-9a-f]{64}", fields["checksum"]):
                raise ValueError("Invalid Cargo package checksum")
            checksums[fields["name"], fields["version"]] = fields["checksum"]
    files, items = {}, []

    def add(data):
        name = "originals/" + digest(data)
        files[name] = data
        return name

    for package in packages:
        name, version = package["name"], package["version"]
        base = Path(package["manifest_path"]).parent
        key = f"{name}@{version}"
        source, letters, supplement_url = package_notices(package, base, key, by_version, supplements)
        item = {"name": name, "version": version, "license": package["license"],
                "source":source, "originals":{p:add(data) for p,data in sorted(letters.items())}}
        if (name,version) in checksums:
            item["crateSha256"] = checksums[name,version]
        if supplement_url:
            item["supplementSource"] = supplement_url
        # Ring and libsecp256k1 carry additional per-file attributions.
        # Preserve those headers and paths as shipped, and include MPL source.
        if name in {"ring", "secp256k1-sys"} or package["license"] == "MPL-2.0":
            crate = base.parents[2] / "cache" / base.parent.name / f"{name}-{version}.crate"
            raw = crate.read_bytes()
            if digest(raw) != checksums[name,version]:
                raise ValueError(f"Source differs from Cargo.lock for {key}")
            entry = f"sources/{name}-{version}.crate"
            files[entry] = raw
            item["includedSource"] = entry
        items.append(item)

    toolchain = subprocess.check_output(["rustc", rust, "-Vv"],text=True).strip()
    sysroot = Path(subprocess.check_output(["rustc", rust, "--print", "sysroot"],text=True).strip())
    docs = sysroot / "share/doc/rust"
    library = docs / "COPYRIGHT-library.html"
    if not library.is_file():
        raise RuntimeError("Install the rust-docs component for the build toolchain to supply library attribution")
    rust = {"COPYRIGHT-library.html": add(library.read_bytes())}
    rust.update({p.name: add(p.read_bytes()) for p in sorted((docs/"licenses").glob("*.txt"))})
    manifest = {"scope":"Conservative normal and build dependency closure, including Rust library attribution.",
                "target":target, "compiler":toolchain, "lockSha256":digest((ROOT/"Cargo.lock").read_bytes()),
                "rustLibrary":rust, "packages":items}
    files["manifest.json"] = (json.dumps(manifest,ensure_ascii=False,indent=2,sort_keys=True)+"\n").encode()
    destination.parent.mkdir(parents=True,exist_ok=True)
    fd,temp = tempfile.mkstemp(dir=destination.parent)
    os.close(fd)
    try:
        with zipfile.ZipFile(temp,"w") as archive:
            for name,data in sorted(files.items()):
                info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                info.external_attr = 0o644 << 16
                archive.writestr(info,data,compress_type=zipfile.ZIP_DEFLATED)
        os.replace(temp, destination)
    finally:
        Path(temp).unlink(missing_ok=True)
    print(f"{len(items)} Rust inputs recorded for {target} in {destination.name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path, help="Directory for target-specific notice archives")
    parser.add_argument("targets", nargs="+")
    args = parser.parse_args()
    from prepare import prepare
    prepare()
    abis = {"arm64-v8a":"aarch64-linux-android", "armeabi-v7a":"armv7-linux-androideabi",
            "x86":"i686-linux-android", "x86_64":"x86_64-linux-android"}
    for value in args.targets:
        target = abis.get(value, value)
        if not re.fullmatch("[a-zA-Z0-9_-]+", target):
            parser.error("Invalid Rust target")
        create(target, args.destination / f"fips-notices-{target}.zip")
