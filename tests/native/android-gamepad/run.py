"""Exercise AndroidPad's compiled release mapper with real InputDevice and MotionEvent APIs."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[3]
NAME = "HypergolicTestController"
PACKAGE = Path("org/nostrocket/hypergolic/host")


def register():
    axes = [0, 1, 2, 5, 9, 10, 16, 17]  # X/Y, Z/RZ, both triggers, both hats.
    return {"id": 1, "command": "register", "name": NAME, "vid": 1, "pid": 33, "bus": "usb",
            "configuration": [
                {"type": "UI_SET_EVBIT", "data": [1, 3]},
                {"type": "UI_SET_KEYBIT", "data": [304, 305, 307, 308, *range(310, 319)]},
                {"type": "UI_SET_ABSBIT", "data": axes}],
            "abs_info": [{"code": key, "info": {
                "minimum": 0 if key in (9, 10) else -1, "maximum": 255 if key in (9, 10) else 1,
                "value": 0, "flat": 0, "fuzz": 0, "resolution": 0}} for key in axes]}


def run(*args, **kwargs):
    return subprocess.run(args, check=True, text=True, **kwargs)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--kotlin-stdlib", required=True, type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"emulator-\d+", args.serial):
        parser.error("Supply a running Android emulator serial.")
    sdk = Path(os.environ["ANDROID_HOME"])
    adb = [sdk / "platform-tools/adb", "-s", args.serial]
    jar = sdk / "platforms/android-36/android.jar"
    module = ROOT / "modules/napplet-host/android"
    classes = module / "build/tmp/kotlin-classes/release"
    pad = classes / PACKAGE / "AndroidPad.class"
    source = module / "src/main/java" / PACKAGE / "AndroidPad.kt"
    if not pad.exists() or pad.stat().st_mtime_ns < source.stat().st_mtime_ns:
        raise RuntimeError("Compile :hypergolic-napplet-host:compileReleaseKotlin first.")
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        run(Path(os.environ["JAVA_HOME"]) / "bin/javac", "--release", "8", "-cp",
            os.pathsep.join(map(str, [jar, classes])), "-d", work, Path(__file__).with_name("AndroidPadProof.java"))
        run(sdk / "build-tools/37.0.0/d8", "--min-api", "26", "--lib", jar, "--output", work,
            work / PACKAGE / "AndroidPadProof.class", args.kotlin_stdlib,
            *sorted((classes / PACKAGE).glob("AndroidPad*.class")))
        remote = "/data/local/tmp/gamepad-" + uuid.uuid4().hex + ".dex"
        run(*adb, "push", work / "classes.dex", remote)
        try:
            run(*adb, "shell", "chmod", "444", remote)
            with subprocess.Popen([*adb, "shell", "uinput", "-"], stdin=subprocess.PIPE, text=True) as device:
                try:
                    device.stdin.write(json.dumps(register()) + "\n")
                    device.stdin.flush()
                    deadline = time.monotonic() + 20
                    while NAME not in run(*adb, "shell", "dumpsys", "input", capture_output=True).stdout:
                        if time.monotonic() >= deadline or device.poll() is not None:
                            raise RuntimeError("Android did not register the test controller.")
                        time.sleep(0.2)
                    run(*adb, "shell", "CLASSPATH=" + remote, "app_process", "/system/bin",
                        "org.nostrocket.hypergolic.host.AndroidPadProof", NAME, timeout=30)
                finally:
                    device.stdin.close()
        finally:
            run(*adb, "shell", "rm", "-f", remote)


if __name__ == "__main__":
    main()
