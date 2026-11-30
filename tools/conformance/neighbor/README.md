# Foreground Neighbor pairing experiment

Run the checks from the repository root with Lean 4.36.0, the project Node and Android toolchain, the generated Android project, and Xcode on macOS.

```sh
python3 -B tools/conformance/neighbor/check.py
```

Use `--lean /path/to/lean` to select the compiler and `--platform android` or `--platform ios` to run one native implementation. The Android replay uses the module’s offline Gradle build and cached host-test JSON dependency, as in the native Outbox proof.

[NeighborPairing.lean](NeighborPairing.lean) proves that every model history enabling private traffic contains successful channel verification and both approvals. Once a channel closes, every subsequent history for that channel denies private traffic. The native replays consume the generated trace, drive the production approval helpers, and feed their live decisions into Outbox capture and reservation. They try a previously captured publication again after closure. Discovery and transcript verification are inputs in this trace.

[vectors.mjs](vectors.mjs) generates independent test records from fixed public test scalars. The native replays compare commitments, the six-digit comparison code and encrypted records in both directions. They exercise changed commitments, reflected keys, wrong-direction records, out-of-order and repeated records, and corrupted tags. The runner checks that both generated fixtures match their checked-in bytes.

Physical acceptance separately checks BLE discovery, operating-system pairing, channel establishment and app-visible delivery between Android and iOS phones. This model describes Hypergolic's foreground experiment. The draft leaves proximity transport to the shell. [NAP-NEIGHBOR proximity extension](https://github.com/napplet/naps/blob/7b81774ae8d0ab5c8dc66778d5fe0aae3b4005c3/naps/NAP-NEIGHBOR.md#proximity-extension)
