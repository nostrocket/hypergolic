#!/usr/bin/env python3
"""Paired, test-only WSS transport trial. See README for scope and targets."""

import argparse
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import runpy
import socketserver
import ssl
import statistics
import subprocess
import tempfile
import threading

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
HOST = ROOT / "modules/napplet-host"
TLS = runpy.run_path(str(HERE.parent / "ios-published-wss/tls_runner.py"))
MAIN = "org.nostrocket.hypergolic.host.RelayReuseTrial"
# success, number of sockets and ordered REQ / CLOSE pairs per connection
CONTROLS = {
    "drop": (1, ["aAb", "cC"]),
    "stall": (1, ["aAb", "cC"]),
    "twice": (0, ["aAb", "c"]),
    "expiry": (0, ["aAb", "c"]),
    "late": (1, ["aAbB"]),
    "partial": (0, ["aAb"]),
    "refused": (0, ["aAb"]),
    "wrong": (0, ["aAb"]),
    "duplicate": (0, ["aAb"]),
}
PAIRS = 30
ORDER = list(CONTROLS) + [mode + str(i) for i in range(PAIRS) for mode in ("fr" if i % 2 == 0 else "rf")]


def signed_event():
    return subprocess.check_output(["node", "--input-type=module", "-e", """
      import {finalizeEvent, generateSecretKey, verifyEvent} from 'nostr-tools'
      const event = finalizeEvent({kind: 35129, created_at: 1700000000, tags: [['d', 'fixture']],
        content: 'controlled public read'}, generateSecretKey())
      if (!verifyEvent(JSON.parse(JSON.stringify(event)))) throw Error('bad fixture')
      process.stdout.write(JSON.stringify(event))
    """], cwd=ROOT)


def frame(text):
    body = text.encode()
    if len(body) < 126:
        return TLS["frame"](text)
    return b"\x81\x7e" + len(body).to_bytes(2, "big") + body


class Relay(socketserver.BaseRequestHandler):
    def handle(self):
        self.trace, self.size = "", 0
        self.name = None
        try:
            self.request.settimeout(5)
            with self.server.context.wrap_socket(self.request, server_side=True) as self.peer:
                self.upgrade()
                self.reads()
        except (ConnectionError, ssl.SSLEOFError):
            pass  # Validate complete REQ/CLOSE transcripts independently below.
        except Exception as error:
            self.server.errors.append(str(error))
        finally:
            self.server.observed.append((self.name, self.trace, self.size))

    def upgrade(self):
        request = bytearray()
        while not request.endswith(b"\r\n\r\n") and len(request) < 4096:
            request.extend(TLS["read_exact"](self.peer, 1))
        if not request.startswith(b"GET /fixture HTTP/1.1\r\nHost: relay.example.org:"):
            raise ValueError("unexpected endpoint")
        key = next(line.split(b":", 1)[1].strip() for line in request.splitlines()
                   if line.lower().startswith(b"sec-websocket-key:"))
        accept = base64.b64encode(hashlib.sha1(key + b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest())
        reply = (b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                 b"Sec-WebSocket-Accept: " + accept + b"\r\n\r\n")
        self.peer.sendall(reply)
        self.size += len(request) + len(reply)

    def reads(self):
        def event(sub):
            return frame(f'["EVENT","{sub}",{self.server.event}]')

        def eose(sub):
            return frame(f'["EOSE","{sub}"]')

        while True:
            text = TLS["read_request_frame"](self.peer)
            self.size += len(text.encode()) + 6
            message = json.loads(text)
            sub = message[1]
            name, step = sub[:-1], sub[-1]
            if name not in ORDER or step not in "abc" or self.name not in (None, name):
                raise ValueError("unexpected subscription")
            self.name = name
            if message == ["CLOSE", sub]:
                self.trace += step.upper()
                continue
            if message != ["REQ", sub, {"kinds": [35129], "limit": 1}]:
                raise ValueError("unexpected operation")
            self.trace += step
            reply = event(sub) + eose(sub)
            if step != "a":
                if name == "twice" or (name == "drop" and step == "b"):
                    return
                if name == "expiry" or (name == "stall" and step == "b"):
                    # Wait silently for client retirement. Any extra data is an error.
                    if self.peer.recv(1):
                        raise ValueError("unexpected request on stale socket")
                    return
                if name == "late":
                    reply = event(name + "a") + eose(name + "a") + reply
                if name == "partial":
                    self.peer.sendall(event(sub))
                    return
                if name == "refused":
                    reply = frame(f'["CLOSED","{sub}","auth-required: fixture"]')
                if name == "wrong":
                    reply = event("unknown") + eose(sub)
                if name == "duplicate":
                    reply = event(sub) + reply
            self.peer.sendall(reply)
            self.size += len(reply)


def build(target, output):
    if target in ("java", "android"):
        classes = output / "classes"
        subprocess.run(["javac", "-Werror", "-Xlint:all", "-sourcepath", HOST / "android/src/main/java",
                        "-d", classes, HERE / "RelayReuseTrial.java"], check=True)
        if target == "java":
            return ["java", "-cp", classes, MAIN]
        sdk = Path(os.environ["ANDROID_HOME"])
        archive = output / "trial.zip"
        subprocess.run([sdk / "build-tools/37.0.0/d8", "--lib", sdk / "platforms/android-37.0/android.jar",
                        "--min-api", "26", "--output", archive, *classes.rglob("*.class")], check=True)
        return [archive]
    binary = output / "relay-trial"
    compiler = ["swiftc", "-swift-version", "6", "-D", "RELAY_TRIAL_CLI", "-warnings-as-errors",
                "-module-cache-path", output / "swift-modules", "-o", binary]
    if target == "ios":
        sdk = subprocess.check_output(["xcrun", "--sdk", "iphonesimulator", "--show-sdk-path"], text=True).strip()
        compiler.extend(["-sdk", sdk, "-target", "arm64-apple-ios18.4-simulator"])
    sources = [HOST / "ios" / f"PublishedRelayWebSocket{name}.swift"
               for name in ("ClientFrames", "Handshake", "Frames")]
    subprocess.run([*compiler, *sources, HERE / "RelayReuseTrial.swift"], check=True)
    return [binary]


def execute(args, program, inputs):
    def run(command):
        try:
            return subprocess.check_output([*command, *inputs], timeout=180, text=True)
        except (subprocess.TimeoutExpired, subprocess.CalledProcessError) as failure:
            log = failure.stdout or ""
            if isinstance(log, bytes):
                log = log.decode(errors="replace")
            raise RuntimeError(f"{args.target} trial {type(failure).__name__}: {log[-500:]}") from None

    if args.target == "ios":
        return run(["xcrun", "simctl", "spawn", args.device, *program])
    if args.target != "android":
        return run(program)
    adb = [Path(os.environ["ANDROID_HOME"]) / "platform-tools/adb", "-s", args.device]
    remote = "/data/local/tmp/" + program[0].parent.name + ".zip"
    port = "tcp:" + inputs[1]
    subprocess.run([*adb, "reverse", "--no-rebind", port, port], check=True, stdout=subprocess.DEVNULL)
    try:
        subprocess.run([*adb, "push", program[0], remote], check=True, stdout=subprocess.DEVNULL)
        subprocess.run([*adb, "shell", "chmod", "444", remote], check=True)
        return run([*adb, "shell", "-n", f"CLASSPATH={remote}", "app_process", "/system/bin", MAIN])
    finally:
        try:
            subprocess.run([*adb, "shell", "rm", "-f", remote], check=True)
            subprocess.run([*adb, "shell", "test", "!", "-e", remote], check=True)
        finally:
            subprocess.run([*adb, "reverse", "--remove", port], check=True)
            entries = subprocess.check_output([*adb, "reverse", "--list"], text=True).splitlines()
            if any(row.split()[-2:] == [port, port] for row in entries):
                raise RuntimeError("Temporary reverse mapping still active")


def report(target, result, relay):
    rows = {}
    for line in result.splitlines():
        if line.startswith("trial,"):
            _, name, *fields = line.split(",")
            if name in rows:
                raise AssertionError("Duplicate trial sample")
            rows[name] = tuple(map(int, fields))
    if list(rows) != ORDER or relay.errors:
        raise AssertionError((list(rows), relay.errors))
    if any(name is None for name, _, _ in relay.observed):
        raise AssertionError("Unattributed socket")
    failed = []
    costs = {}
    for name, (ok, sockets, total, follow) in rows.items():
        seen = [trace for key, trace, _ in relay.observed if name == key]
        costs[name] = sum(size for key, _, size in relay.observed if name == key)
        expected, traces = CONTROLS.get(name, (1, ["aA", "bB"] if name.startswith("f") else ["aAbB"]))
        if (ok != expected or sockets != len(traces) or sorted(seen) != sorted(traces)
                or follow < 0 or (name == "expiry" and not 580_000 <= total < 800_000)):
            failed.append(name)
        print(json.dumps(dict(target=target, name=name, success=bool(ok), sockets=sockets, total_us=total,
                              second_us=follow, application_bytes=costs[name], trace=sorted(seen))))
    completed = [i for i in range(PAIRS) if all(m + str(i) not in failed for m in "fr")]
    summary = dict(target=target, pairs=PAIRS, completed=len(completed), failures=failed)
    for mode, label in (("f", "fresh"), ("r", "reuse")):
        keys = [mode + str(i) for i in completed]
        data = dict(sockets=sum(rows[k][1] for k in keys), application_bytes=sum(costs[k] for k in keys))
        for field, index in (("total", 2), ("second", 3)):
            values = sorted(rows[k][index] / 1000 for k in keys)
            if values:
                data[field + "_ms"] = dict(median=statistics.median(values), p95=values[math.ceil(.95 * len(keys)) - 1])
        summary[label] = data
    print(json.dumps(summary))
    if failed:
        raise AssertionError(failed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, choices=["java", "swift", "android", "ios"])
    parser.add_argument("--device", help="Explicit iOS Simulator UDID or Android emulator serial")
    args = parser.parse_args()
    if args.target in ("android", "ios") and not args.device:
        parser.error("--device required")
    if args.target == "android" and args.device != "emulator-5554":
        parser.error("Use emulator-5554 for the local loopback proof")
    with tempfile.TemporaryDirectory(prefix="relay-trial-") as temp:
        output = Path(temp)
        program = build(args.target, output)
        key, cert, der = TLS["identity"](output, "relay.example.org")
        with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Relay) as relay:
            relay.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            relay.context.load_cert_chain(cert, key)
            relay.observed, relay.errors = [], []
            relay.event = signed_event().decode()
            inputs = ["127.0.0.1", str(relay.server_address[1]), base64.b64encode(der.read_bytes()).decode(),
                      base64.b64encode(relay.event.encode()).decode(), ",".join(ORDER)]
            worker = threading.Thread(target=relay.serve_forever)
            worker.start()
            try:
                result = execute(args, program, inputs)
            finally:
                relay.shutdown()
                worker.join()
        report(args.target, result, relay)


if __name__ == "__main__":
    main()
