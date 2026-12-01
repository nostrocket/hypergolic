"""Verify the FIPS feature and attributable inputs in an ARM64 app artifact."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import plistlib
import subprocess
import zipfile


ROOT = Path(__file__).resolve().parent
C_ENTRYPOINTS = ("start", "stop", "poll", "seen", "opened", "dial_failed", "closed",
                 "received", "next_send", "take_stream")
ROOM_ENTRYPOINTS = ("room_join", "room_send", "room_status", "room_leave", "room_meta", "room_next")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def inspect_notices(payload, target):
    with zipfile.ZipFile(BytesIO(payload)) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        require(manifest["target"] == target, "Wrong FIPS notice target")
        require(manifest["lockSha256"] == sha256((ROOT / "Cargo.lock").read_bytes()).hexdigest(),
                "Notices do not match the pinned dependencies")
        version = (ROOT / "rust-version").read_text().strip()
        require("release: " + version in manifest["compiler"].splitlines(),
                "Unexpected Rust release in notices")
        packages = manifest["packages"]
        names = {item["name"] for item in packages}
        require({"fips-core", "fips-mesh", "fips-host", "hypergolic-fips", "ring", "secp256k1-sys"} <= names,
                "Missing FIPS component")
        originals = set(manifest["rustLibrary"].values())
        require("COPYRIGHT-library.html" in manifest["rustLibrary"], "Missing Rust attribution")
        for item in packages:
            require(item["originals"], "Missing attribution for " + item["name"])
            originals.update(item["originals"].values())
            if item["name"] in {"ring", "secp256k1-sys"} or item["license"] == "MPL-2.0":
                raw = archive.read(item["includedSource"])
                require(sha256(raw).hexdigest() == item["crateSha256"],
                        "Incomplete source for " + item["name"])
        for entry in originals:
            require(entry == "originals/" + sha256(archive.read(entry)).hexdigest(),
                    "Changed FIPS attribution")


def verify(artifact, myco_room=False):
    if artifact.is_dir():
        target = "aarch64-apple-ios"
        plist = plistlib.loads((artifact / "Info.plist").read_bytes())
        binary = artifact / plist["CFBundleExecutable"]
        symbols = {line.split()[-1] for line in subprocess.check_output(
            ["xcrun", "nm", "-gU", binary], text=True).splitlines() if line.strip()}
        if myco_room:
            require(plist["CFBundleIdentifier"] == "org.nostrocket.hypergolic.dev",
                    "The named-room build requires the development app identity")
        expected = {"_hg_fips_" + name for name in C_ENTRYPOINTS + (ROOM_ENTRYPOINTS if myco_room else ())}
        actual = {symbol for symbol in symbols if symbol.startswith("_hg_fips_")}
        require(actual == expected, "FIPS entry point mismatch: " + ", ".join(sorted(actual ^ expected)))
        archive = artifact / "HypergolicFipsNotices.bundle" / f"fips-notices-{target}.zip"
        payload = archive.read_bytes()
    else:
        require(not myco_room, "The named-room build is available only on iOS")
        target = "aarch64-linux-android"
        with zipfile.ZipFile(artifact) as apk:
            library = apk.read("lib/arm64-v8a/libhypergolic_fips_jni.so")
            for name in C_ENTRYPOINTS:
                first, *rest = name.split("_")
                method = first + "".join(word.title() for word in rest)
                require(("Java_org_nostrocket_hypergolic_host_FipsCore_" + method).encode() +
                        b"\0" in library, "Missing FIPS JNI method " + method)
            payload = apk.read(f"assets/fips-notices-{target}.zip")
    inspect_notices(payload, target)
    print("Verified FIPS native entry points and packaged notices for", target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("artifact", type=Path, help="ARM64 Android APK or iPhone .app")
    parser.add_argument("--myco-room", action="store_true", help="Verify an iOS build with named-room support")
    args = parser.parse_args()
    verify(args.artifact, args.myco_room)
