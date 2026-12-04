# FIPS for Nearby

The optional mobile build exposes **FIPS over Bluetooth** in **Settings → Nearby → How phones connect**. Its foreground Bluetooth radio implements the FIPS service and opens an LE credit-based channel. Android and iOS supply the platform radio callbacks. The pinned Rust node authenticates its peer with Noise and carries the application stream. Hypergolic then runs its existing Neighbor handshake and asks both people to confirm before exposing their nearby connection to napplets.

The node generates a fresh FIPS identity for each discovery session. Its app-owned network stack serves Hypergolic's private Neighbor stream on mesh TCP port 49381. Only a directly attached FIPS peer can reach the application stream. No listening port is opened on the host network for that service. The native adapter receives a local socket descriptor. Closing Nearby or backgrounding the app shuts down the foreground radio and its socket. The FIPS radio can maintain links to other FIPS nodes and forward their encrypted mesh traffic during discovery and the connection. Hypergolic offers one application connection at a time. People compare the code on the intended phone and can disconnect if the codes differ.

iOS development builds can also join a named Myco room. In Settings → Developer tools, the user reviews a single-room invitation. Hypergolic verifies the invited peer’s signed relay offer and opens a room-scoped WebSocket over FIPS. Napplets access the room through the existing Neighbor, relay and Outbox APIs.

## Build

From the repository root, install the pinned Rust release, its library notices and the target for each build. For example, run `rustup toolchain install "$(cat native/fips/rust-version)" --profile minimal --component rust-docs --target aarch64-linux-android` for Android ARM64. Use `aarch64-apple-ios` for a physical iPhone. The platform build hooks run `python3 native/fips/prepare.py` to fetch both pinned sources, apply the Apple platform patch and verify the prepared tree. Cargo uses the checked-in lockfile. The Apple build needs Xcode and CocoaPods. The Android build needs the project's NDK and the matching Android Rust target.

- On iOS set `HYPERGOLIC_FIPS=1` for both pod installation and the native build.
- For the optional named-room client, also set `HYPERGOLIC_MYCO_ROOM=1` for pod installation and the iOS development build. Use `python3 -B native/fips/verify-package.py --myco-room path/to/Hypergolic.app` to check its native exports. The default package check expects the ordinary FIPS build.
- On Android development builds set `HYPERGOLIC_FIPS=1` for Gradle and select the intended React Native architecture. Each selected ABI needs its matching Rust target.
- For a desktop check, run `python3 native/fips/prepare.py` and `python3 -B native/fips/toolchain.py cargo test --locked --all-features --manifest-path native/fips/Cargo.toml --lib`. The two-node tests exchange application data over real FIPS sessions on loopback UDP and TCP. Device acceptance also needs the signed mobile apps and a physical Bluetooth connection.

## Dependency review

CI runs RustSec on the full Cargo lockfile and rejects known vulnerabilities and yanked releases. The current lock still attracts informational warnings for heapless 0.8.0, paste and unsafe-libyaml. On both mobile targets only faster-hex brings in heapless 0.8.0. Its sole source reference is behind `cfg(not(feature = "alloc"))`; the mobile builds enable `alloc`. The network stack uses the patched heapless 0.9.4. The paste dependency is part of the Linux netlink build. The upstream node brings in unsafe-libyaml through serde_yaml. Hypergolic constructs the mobile configuration in Rust. Recheck these paths when updating dependencies.

The underlying projects are [FIPS](https://github.com/jmcorgan/fips/tree/14e4cfe9fd6c211e1a5288a373e0c61b6d5c9f95) and [Myco's app-owned network stack](https://github.com/Origami74/myco/tree/f18b5eacf38776a214cbf3d7779fe2207580cbee/fips-host).
