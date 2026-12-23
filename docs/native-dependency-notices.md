# Dependency notices and provenance

Third-party originals remain with their owning code or packaged notice assets.
The project's MIT license does not replace their terms. Manifests bind originals,
upstream identities, dependency inputs and selected build artifacts. Preserve
their bytes and the checks that package them.

## Notice ownership

| Material | Source and guard |
| --- | --- |
| Trusted Kehto web runtime | `runtime/assets-manifest.json`, runtime build inputs and notices appended to `host.js`; see [runtime attribution](#runtime-attribution). |
| Main React Native JavaScript | Android `modules/napplet-host/android/src/main/assets/notices/` and iOS `modules/napplet-host/ios/Resources/notices/`, with their manifests and shell notices. Guards verify originals, component mappings and dependency metadata. |
| Android Maven archives, prefab owners and bundled codecs | `modules/napplet-host/android/src/main/assets/archive-notices/` and `ArchiveDependencyNotices.cjs`, bound to the selected runtime artifacts. |
| Android C++/NDK and compiler helpers | `cpp-notices/`, `compiler-notices/`, `CppDependencyNotices.cjs` and `CompilerDependencyNotices.cjs` in the Android host module. These cover reviewed libc++/ABI, toolchain/system-header and compiler material. |
| iOS source-built images and SQLite | The host podspec and `NativeDependencyNotices.rb`, with originals under its `Resources/`. Source selection and codec patches are part of the native build. |
| Native signing cryptography | `modules/signer-core/vendor/secp256k1-manifest.json`, `monocypher-manifest.json`, unchanged upstream originals, and signer-module notice assets on both platforms. |

Android's actual `preBuild` tasks run the notice guards and capture selected
runtime/compiler inventories. iOS pod evaluation checks its inputs. Do not replace
those checks with a filename search or edit a manifest merely to make a changed
dependency pass. A package's declared license does not enumerate every component
inside its prebuilt binaries.

### When dependency inputs change

Both JavaScript notice manifests record the hash of `package.json` and
`pnpm-lock.yaml`, so any edit to either file, including a script, needs this check:

1. Run `pnpm run export:android` and `pnpm run export:ios` before and after the
   change, and compare the SHA-256 of the exported bundles.
2. If both bundles are identical, the shipped packages have not changed. Update
   only the two input hashes in both manifests.
3. If a bundle differs, review its package contributors and their licence files,
   then update the whole profile.

`pnpm run test:quality` fails while a recorded hash is out of date.

For [Android NDK r27b](https://github.com/android/ndk/releases/tag/r27b)
(`27.1.12297006`), the official `darwin-x86_64` and `linux-x86_64` archives
contain identical bytes for all seven reviewed inputs and 1,022 pinned headers.
The current SDK58 ARM64 compile uses 1,021 of these, including PCH dependencies;
the guard also retains the previously reviewed `stack` header.
These include the system and Clang headers used by the arm64 signer’s C/JNI build.
CI reads the NDK selected by that build from its CMake cache. The notice guard
checks both host layouts against the same SHA-256 hashes. A different NDK
revision or host layout requires a new review.

Android builds Expo Modules Core and JSI from source through
`expo-build-properties` and its `buildExpoModulesCoreFromSource` option. The
release notice review binds those libraries to the local build outputs and the
reviewed NDK.

## Runtime attribution

The runtime build lists the packages that contribute to the host and embeds their
original notices in `host.js`. Noble and nostr-tools supply licenses in their
packages. Six MIT packages omit a license file from their published tarballs.
The build uses the following upstream originals for those exact versions:

- `@kehto/acl@0.18.0`, `@kehto/firewall@0.5.0`, `@kehto/runtime@0.22.0`,
  `@kehto/services@0.20.0` and `@kehto/shell@0.20.0` share the Kehto license.
  Selected source-map contents match the [recorded Kehto revision](https://github.com/kehto/web/tree/f031d5d2264d047cd40e2524bf12b7f68c74caa6).
  Its contributors subsequently approved MIT licensing for their contributions
  to the repository. [Supplier approval](https://github.com/kehto/web/pull/439) · [Original license](https://github.com/kehto/web/blob/2fe6a3080e2cb8b772bd6eb18c550ea44a7fe01b/LICENSE).
- `@napplet/core@0.31.1` uses the napplet license. All four files in its published
  source map match the [recorded napplet revision](https://github.com/napplet/web/tree/8b6a3ca6bf00d369b9299528c02cdf373a7618ed/packages/core).
  The project added the missing repository license to supply the grant for its
  published MIT packages. [Supplier decision](https://github.com/napplet/web/pull/211) · [Original license](https://github.com/napplet/web/blob/1df6dc87e5eee7257af41efb6247d47ec019e3d8/LICENSE).

Both license commits descend from the recorded source revisions. The runtime
preserves the upstream license bytes in [its notice sources](../runtime/notices/).
The source-map comparisons establish the stated source matches. They do not
establish reproducibility of the compiled packages. The shipped inventory
includes build tools only when their code contributes to the product.

The v0.5.0 Resource reader adds the maintainer-approved `@msgpack/msgpack@3.1.3`
ISC original to each mobile package. The direct `@noble/hashes@2.0.1` use is
covered by its existing MIT original. Both Metro maps contain 59 contributor
identities, with 56 supplied files and four shared-original mappings. The
Hashtree decoder and key derivation run in the trusted React Native shell.

The Expo 58.0.24 update refreshed both main JavaScript inventories from
production Metro exports: 58 package identities, 55 supplied original files and
four shared-original mappings. The exports no longer include six development
logging contributors. Both installed `@noble/ciphers` versions retain their
original licenses. Dependency metadata and bundle/source-map digests are bound
in each manifest.

The pinned-napplet Home change re-exported both production JavaScript bundles
after the development-only Hono overrides. All 58 contributor identities,
55 original notice files and four shared-original mappings remain unchanged.
The manifests bind the new exports and dependency-input fingerprints.

The Android archive inventory was refreshed for five Expo AAR versions. The
SQLite AAR contains newly built native bytes with the same recorded SQLite
source ID; its vendored C/header files and notice ranges remain byte-identical.
The native library and enclosing archive hashes bind the new selected artifact.
A reproducible upstream build requires separate evidence.

## Checks

From the repository root with the pinned toolchains installed:

```sh
pnpm run test:native-codec-patches
node --test tests/native/codecs/android-notices.cjs tests/native/codecs/archive-notices.cjs tests/native/codecs/cpp-notices.cjs tests/native/codecs/compiler-notices.cjs
pnpm run test:native-webp
pnpm run test:native-dav1d
python3 modules/signer-core/tests/run-host.py
```

The codec integration and notice tests check actual hooks and adversarial changes.
The WebP/dav1d suites additionally need their documented native source/toolchain
inputs. Signer tests verify the vendored file set and hashes before compiling.
These tests do not replace inspecting the final Android and iOS products.

## Final distribution review

For each final artifact, bind the source tree, package locks, native resolution,
compiler/toolchain and product digests. Then:

1. Map linked and embedded code to the actual component inventory, including
   React Native, Hermes, image codecs, compression, SQLite and signing libraries.
2. Reconcile native and JavaScript inventories. Identify third-party components
   inside prebuilt binaries separately from their wrapper package declarations.
3. Inspect both final packages for applicable original licenses and NOTICE
   material, preserving required copyright and attribution.
4. Review unresolved source/attribution gaps and refresh affected manifests after
   any dependency or packaging change. Retain original evidence and report a new
   result for the new product.

BUILD-01 and final app-wide notice acceptance remain open. Historical package
counts and source-map matches establish their own scope, not complete licensing,
security or reproducibility of a new release.
