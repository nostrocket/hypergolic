# Android release candidates

Production packages use `space.hypergolic` on Android and iOS. Android
release candidates target ARM64. `app.json` supplies the version and Android
version code, which also sets the iOS build number. The Android release command
uses GitHub Actions and Gradle and requires no Expo or EAS account.

Expo configuration defaults to production. The `start`, `android`, `ios`,
`prebuild:android`, `prebuild:ios` and `build:tester` scripts use the development
variant and the separate `org.nostrocket.hypergolic.dev` application ID.
`prebuild:android:production` and `prebuild:ios:production` generate the production
project; the release command uses the first. For a direct development Expo or Gradle
command, set `HYPERGOLIC_VARIANT=development` in the environment.

New production identities start with an empty workspace and Discover. The
production runtime includes Discover and NAP Support. Development builds also
include the test napplets, fixture publishing and native signer checks.
Verified published napplets can open in both variants.

## Production signing identity

Production APKs must use the existing owner-held key with alias `hypergolic`.
Its SHA-256 certificate fingerprint is pinned in `config/android-release.json`:

```text
F4:76:9A:85:46:1B:D3:F3:36:CF:1B:B7:45:46:F1:6E:98:ED:4B:1E:8F:A4:D2:16:FD:E7:BB:C2:E4:B4:34:1A
```

Use this same keystore for future updates and for GitHub, website and Zapstore
APKs. Keep its encrypted backup and password-manager record. Losing the key
prevents ordinary updates to existing installations.

To inspect the existing certificate, use your keystore's actual path:

```sh
keytool -list -v -keystore "$HOME/.config/hypergolic/signing/android-release.p12" \
  -alias hypergolic
```

Let `keytool` prompt for the password; do not put it in shell history or chat.
The configured fingerprint is public and stored without colons as 64 lowercase
hexadecimal characters. The keystore and passwords remain private. The signer
verifies the APK against this pinned certificate before accepting the candidate.

Create the GitHub environment **android-release**, restrict its deployment
branches to `main`, and configure a required maintainer reviewer. Add:

| Environment secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Base64 encoding of the complete keystore file |
| `ANDROID_KEY_ALIAS` | `hypergolic` |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_PASSWORD` | Key password (same for this PKCS12 key) |

Enter secrets through GitHub's secret settings or the GitHub CLI's stdin/file
support. Never add them to source, Notes, logs or APK attachments. Environment
protection is repository configuration; merging the workflow does not create
reviewer rules or secrets automatically. Review source and workflow changes
before approving access to that environment.

## Candidate process

1. Merge the reviewed source, fingerprint and version into `main`. Wait for the
   **CI** and **iPhone build on Xcode 27.1** workflows to succeed for that exact
   commit. If GitHub drops the iPhone build before it starts, rerun it.
2. Manually run **Android release candidate** on `main`. Other branches and forks
   cannot run its build job. A concurrent candidate run waits rather than
   interrupting an in-progress signer.
3. The build job installs frozen dependencies and produces a fresh unsigned APK
   without signing secrets. The protected signing job runs on a separate runner,
   installs no application dependencies, verifies the source receipt and signs.
4. The final job gets repository-write access and creates a **draft** release
   named for the version, such as `v0.7.1`, containing the signed APK, `SHA256SUMS` and `build.json`. It cannot
   replace an existing release or reuse an existing tag. A draft is not an anonymous download channel.
5. Test those exact bytes without Metro. Download `build.json` from the draft and run
   `node scripts/release-record.mjs new build.json`. This creates a
   [release record](releases/README.md) with the APK's SHA-256 and ten journeys.
   Try each journey on a phone and fill in its result, device, OS and date.
   Preserve identity-bearing installations. Merge the record into `main`.
   `node scripts/release-record.mjs report build.json` lists what is still
   missing. The workflow puts the same list in its summary and in the draft notes.
   A journey without a result, or one that failed, does not block the workflow. The
   maintainer decides whether to publish, and the record keeps that visible.
6. Finish release notes and notice review, remove the journey list from the notes, then explicitly publish the accepted
   draft. Publication is a separate maintainer action. Distribute the same APK
   and checksum through all channels; never rebuild after acceptance.

If a candidate needs changing, update the version/versionCode as appropriate
and create a new candidate. Published updates always increase versionCode and
retain the application ID and signing certificate. Existing drafts need explicit
maintainer reconciliation; the workflow will not overwrite their assets.

The packaging checks require clean committed source, matching package/config
versions, the production Expo config embedded in the APK, ARM64-only native
libraries, non-debug/non-test flags, the reviewed permission set, packaged notice
manifests, 16 KB ELF segment/RELRO alignment, ZIP alignment, a valid signature and the
registered certificate. The receipt binds the commit, unsigned input digest and
final APK digest. These checks do not establish reproducible builds or complete
product, licensing or security acceptance. See [native notices](native-dependency-notices.md)
for remaining attribution review, and [testing](testing.md) for open acceptance.

The build also stops if an Android library or the Gradle download differs from its
[committed checksum](development.md#android-library-checksums).

## Local packaging

Use the pinned [development toolchain](development.md), including Android Build
Tools **36.0.0** alongside **37.0.0**, and install frozen root/runtime dependencies.
Use new output directories outside the checkout; a dirty source tree or existing
output directory is rejected.

```sh
pnpm run test:release
pnpm run build:release /absolute/private/path/candidate-unsigned
```

For signing, provide `HYPERGOLIC_KEYSTORE_PATH`, `HYPERGOLIC_KEY_ALIAS`,
`HYPERGOLIC_KEYSTORE_PASSWORD` and `HYPERGOLIC_KEY_PASSWORD` through your private
secret manager or non-echoing terminal input. The keystore must be outside the
checkout. With those values in the environment:

```sh
pnpm run sign:release /absolute/private/path/candidate-unsigned /absolute/private/path/candidate-signed
```

The signer passes password values only to `apksigner sign` through environment
variables, never command-line arguments. Exit the private shell or unset them
when finished. The build subprocess environment excludes signing credentials,
repository tokens and inherited Node/Expo overrides. Do not run concurrent
Android prebuild/Gradle jobs; release and tester packaging share a build lock.
Existing `build:tester` remains for interactive development previews.

## Distribution

Signed Android releases are published on
[GitHub Releases](https://github.com/nostrocket/hypergolic/releases), and the
[website](https://hypergolic.sh) links to them. GitHub Releases can also serve as
the source for Obtainium. There is no separate binary host.

Zapstore listings use the [Zapstore publisher flow](https://zapstore.dev/docs/publish)
and the project's Nostr publisher identity. APK signing and Nostr catalog signing
are separate keys. Publish a listing only after the accepted GitHub APK is public.

iOS App Store packaging and full iOS acceptance remain open.
