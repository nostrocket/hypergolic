from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[3]
with tempfile.TemporaryDirectory() as folder:
    proof = Path(folder) / "nearby-carrier-proof"
    subprocess.run(["xcrun", "swiftc", "-swift-version", "6", "-o", proof,
                    root / "modules/napplet-host/ios/NearbyInvitePayload.swift",
                    root / "modules/napplet-host/ios/NeighborBluetoothControl.swift", Path(__file__).with_name("Proof.swift")], check=True)
    subprocess.run([proof], check=True)
