<p align="center">
  <img src="assets/brand/hypergolic-logo.png" alt="Hypergolic — a four-point orange spark" width="160" height="160">
</p>

<h1 align="center">Hypergolic</h1>

<p align="center">A native home for Nostr napplets.</p>

<p align="center">
  <a href="https://github.com/nostrocket/hypergolic/actions/workflows/check.yml?query=branch%3Amain+event%3Apush"><img alt="CI" src="https://github.com/nostrocket/hypergolic/actions/workflows/check.yml/badge.svg?branch=main&amp;event=push"></a>
  <a href="docs/conformance.md"><img alt="NIP-5D and NAP shell conformance checks" src="https://img.shields.io/badge/NIP--5D%20%2B%20NAP-shell%20checks-blue"></a>
  <a href="https://github.com/nostrocket/hypergolic/issues?q=is%3Aissue%20is%3Aopen%20label%3Aconformance"><img alt="Open protocol conformance issues" src="https://img.shields.io/github/issues-search/nostrocket/hypergolic?query=is%3Aissue%20is%3Aopen%20label%3Aconformance&amp;label=open%20conformance%20issues"></a>
  <a href="https://github.com/nostrocket/hypergolic/actions/workflows/check.yml?query=branch%3Amain+event%3Apush"><img alt="Tests" src="https://img.shields.io/github/check-runs/nostrocket/hypergolic/main?nameFilter=tests&amp;label=Tests"></a>
  <a href="https://github.com/nostrocket/hypergolic/actions/workflows/check.yml?query=branch%3Amain+event%3Apush"><img alt="AISlop score" src="https://img.shields.io/badge/dynamic/regex?url=https%3A%2F%2Fapi.github.com%2Frepos%2Fnostrocket%2Fhypergolic%2Fcommits%2Fmain%2Fcheck-runs%3Fapp_id%3D15368%26per_page%3D100&amp;search=%22name%22%5Cs*%3A%5Cs*%22push%20main%20scores%20%2F%20AISlop%20(100%2F100%7C%5B0-9%5D%7B1%2C2%7D%2F100%7Cunavailable)%20%2F%20React%20Doctor%20(100%2F100%7C%5B0-9%5D%7B1%2C2%7D%2F100%7Cunavailable)%22&amp;replace=%241&amp;label=AISlop"></a>
  <a href="https://github.com/nostrocket/hypergolic/actions/workflows/check.yml?query=branch%3Amain+event%3Apush"><img alt="React Doctor score" src="https://img.shields.io/badge/dynamic/regex?url=https%3A%2F%2Fapi.github.com%2Frepos%2Fnostrocket%2Fhypergolic%2Fcommits%2Fmain%2Fcheck-runs%3Fapp_id%3D15368%26per_page%3D100&amp;search=%22name%22%5Cs*%3A%5Cs*%22push%20main%20scores%20%2F%20AISlop%20(100%2F100%7C%5B0-9%5D%7B1%2C2%7D%2F100%7Cunavailable)%20%2F%20React%20Doctor%20(100%2F100%7C%5B0-9%5D%7B1%2C2%7D%2F100%7Cunavailable)%22&amp;replace=%242&amp;label=React%20Doctor"></a>
</p>

Hypergolic is an Android and iOS shell for small web applications called
**napplets**. It brings them into one workspace while keeping identity selection,
permissions, event approval and native operations in the shell.

**Development preview.** The current source includes published napplet loading,
signing and relay integration. Full Android/iOS acceptance, dependency review and
final quality checks remain open. Use disposable test identities and keep an
independent backup of any key you import.

## Current scope

- Open verified published napplets from a Nostr address, review requested access,
  pin a version and explicitly accept updates.
- Switch between loaded napplets, view their overview and restore saved workspace
  state for each account.
- Create or import a local identity, manage saved accounts and select a signing
  method: a local key, a NIP-46 remote signer, or an Android NIP-55 signer app.
  Method selection is explicit; signing does not fall back to another method.
- Review individual events before signing and publication. Relay reads, uploads,
  resources, links, inter-napplet routing, notifications, configuration and Outbox
  routing have selected native implementations.

These are implementation claims, with scoped tests rather than complete product
acceptance. NIP-55 is Android-only. Hypergolic does not currently act as a signer
provider for other applications. Value transfers and zaps are outside the MVP.

## Install

Signed Android builds are on the
[releases page](https://github.com/nostrocket/hypergolic/releases). There is no
published iOS build.

## Run locally

Use **Node 24.20.0** and **pnpm 10.34.5**. Install the platform toolchain described
in the [development guide](docs/development.md). Custom native modules require a
native build.

```sh
pnpm install --frozen-lockfile
pnpm run runtime:install
pnpm run quality:install
```

For Android, start an emulator or connect a development device, then run:

```sh
pnpm run prebuild:android
pnpm run android
```

For iOS, use a Mac with Xcode, CocoaPods and an iPhone running iOS 18.4 or later:

```sh
export HYPERGOLIC_VARIANT=development
pnpm run prebuild:ios
cd ios
pod install
cd ..
pnpm run ios --device
```

These commands build the development app, which has its own application ID and
installs beside a released copy.

Configure your development team in `ios/Hypergolic.xcworkspace` before building
for an iPhone. Debug builds need Metro running. The normal app requires a physical
iPhone for protected identity storage; Simulator fixtures are documented with the
[native harnesses](tests/native/README.md).

Open Settings from the account avatar to manage identities or open a napplet.
Bundled labs provide development fixtures. See the
[development guide](docs/development.md) for standalone Android packaging and
platform requirements.

## Trust and recovery

Verified artifacts remain untrusted web content. The native hosts and bundled
Kehto runtime mediate a selected capability profile; a publisher signature does
not grant access by itself. Napplets do not receive secret keys.

Local signing keys and external-signer connection secrets are held by native
owners. Manual local-key backup and deletion require device authentication.
Ordinary napplet data is stored in scoped local SQLite; it is not an encrypted
application-data vault. Bulk application-data export and migration are unfinished.
Native security and recovery acceptance remain open.

The app uses Expo and React Native for the shell, Kehto for the web runtime and
Applesauce for selected Nostr integration. Hosted Expo updates are disabled.
Local builds still depend on package registries and platform toolchains; iPhone
installation requires Apple's signing infrastructure.

See the [architecture](docs/architecture.md),
[native boundary](docs/native-contract.md),
[capability contract](docs/capability-contract.md) and
[signing core](docs/signing-core.md) for details and limits.

## Development and contributions

Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [whole-app test plan](docs/testing.md).
Two commands cover most local checks:

```sh
pnpm run verify
pnpm run check
```

`verify` runs the typecheck, every shared test suite and the native proofs that run
on Linux, and lists what it did not run. `check` covers types, diagnostics and
dependency advisories. Neither replaces a native build or a device test, and static
scores do not establish native security or release readiness.

## License

Licensed under [MIT](LICENSE). Third-party components retain their respective
terms; see [notices and provenance](docs/native-dependency-notices.md).
