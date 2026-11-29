"""Compile the production gamepad reader and verify it with an Apple virtual controller on a booted Simulator."""
import argparse
import json
import platform
import plistlib
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", required=True, help="Explicit booted iOS Simulator UDID")
    device = parser.parse_args().device
    identifier = "org.hypergolic.test.gamepad." + uuid.uuid4().hex
    sdk = subprocess.check_output(["xcrun", "--sdk", "iphonesimulator", "--show-sdk-path"], text=True).strip()
    with tempfile.TemporaryDirectory(prefix="hypergolic-gamepad-") as temp:
        root = Path(temp)
        bundle = root / "GamepadProof.app"
        bundle.mkdir()
        plist = dict(CFBundleIdentifier=identifier, CFBundleExecutable="Proof", CFBundleName="GamepadProof",
                     CFBundlePackageType="APPL", CFBundleVersion="1", CFBundleShortVersionString="1",
                     MinimumOSVersion="18.4", LSRequiresIPhoneOS=True, UILaunchScreen={}, UIDeviceFamily=[1, 2])
        (bundle / "Info.plist").write_bytes(plistlib.dumps(plist))
        subprocess.run(["xcrun", "--sdk", "iphonesimulator", "swiftc", "-swift-version", "6", "-warnings-as-errors",
                        "-target", platform.machine() + "-apple-ios18.4-simulator", "-sdk", sdk, "-module-cache-path",
                        str(root / "modules"), "-parse-as-library", str(HERE / "Proof.swift"),
                        str(REPO / "modules/napplet-host/ios/NativeGamepad.swift"), "-o", str(bundle / "Proof")], check=True)
        sim = ["xcrun", "simctl"]
        subprocess.run(sim + ["install", device, str(bundle)], check=True)
        try:
            subprocess.run(sim + ["launch", device, identifier], check=True)
            container = subprocess.check_output(sim + ["get_app_container", device, identifier, "data"], text=True).strip()
            receipt = Path(container) / "Documents/receipt.json"
            deadline = time.monotonic() + 45
            while not receipt.exists():
                if time.monotonic() >= deadline:
                    raise TimeoutError("Gamepad Simulator proof produced no receipt")
                time.sleep(0.2)
            evidence = json.loads(receipt.read_text())
            print(json.dumps(evidence))
            if evidence["status"] != "passed":
                raise RuntimeError(evidence["reason"])
        finally:
            subprocess.run(sim + ["uninstall", device, identifier], check=True)


if __name__ == "__main__":
    main()
