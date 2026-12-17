"""Prove both native parsers and file sinks with synthetic, network-free inputs."""
import argparse
from pathlib import Path
import os
import struct
import subprocess
import tempfile


def box(kind: bytes, *parts: bytes) -> bytes:
    body = b"".join(parts)
    return struct.pack(">I4s", len(body) + 8, kind) + body


def media(ref, codec=b"avc1", extra=b"", misplaced=False, dims=(1920, 1080), ticks=84000, version=0):
    reference = box(b"dref", struct.pack(">II", 0, 1), ref)
    visual = bytes(24) + struct.pack(">HH", *dims) + bytes(50)
    description = box(b"stsd", struct.pack(">II", 0, 1), box(codec, visual))
    track = box(b"trak", box(b"mdia", box(b"minf", reference if misplaced else box(b"dinf", reference), box(b"stbl", description))))
    movie = box(b"mvhd", bytes(12) + struct.pack(">II", 1000, ticks)) if version == 0 else box(
        b"mvhd", b"\1" + bytes(19) + struct.pack(">IQ", 1000, ticks))
    return box(b"ftyp", b"isom\0\0\0\0isom") + box(b"moov", movie, track, extra) + box(b"mdat", b"sample")



def chapter_fixtures(target: Path):
    """Feed identical ID3 timing cases into the two native players."""
    def size(n):
        return bytes((n >> shift) & 127 for shift in (21, 14, 7, 0))

    def tag(payload, version=3, flags=0):
        return b"ID3" + bytes([version, 0, flags]) + size(len(payload)) + payload

    def frame(name, payload, version=3, flags=0):
        length = size(len(payload)) if version == 4 else struct.pack(">I", len(payload))
        return name + length + struct.pack(">H", flags) + payload

    def chapter(start, end, offsets=bytes([255]) * 8, flags=0):
        timing = str(start).encode() + b"\0" + struct.pack(">II", start, end) + offsets
        return frame(b"CHAP", timing + frame(b"TIT2", b"\0untrusted"), flags=flags)

    first = chapter(0, 1500)
    second = chapter(1500, 3000)
    for version in (3, 4):
        title = frame(b"TIT2", b"\0" + b"A" * 200, version)
        (target / f"valid-chapters-{version}").write_bytes(tag(title + first + second + bytes(3), version))
    rejected = [
        tag(first + second)[:-1], tag(first, 2), tag(first, flags=128),
        tag(chapter(0, 1500, flags=1)), tag(chapter(0, 1500, bytes(8))),
        tag(chapter(0, 0)), tag(chapter(0, 0xffffffff)),
        tag(first + chapter(1499, 3000)), tag(first + second + first),
        tag(first + bytes(10) + second), tag(first + bytes(32768)),
        tag(first + b"CHAP" + bytes([255]) * 6),
        tag(frame(b"CHAP", b"X" * 256) + first), tag(frame(b"CHAP", b"X\0") + first),
        tag(frame(b"CHAP", b"X" * 129 + b"\0" + bytes(16)) + first),
        tag(first + b"".join(chapter(k, k + 1) for k in range(1500, 1628))),
        tag(first + frame(b"TIT2", b"x") * 512),
        tag(first, 4)[:6] + b"\x80" + tag(first, 4)[7:],
    ]
    for index, data in enumerate(rejected):
        (target / f"invalid-chapters-{index}").write_bytes(data)


parser = argparse.ArgumentParser()
parser.add_argument("--platform", choices=["android", "ios"])
platform = parser.parse_args().platform

root = Path(__file__).resolve().parents[3]
android = root / "modules/napplet-host/android/src/main/java/org/nostrocket/hypergolic/host"
ios = root / "modules/napplet-host/ios"
java_bin = Path(os.environ["JAVA_HOME"]) / "bin" if "JAVA_HOME" in os.environ else Path("/usr/bin")
reference = box(b"url ", b"\0\0\0\1")
valid = media(reference)
manifest_id = bytes.fromhex("d8fec3d61b0e483c92975828877ec481")
manifest = box(b"uuid", manifest_id, bytes(4), b"manifest\0", bytes(8), box(b"jumb", b"opaque"))
def chapter(codec, ref=reference, number=1):
    local = box(b"dinf", box(b"dref", struct.pack(">II", 0, 1), ref))
    entry = box(codec, bytes(6), struct.pack(">H", number), bytes(16), struct.pack(">HH", 500, 500), bytes(50))
    desc = box(b"stsd", struct.pack(">II", 0, 1), entry)
    return box(b"trak", box(b"mdia", box(b"minf", local, box(b"stbl", desc))))


chapters = chapter(b"tx3g") + chapter(b"jpeg")
cases = {
    "audio-ok-chapters": media(reference, codec=b"mp4a", extra=chapters),
    "audio-reject-many": media(reference, codec=b"mp4a", extra=chapters + chapter(b"jpeg")),
    "audio-reject-unbound": media(reference, codec=b"mp4a", extra=chapter(b"jpeg", number=2)),
    "audio-reject-remote-chapters": media(reference, codec=b"mp4a", extra=chapter(b"tx3g", box(b"url ", bytes(4)))),
    "audio-reject-moving-chapters": media(reference, codec=b"mp4a", ticks=4_200_000, extra=chapter(b"avc1")),
    "reject-aux-video": media(reference, extra=chapters),
    "ok-c2pa": valid[:20] + manifest + valid[20:],
    "reject-other-uuid": valid + manifest.replace(manifest_id, bytes(16)),
    "reject-nested-uuid": media(reference, extra=manifest),
    "reject-duplicate-uuid": valid + manifest + manifest,
    "reject-mismatched-jumb": valid + manifest.replace(b"jumb", b"abcd"),
    "reject-malformed-jumb": valid + manifest.replace(b"\x0ejumb", b"\x0fjumb"),
    "reject-short-uuid": valid + box(b"uuid", manifest_id),
    "ok-local": valid,
    "ok-portrait": media(reference, dims=(2160, 3840)),
    "ok-version-one-duration": media(reference, version=1),
    "reject-remote": media(box(b"url ", b"\0\0\0\0https://192.168.1.1/video.mp4\0")),
    "reject-local-with-trailing-bytes": media(box(b"url ", b"\0\0\0\1hidden")),
    "reject-alias": media(box(b"alis", b"\0\0\0\1")),
    "reject-reference-movie": media(reference, extra=box(b"rmra", b"external")),
    "reject-pssh": media(reference, extra=box(b"pssh", b"encrypted")),
    "reject-encrypted-codec": media(reference, codec=b"encv"),
    "reject-audio-only": media(reference, codec=b"mp4a"),
    "audio-ok-long-with-cover": media(reference, codec=b"mp4a", ticks=4_200_000,
        extra=box(b"udta", box(b"meta", bytes(4), box(b"ilst", box(b"covr", box(b"data", bytes(8) + b"\xff\xd8\xff\xd9")))))),
    "audio-reject-moving-video": media(reference, ticks=4_200_000),
    "reject-fragmented": media(reference, extra=box(b"mvex")),
    "reject-misplaced": media(reference, misplaced=True),
    "reject-truncated": valid[:-1],
    "reject-malformed-length": valid[:20] + struct.pack(">I", 0xFFFFFFFF) + valid[24:],
    "reject-zero-extended-length": valid[:20] + struct.pack(">I4sQ", 1, b"moov", 0) + valid[36:],
    "reject-wide": media(reference, dims=(3841, 2160)),
    "reject-square": media(reference, dims=(3000, 3000)),
    "reject-unknown-dimensions": media(reference, dims=(0, 0)),
    "reject-duration": media(reference, ticks=3600001),
    "reject-long-duration": media(reference, ticks=(1 << 63) + 1, version=1),
    "reject-missing-duration": valid[:20] + box(b"moov", valid[56:-14]) + valid[-14:],
    "reject-duplicate-duration": media(reference, extra=box(b"mvhd", bytes(12) + struct.pack(">II", 1000, 84000))),
}
with tempfile.TemporaryDirectory(prefix="finite-media-") as path:
    target = Path(path)
    chapter_fixtures(target)
    for name, value in cases.items():
        (target / name).write_bytes(value)
    large = target / "ok-mdat-before-moov"
    size = 168532851
    with large.open("wb") as f:
        f.write(valid[:20])
        f.write(struct.pack(">I4s", size - len(valid) + 14, b"mdat"))
        f.seek(size - len(valid[20:-14]))
        f.write(valid[20:-14])
    with (target / "reject-too-large").open("wb") as f:
        f.truncate(256 * 1024 * 1024 + 1)
    inputs = [str(target / name) for name in [*cases, large.name, "reject-too-large"]]
    if platform in (None, "android"):
        worker = (android / "IndependentAudioSave.kt").read_text()
        attempt = worker.split("  private fun download(", 1)[1].split("\n  private fun ", 1)[0]
        # Keep the reviewed job's shrinking budget wired through the native owner.
        if ("(job.deadline - SystemClock.elapsedRealtime()).coerceAtLeast(0L)" not in attempt
                or "Deadline.afterMillis(remaining)" not in attempt
                or "guard, deadline, part," not in attempt
                or "MediaHttpsFile.TOTAL_MS" in attempt):
            raise AssertionError("Independent saves must use the remaining reviewed job lifetime.")
        subprocess.run([java_bin / "javac", "-Xlint:all", "-Werror", "-d", target, *[
            android / name for name in ["AudioChapters.java", "ListeningHost.java", "ListeningCheckpoint.java", "OfflineSaveReceipt.java", "GrowingAudioFile.java", "MediaPlaybackPosition.java", "MediaViewport.java", "MediaApprovalFocus.java", "FiniteMp4.java", "FiniteVideoSize.java", "MediaHttpsFile.java", "PublishedHttpsResponseReader.java",
                "PublishedHttpsMediaReader.java", "M4aStartupRanges.java", "ProgressiveAudioWindows.java",
                "PublishedHttpsTransport.java", "PublicAddressPolicy.java"]
        ], Path(__file__).with_name("MediaFileProof.java"), Path(__file__).with_name("M4aStartupProof.java")], check=True)
        subprocess.run([java_bin / "java", "-Xmx24m", "-cp", target,
            "org.nostrocket.hypergolic.host.MediaFileProof", str(target), *inputs], check=True)
    if platform in (None, "ios"):
        # Compile the host's actual geometry function without requiring UIKit on macOS.
        host = (ios / "RestrictedNappletHost.swift").read_text()
        start = host.index("  static func guestViewport(")
        end = host.index("\n  }", start) + 4
        viewport = target / "Viewport.swift"
        viewport.write_text("import CoreGraphics\nenum Viewport {\n" + host[start:end] + "\n}\n")
        subprocess.run(["swiftc", "-swift-version", "6", "-module-cache-path", target / "swiftcache",
            viewport, ios / "AudioChapters.swift", ios / "FiniteMP4.swift", ios / "MediaHTTPSFile.swift", ios / "PublishedHTTPResponse.swift",
            ios / "ListeningHost.swift", ios / "ListeningCheckpoint.swift", ios / "OfflineAudioSaveRecords.swift",
            Path(__file__).with_name("MediaFileProof.swift"), "-o", target / "proof"], check=True)
        subprocess.run([target / "proof", target, *inputs], check=True)
        # Run the real transfer command and retirement paths without UIKit.
        video = (ios / "NativeFiniteVideo.swift").read_text()
        worker = (ios / "OfflineAudioSave.swift").read_text()
        template = Path(__file__).with_name("OfflineSaveCommandProof.swift").read_text()
        command_start = video.index('    case "pause": pause(row, reason: "user")')
        command_end = video.index('    case "seek":', command_start)
        destroy = next(
            line for line in video.splitlines() if 'if request["type"] as? String == "media.session.destroy"' in line)
        pause_start = video.index("  private func pause(_ row: Session")
        pause_end = video.index("    rememberOnStop(row)\n", pause_start)
        focus_start = video.index("  func focusChanged(")
        focus_end = video.index("  private func cancelTimer(", focus_start)
        retire_start = video.index("  func retire(")
        retire_end = video.index("  private func releasePlayer", retire_start)
        cancel_start = worker.index("  func cancel(id:")
        cancel_end = worker.index("  func cancel(scope:", cancel_start)
        commands = target / "OfflineSaveCommandProof.swift"
        commands.write_text(template.replace("  // INSERT_WORKER_CANCEL", worker[cancel_start:cancel_end].rstrip())
                            .replace("    // INSERT_DESTROY", destroy)
                            .replace("    // INSERT_COMMANDS", video[command_start:command_end].rstrip())
                            .replace("  // INSERT_VIDEO_METHODS", video[pause_start:pause_end] +
                                     "  }\n" + video[focus_start:focus_end] + video[retire_start:retire_end].rstrip()))
        subprocess.run(["swiftc", "-parse-as-library", "-swift-version", "6", "-module-cache-path",
                        target / "swiftcache", commands, "-o", target / "command-proof"], check=True)
        subprocess.run([target / "command-proof"], check=True)
        # Keep UIKit and the network out of this proof while exercising the real job and file sink.
        proof_worker = target / "OfflineSaveWorker.swift"
        if worker.count("FileManager.default.temporaryDirectory") != 1:
            raise AssertionError("Offline save proof must isolate the worker staging directory.")
        proof_worker.write_text(worker.replace("import Network\n", "").replace("import UIKit\n", "")
                                .replace("FileManager.default.temporaryDirectory", "OfflineSaveProofSpace.root"))
        records = (ios / "OfflineAudioSaveRecords.swift").read_text()
        app_support = "FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first"
        if records.count(app_support) != 1:
            raise AssertionError("Offline save proof must isolate the private receipt directory.")
        proof_records = target / "OfflineSaveRecords.swift"
        proof_records.write_text(records.replace(app_support, "OfflineSaveProofSpace.root"))
        subprocess.run(["swiftc", "-parse-as-library", "-swift-version", "6", "-module-cache-path", target / "swiftcache",
            proof_worker, proof_records, ios / "FiniteMP4.swift", ios / "MediaHTTPSFile.swift",
            ios / "PublishedHTTPResponse.swift", ios / "ListeningHost.swift", ios / "ListeningCheckpoint.swift",
            Path(__file__).with_name("OfflineSaveDeadlineProof.swift"), "-o", target / "save-deadline-proof"], check=True)
        subprocess.run([target / "save-deadline-proof", target / "offline-proof-store", target / "audio-ok-chapters"], check=True)
    print(f"Native Media checks passed {len(inputs)} local cases, including a 161 MiB sparse file.")
