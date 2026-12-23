#!/usr/bin/env python3
"""Android Approval Lab journey through the one signing review a local key gets.

This driver targets only the isolated identity fixture. It never imports an
identity, approves a request, signs an event, or opens a relay connection.
Every native input is derived from the current UIAutomator hierarchy.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
from identity_driver import source_snapshot
from launch_journey import NOTE, Journey, app_text, dialog_button, find
NPUB = re.compile(r"npub1[023456789acdefghjklmnpqrstuvwxyz]{58}")
APK = re.compile(r"[a-f0-9]{64}")
SOURCE = "Napplet: approval-lab\nPublisher: " + "f" * 64
DESTINATIONS = ("wss://relay.ditto.pub/", "wss://nos.lol/", "wss://relay.damus.io/")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def public_npub(value: str) -> str:
    if not isinstance(value, str) or not NPUB.fullmatch(value):
        raise ValueError("A canonical public selected npub is required")
    return value


def exact_review(nodes: list[dict], npub: str) -> dict[str, str]:
    """What the user must be able to read before deciding. A napplet's own text never counts."""
    expected = {"action": "Publish a note", "identity": npub, "content": NOTE,
                "destinations": "\n".join(DESTINATIONS), "source": SOURCE}
    for field, text in expected.items():
        if app_text(lambda shown, wanted=text: shown == wanted)(nodes) is None:
            raise RuntimeError(f"The signing review does not show the exact {field}")
    return expected


def shows_request(number: int):
    """Approval Lab numbers its requests in the event, which the review shows in full under Show details."""
    tag = f'["test-sequence","{number}"]'
    return app_text(lambda text: tag in "".join(text.split()))


class ApprovalReview:
    scenario = "approval-review"

    def __init__(self, driver):
        self.driver = driver
        self.package = driver.args.package
        self.selected_npub = public_npub(driver.args.selected_npub)
        self.journey = Journey(driver)

    def open_approval_lab(self):
        npub, _seconds = self.journey.launch()
        if npub != self.selected_npub:
            raise RuntimeError("Installed isolated fixture has a different selected public npub")
        self.driver.check("selected-public-identity", {"npub": npub})
        self.journey.open_lab("approval-lab")

    def review(self, number: int):
        """Wait until the review can be approved, then check the exact request it shows."""
        nodes = self.driver.wait(lambda rows: dialog_button(rows, "Approve once") is not None,
                                 "a signing review that can be approved")[1]
        shown = exact_review(nodes, self.selected_npub)
        self.driver.tap(self.journey.reveal(lambda rows: dialog_button(rows, "Show details"), "Show details", "ScrollView"))
        self.journey.reveal(shows_request(number), f"the exact event of request {number}", "ScrollView")
        self.driver.check(f"exact-review-of-request-{number}", shown)

    def nothing_to_review(self):
        nodes = self.driver.nodes()[1]
        if dialog_button(nodes, "Decline") is not None or find(nodes, "approval-resume") is not None:
            raise RuntimeError("A review is still open or waiting")

    def run(self):
        if self.package != "org.nostrocket.hypergolic.identityfixture":
            raise RuntimeError("Requires the isolated identity fixture package")
        self.driver.result["scope"] = "Isolated Android Approval Lab signing review and refusal; no approval, signing, relay or external publication."
        self.driver.result["limitations"] = [
            "Public selected npub, public fixture publisher and public relay destinations only.",
            "UIAutomator and SDK-visible denial are observed on the supplied APK; this is not signing or relay acceptance proof.",
            "The sheet shown before an external signer is not covered.",
            "No physical-device, release-hardening, iOS or Android API 26-29 claim.",
        ]
        journey = self.journey
        self.open_approval_lab()
        journey.press_in_napplet("Send note")
        self.review(1)
        self.driver.capture("01-exact-review")
        journey.choose("Decline")
        journey.expect_refused(1)
        self.driver.check("declined-request-is-refused", {"request": 1})

        journey.press_in_napplet("Send 3 notes")
        self.review(2)
        journey.choose("Decline and pause")
        journey.wait("approval-resume")
        journey.expect_refused(2)
        self.driver.capture("02-paused-queue")
        self.driver.check("decline-and-pause-holds-the-remaining-requests", {"refused": 2, "waiting": 2})
        journey.press("approval-resume")
        for number in (3, 4):
            self.review(number)
            journey.choose("Decline")
        journey.expect_refused(4)
        self.nothing_to_review()
        self.driver.check("resumed-requests-are-refused-in-order", {"refused": [3, 4]})

        journey.press_in_napplet("Send note")
        self.review(5)
        journey.leave_and_return()
        journey.expect_refused(5)
        self.nothing_to_review()
        self.driver.capture("03-left-the-app")
        self.driver.check("leaving-the-app-declines-the-open-review", {"request": 5})
        self.driver.result["finalPid"] = self.driver.adb_run("shell", "pidof", self.package)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--package", default="org.nostrocket.hypergolic.identityfixture")
    parser.add_argument("--activity", default="org.nostrocket.hypergolic.dev.MainActivity")
    parser.add_argument("--adb")
    parser.add_argument("--expected-apk-sha256", required=True)
    parser.add_argument("--selected-npub", required=True)
    parser.add_argument("--node", default=shutil.which("node"))
    parser.add_argument("--timeout", type=float, default=90)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("scenario", choices=(ApprovalReview.scenario,))
    args = parser.parse_args(argv)
    if not APK.fullmatch(args.expected_apk_sha256): parser.error("Exact installed APK SHA-256 required")
    public_npub(args.selected_npub)
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", args.serial): parser.error("Explicit serial required")
    if not re.fullmatch(r"[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+", args.package): parser.error("Explicit package required")
    if not re.fullmatch(r"[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+", args.activity): parser.error("Explicit Activity required")
    if args.output.exists(): parser.error("Evidence output must be a new directory")
    args.source = args.source.resolve(); args.output = args.output.expanduser().resolve()
    spec = importlib.util.spec_from_file_location("hypergolic_native_driver", args.source / "tests/native/driver.py")
    if spec is None or spec.loader is None: parser.error("Selected source lacks native driver")
    base = importlib.util.module_from_spec(spec); sys.path.insert(0, str(args.source / "tests/native"))
    try: spec.loader.exec_module(base)
    finally: sys.path.pop(0)
    active = None; status = 1
    try:
        active = base.Driver(args)
        active.result["sourceBefore"] = source_snapshot(args.source)
        active.result["harnessBefore"] = {name: sha256(HERE / name) for name in ("approval_review.py", "launch_journey.py")}
        active.metadata()
        if active.result["app"]["installedBaseApkSha256"] != args.expected_apk_sha256:
            raise RuntimeError("Installed APK differs from explicit handoff hash")
        ApprovalReview(active).run()
        active.metadata()
        if active.result["app"]["installedBaseApkSha256"] != args.expected_apk_sha256:
            raise RuntimeError("Installed APK changed during journey")
        active.result["sourceAfter"] = source_snapshot(args.source)
        active.result["harnessAfter"] = {name: sha256(HERE / name) for name in ("approval_review.py", "launch_journey.py")}
        if active.result["sourceBefore"] != active.result["sourceAfter"] or active.result["harnessBefore"] != active.result["harnessAfter"]:
            raise RuntimeError("Application source or test driver changed during journey")
        active.result["status"] = "passed"; status = 0
    except Exception as error:
        if active:
            active.result["status"] = "failed"; active.result["error"] = str(error)
            try: active.capture("failure")
            except Exception as capture_error: active.result["captureError"] = str(capture_error)
        else: print("FAILED: " + str(error), file=sys.stderr)
    finally:
        if active:
            active.result["finishedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            active.out.mkdir(parents=True, exist_ok=True)
            (active.out / "result.json").write_text(json.dumps(active.result, indent=2) + "\n")
            print(json.dumps({"status": active.result["status"], "result": str(active.out / "result.json")}))
    return status


if __name__ == "__main__": raise SystemExit(main())
