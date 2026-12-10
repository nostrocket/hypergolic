"""Check a locked Hypergolic development app on emulator-5554 at normal and maximum text size.

Enable workspace lock and select Lock now before running. No credential is required.
"""

import os
import re
import subprocess
import time
import xml.etree.ElementTree as ET


def shell(*args):
    adb = os.environ.get("ADB", "adb")
    return subprocess.check_output([adb, "-s", "emulator-5554", "shell", *args], text=True).strip()


def controls():
    temporary = shell("mktemp", "/data/local/tmp/hg-lock-layout.XXXXXX")
    try:
        shell("uiautomator", "dump", temporary)
        xml = shell("cat", temporary)
    finally:
        shell("rm", "-f", temporary)
    nodes = list(ET.fromstring(xml).iter("node"))
    visible = [node for node in nodes if node.get("text") or node.get("content-desc")]
    assert [node.get("text") for node in visible] == ["LOCKED", "Unlock Hypergolic"], "Unexpected lock controls"
    heading, action = visible
    assert action.get("clickable") == "true" and action.get("class") == "android.widget.Button"
    assert all(node.get("package") == "org.nostrocket.hypergolic.dev" for node in visible)
    return [tuple(map(int, re.findall(r"-?\d+", node.get("bounds")))) for node in (nodes[0], heading, action)]


def check_layout():
    (left, top, right, bottom), title, button = controls()
    width, height = right - left, bottom - top
    center = lambda rect: ((rect[1] + rect[3]) / 2 - top) / height
    assert 0.74 <= (button[2] - button[0]) / width <= 0.82
    assert left <= button[0] < button[2] <= right
    assert top <= title[1] < title[3] < button[1] < button[3] <= bottom
    assert abs(center(title) - (0.30 if width > height else 0.40)) < 0.035
    assert abs(center(button) - 0.87) < 0.06
    return title[3] - title[1]


if __name__ == "__main__":
    check_layout()
    old_mode = shell("cmd", "uimode", "night").split()[-1]
    old_scale = shell("settings", "get", "system", "font_scale")
    if old_mode not in ("yes", "no", "auto"):
        raise SystemExit("Select Light, Dark or Automatic on the disposable emulator first.")
    try:
        for night in ("no", "yes"):
            shell("cmd", "uimode", "night", night)
            heights = []
            for scale in ("1.0", "2.0"):
                shell("settings", "put", "system", "font_scale", scale)
                # Font changes can recreate the host activity before its secure dialog reattaches.
                for attempt in range(3):
                    try:
                        heights.append(check_layout())
                        break
                    except (AssertionError, ValueError, subprocess.CalledProcessError):
                        if attempt == 2:
                            raise
                        time.sleep(1)
            assert heights[1] > heights[0], "The lock heading did not follow Android's font size"
    finally:
        shell("cmd", "uimode", "night", old_mode)
        if old_scale == "null":
            shell("settings", "delete", "system", "font_scale")
        else:
            shell("settings", "put", "system", "font_scale", old_scale)
    print("Both lock themes, font sizes, native control roles and bounds passed.")
