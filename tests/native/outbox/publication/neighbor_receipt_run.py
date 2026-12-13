#!/usr/bin/env python3
"""Exercise actual iOS Outbox receipts and publication notices against a controlled Nearby peer."""
import argparse
import json
from pathlib import Path
import platform
import subprocess

from run import HERE, IOS, I_NAMES, ROOT, sha


MODES = (
    "approved-live",
    "approval-revoked-and-regranted",
    "route-revoked-and-regranted",
    "revoked-before-handoff",
    "peer-ack-unavailable",
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--simulator", help="UUID of an already booted disposable iOS Simulator")
    parser.add_argument("--device-set", type=Path, help="Custom device set for the disposable Simulator")
    args = parser.parse_args()
    if args.device_set and not args.simulator:
        parser.error("--device-set requires --simulator")
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    sources = [*(IOS / name for name in I_NAMES), IOS / "NeighborLinks.swift",
               HERE / "OwnerProofSupport.swift", HERE / "NeighborReceiptPeer.swift", HERE / "NeighborReceiptProof.swift"]
    inputs = [*sources, Path(__file__), HERE / "run.py", HERE / "fixtures.json"]
    def stamp():
        return {str(path.relative_to(ROOT)): sha(path) for path in inputs}
    swift = ["xcrun"]
    command = []
    runtime = "macOS"
    if args.simulator:
        swift += ["--sdk", "iphonesimulator"]
        command = ["xcrun", "simctl"]
        if args.device_set:
            command += ["--set", str(args.device_set.resolve())]
        command += ["spawn", args.simulator]
        runtime = "iOS Simulator"
    swift += ["swiftc", "-swift-version", "6", "-warnings-as-errors", "-parse-as-library"]
    if args.simulator:
        swift += ["-target", f"{platform.machine()}-apple-ios18.0-simulator"]
    receipt = {"status": "failed", "scope": __doc__, "platform": runtime, "sources": stamp(), "runs": {}}
    try:
        proof = output / "neighbor-receipt-proof"
        with (output / "compile.log").open("w") as log:
            subprocess.run([*swift, "-module-cache-path", str(output / "modules"),
                            *map(str, sources), "-o", str(proof)], check=True, stdout=log, stderr=subprocess.STDOUT, timeout=180)
        for mode in MODES:
            log_path = output / (mode + ".log")
            with log_path.open("w") as log:
                result = subprocess.run([*command, str(proof), str(HERE / "fixtures.json"), mode],
                                        stdout=log, stderr=subprocess.STDOUT, timeout=20)
            observed = log_path.read_text()
            receipt["runs"][mode] = json.loads(observed) if observed.startswith("{") else {
                "status": "failed", "log": str(log_path)}
            if result.returncode != 0:
                receipt["runs"][mode]["status"] = "failed"
            print(receipt["runs"][mode]["status"].upper(), mode, flush=True)
        assert receipt["sources"] == stamp(), "Native input changed during the proof"
        assert all(run["status"] == "passed" for run in receipt["runs"].values()), "Nearby receipt proof failed"
        receipt["status"] = "passed"
    finally:
        (output / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")


if __name__ == "__main__":
    main()
