# NAP-Neighbor conformance

The ordinary conformance report replays the checked-in Lean isolation and policy cases on the production SQLite catalog. It includes the eight Neighbor SDK operations, event coalescing and owning-domain subscription revocation exercised on Chromium and WebKit. The model workflow recompiles the Lean models and compares each generated fixture byte for byte. [Conformance report](../../../docs/conformance.md) · [Model workflow](../../../.github/workflows/gamepad-model.yml)

To check only the models and fixtures, run `python3 -B tools/conformance/neighbor/check.py --models-only` with Lean 4.36.0 on PATH.

Run the native checks from the repository root with Lean 4.36.0, the project Node and Android toolchain, the generated Android project, and Xcode on macOS.

```sh
python3 -B tools/conformance/neighbor/check.py
```

Use `--lean /path/to/lean` to select the compiler and `--platform android` or `--platform ios` to run one native implementation. The Android replay uses the module’s offline Gradle build and cached host-test JSON dependency, as in the native Outbox proof.

[NeighborPairing.lean](NeighborPairing.lean) proves that every model history enabling private traffic contains successful channel verification, both approvals and the verified peer identity. Once a channel closes, every subsequent history for that channel denies private traffic. The native replays consume the generated trace, drive the production approval helpers, and feed their live decisions into Outbox capture and reservation. They try a previously captured publication again after closure. Discovery, transcript verification and peer signature verification are inputs in this trace. The native record tests independently verify the transcript-bound signature and reject a different key or role.

[vectors.mjs](vectors.mjs) generates independent test records from fixed public test scalars. The native replays compare commitments, the six-digit comparison code and encrypted records in both directions. They exercise changed commitments, reflected keys, wrong-direction records, out-of-order and repeated records, and corrupted tags. The runner checks that both generated fixtures match their checked-in bytes.

The FIPS carrier model excludes indirect peers and self-connections, and proves complementary application stream roles for a pair of distinct directly authenticated nodes. Rust replays all six generated cases and checks stream closure when direct proximity is lost. The radio and Noise peer state are inputs to this model. [FIPS carrier model](FipsCarrier.lean) · [Rust replay and real-node transport tests](../../../native/fips/src/overlay_tests.rs)

Physical acceptance separately checks BLE discovery, operating-system pairing, channel establishment and app-visible delivery between Android and iOS phones. The pairing model covers Hypergolic’s foreground Bluetooth transport. The draft leaves proximity transport to the shell. [NAP-NEIGHBOR proximity extension](https://github.com/napplet/naps/blob/7b81774ae8d0ab5c8dc66778d5fe0aae3b4005c3/naps/NAP-NEIGHBOR.md#proximity-extension)

[NeighborIsolation.lean](NeighborIsolation.lean) models address ownership, revocation after leaving, and exact group or direct scope. The runner compares its 128 cases against scoped reads from the production catalog on SQLite, including reopening a neighborhood under the same name.

[NeighborPolicy.lean](NeighborPolicy.lean) proves that serving the user's own content requires two permissions and that sharing and receiving signed updates are independent. The runner replays all 64 combinations against the production SQLite event, file and signed-version stores. A live peer, an original signed manifest and verified files are used in the replay.

The Node integration tests connect two catalogs through the production peer transfer code. They exercise exact-file delivery, receipt matching, stale permissions, an interrupted transfer and offline version review. The separate handset run records the signed build, disabled network interfaces, direction, sender and visible result in each unchanged napplet.

[NeighborEncounter.lean](NeighborEncounter.lean) models shell-issued, single-use proximity invitations carried by QR or NFC. It proves expiry, peer binding, one-time redemption and explicit room consent. The 32 checked-in cases replay the production invitation state machine and the SQLite catalog on both sides of a mutually approved connection. Optical scanning, an actual NFC handoff, platform entitlements and Bluetooth radio behavior require separate device evidence.

The native invitation replay runs two separate shell brokers and SQLite catalogs. It carries the actual claim, result, channel announcement, ticket, decision and acknowledgement through the sending and receiving production codecs. Both roles run on the full native check. The existing Android and iOS CI build jobs also run their own codec against the checked-in Lean outcomes for joining, declining and claiming an unrecognized invitation.
