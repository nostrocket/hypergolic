# Development

Use pnpm with the tracked lockfiles. Native modules require local Android/iOS
builds. Generated `android/` and `ios/` directories are ignored; keep permanent
changes in app configuration, config plugins and modules.

## Toolchain

| Component | Repository pin or requirement |
| --- | --- |
| Node / pnpm | 24.20.0 / 10.34.5 |
| Expo / React Native / React | 58.0.24 / 0.88.1 / 19.3.0 |
| Java | Temurin 17.0.20.1+1 for releases (CI notation `17.0.20+101`); other CI jobs use the runner's Temurin 17 |
| Android SDK / Build Tools | Compile API 37 with 37.0.0, target API 36 |
| Gradle / Android Gradle Plugin | 9.4.1 / 9.2.1 |
| Android NDK / CMake | 27.1.12297006 / 3.22.1 |
| FIPS for Nearby | Rust 1.98.1 with the mobile target and rust-docs |
| iOS | Mac with full Xcode and CocoaPods; deployment target iOS 18.4 |

The manifests, lockfiles and config plugins own package and native dependency
versions. Releases need a passing build with Xcode 27.1; other CI builds use Xcode
26.6. Local `.tools/` helpers are optional and absent from a fresh clone. Configure `JAVA_HOME`, `ANDROID_HOME` and `PATH` for your installed tools.

The `start`, `android`, `ios`, `prebuild:android` and `prebuild:ios` scripts build
the development app, which has a separate application identifier. Direct Expo,
CocoaPods and Gradle commands default to production, so set
`HYPERGOLIC_VARIANT=development` for them too. Use `prebuild:android:production`
or `prebuild:ios:production` only for release work.

## Install

Run from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm run runtime:install
pnpm run quality:install
```

In a Linux cloud container, `scripts/setup-cloud.sh` installs Node, JDK 17, these
dependencies and the Android SDK. Add `--no-android` to skip the SDK. It writes the
paths to `~/.hypergolic-env`; load that file in each shell. It does not install the
Rust toolchain for [Nearby](../native/fips/README.md).

The root, runtime, quality tools and individual lab projects use separate
lockfiles. Install each lab in its own directory before running its tests.
Frozen installs preserve the reviewed graph, patches and package-resolution
policy. Do not replace lockfiles or bypass policy to make installation succeed.

The Android release candidate and both native CI builds include FIPS. For a local
standalone build with Bluetooth discovery, follow the [Nearby build instructions](../native/fips/README.md) before prebuild.

## Android

Install the SDK components above and make `adb` available. Start an emulator or
connect a development device:

```sh
pnpm run prebuild:android
pnpm run android
```

The Debug app needs Metro. For an unsigned standalone ARM64 development build:

```sh
export HYPERGOLIC_VARIANT=development
pnpm run prebuild:android
cd android
./gradlew assembleRelease --no-daemon -PreactNativeArchitectures=arm64-v8a
cd ..
```

On Windows, use `gradlew.bat`. The output is
`android/app/build/outputs/apk/release/app-release-unsigned.apk`. It embeds
JavaScript and must be signed before installation. Local Android builds do not
require EAS or an Expo account; Gradle and package registries remain dependencies.

### Android library checksums

Prebuild copies `native/gradle/verification-metadata.xml` into `android/gradle/`,
pins the checksum of the Gradle download and removes the JitPack repository.
Gradle then stops when a library, plugin or metadata file is missing from that list
or its bytes differ. A mismatch on an unchanged version may mean a tampered file.
Do not regenerate the list to clear it before you know the cause.

After changing Expo, React Native, a native library or the Android Gradle Plugin,
start from the reviewed list and add the new files:

```sh
pnpm run prebuild:android
cd android
./gradlew --write-verification-metadata sha256 assembleRelease assembleDebug \
  -PreactNativeArchitectures=arm64-v8a,x86_64
cp gradle/verification-metadata.xml ../native/gradle/
cd ..
```

The Gradle Plugin Portal and Maven Central publish different descriptions of a few
Kotlin plugins, so those entries have an `also-trust` checksum. Review the diff, and delete the entries for versions that are no longer used. Gradle
records only your own system's `aapt2` file, so add the `linux`, `osx` and `windows`
checksums that [Google Maven](https://maven.google.com/web/index.html#com.android.tools.build:aapt2)
publishes for the same version. For a new Gradle version, take the binary checksum
from [Gradle's release checksums](https://gradle.org/release-checksums/) and update
`plugins/withVerifiedGradle.cjs`. See Gradle's
[dependency verification guide](https://docs.gradle.org/current/userguide/dependency_verification.html).

## iOS development

Select full Xcode and generate the native project:

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export HYPERGOLIC_VARIANT=development
pnpm run prebuild:ios
cd ios
pod install
cd ..
```

Prebuild copies the reviewed `native/ios/Podfile.lock` into `ios/`, so `pod install`
uses its versions. CI runs `pod install --deployment`, which stops if the result would
differ from that file. After changing Expo, React Native, a pod or a podspec, let the
`ios-compile` job fail once. It resolves the pods again, shows the difference and
uploads `resolved-podfile-lock`. Review it and commit it as `native/ios/Podfile.lock`.
The lockfile checks podspecs. It does not checksum the source archives they point to.

Run CocoaPods from `ios/`: the autolinker resolves
`Podfile.properties.json` relative to its working directory. App configuration
builds the selected native dependencies from source and applies tracked codec
patches and notice guards. Keep those hooks intact.

For a physical iPhone, pair it with Xcode, enable Developer Mode and select a
development team for the Hypergolic target in `ios/Hypergolic.xcworkspace`.
Then run:

```sh
pnpm run ios --device
```

Keep Metro running and reachable from the phone for a Debug build. The normal
app requires a physical iPhone for protected identity storage. Public-identity
Simulator fixtures have separate entry points and cannot prove physical key
protection or OS authentication. See the [native harnesses](../tests/native/README.md).

## Simulator and emulator testing

These steps let an agent or developer drive the iOS Simulator and an Android
emulator without a physical phone. They cover UI journeys only. The Simulator has
no Data Protection and neither target has Bluetooth, so neither proves key
protection, OS authentication or radio behavior; those stay physical-device gates.

### One-time Mac setup

```sh
brew install openjdk@17
brew install --cask android-commandlinetools
export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export ANDROID_SDK_ROOT=$ANDROID_HOME
yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --licenses
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" platform-tools emulator \
  "platforms;android-37.0" "build-tools;37.0.0" "ndk;27.1.12297006" \
  "system-images;android-35;google_apis;arm64-v8a"
"$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n hypergolic-api35 \
  -k "system-images;android-35;google_apis;arm64-v8a" -d pixel_8
```

Pick the platform, build-tools and NDK versions from
`node_modules/react-native/gradle/libs.versions.toml`. Allow roughly 10 GB, plus
a Gradle cache. The emulator refuses to start unless free disk is about 1.2 times
the AVD data partition (`disk.dataPartition.size` in the AVD's `config.ini`).

Android Studio is not needed. Use `adb -s emulator-5554` for every command: a
physical phone may be attached at the same time and must not be touched.

### Android emulator

```sh
"$ANDROID_HOME/emulator/emulator" -avd hypergolic-api35 -no-window -no-audio \
  -gpu swiftshader_indirect -no-snapshot-save &
cd android && HYPERGOLIC_VARIANT=development ./gradlew assembleDebug \
  -PreactNativeArchitectures=arm64-v8a && cd ..
adb -s emulator-5554 install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s emulator-5554 reverse tcp:8081 tcp:8081
HYPERGOLIC_VARIANT=development pnpm exec expo start --port 8081 &
adb -s emulator-5554 shell am start -n org.nostrocket.hypergolic.dev/.MainActivity
adb -s emulator-5554 exec-out screencap -p > shot.png
adb -s emulator-5554 shell input tap X Y
```

Generated `android/local.properties` needs `sdk.dir=$ANDROID_HOME`. The emulator
camera shows a virtual scene, so QR scanning screens render but cannot scan.

### iOS Simulator

The normal app refuses the Simulator (`Use a physical iPhone`). For test builds
only, install pods with `HYPERGOLIC_SIMULATOR_IDENTITY=1`. That defines a Swift
condition which lets the identity store run on the Simulator and accepts a missing
data-protection attribute there and on the upload records. Without those records the
app keeps every background napplet loaded, in case one has an unresolved upload.
The flag is guarded by `#error`, so a device build with it fails to compile. Without
the variable the production checks are unchanged.

The app must also be ad-hoc signed, or the Simulator keychain returns an
entitlement error and the app shows `Your identity needs attention`.

```sh
export LANG=en_US.UTF-8 DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
cd ios
HYPERGOLIC_SIMULATOR_IDENTITY=1 HYPERGOLIC_VARIANT=development pod install
xcodebuild -workspace Hypergolic.xcworkspace -scheme Hypergolic -configuration Release \
  -destination "id=$UDID" -derivedDataPath "$DERIVED" \
  CODE_SIGN_IDENTITY="-" CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=NO build
xcrun simctl install "$UDID" "$DERIVED/Build/Products/Release-iphonesimulator/Hypergolic.app"
xcrun simctl launch "$UDID" org.nostrocket.hypergolic.dev
xcrun simctl io "$UDID" screenshot shot.png
```

Release embeds the JavaScript, so Metro is not needed. Run `pod install` again
without the variable before building for a device. Inputs can also be sent with
Claude Code's iOS Simulator tool (tap, swipe, text, screenshot).

## Quality gates

```sh
pnpm run check
pnpm run export:android
pnpm run export:ios
```

`check` runs TypeScript, pinned-SDK compatibility and Expo Doctor, React Doctor, aislop and an audit of
every tracked pnpm lockfile. An audit finding can come from a new advisory rather
than your change; the output names the package and the fixed version. A successful export is a JavaScript bundle, not an installable
native build. Report each result and any blocked or skipped stage separately.

Both final React Doctor and aislop scores must reach 100/100 without hiding
findings. The standard local React Doctor command disables telemetry and its
scoring service; clean local diagnostics do not provide a numeric score.
CI obtains numeric scores. The aislop score excludes Python files, because aislop
lints them only on machines that have `ruff`. See the
[patch and exception record](dependency-patches.md).

`check` does not run behavioral tests. `pnpm run verify` runs the typecheck, every
`test:*` suite that needs no device and the native proofs that run on Linux. Name
checks to run fewer:

```sh
pnpm run verify
pnpm run verify test:shell test:security
```

Its last lines list what passed, failed and did not run. CI's `shared-behavior` job
runs the same command.

`test:shell` includes the review screens: signing, routing, launch, update and
list or message permissions. `tests/review-screens/harness.mts` compiles the
shipped screens with the esbuild copy in `runtime/node_modules`, so run
`pnpm run runtime:install` first. React Native's own renderer runs them, and
`native.mjs` stands in for the platform. When a review screen changes, test what
it shows, each decision, and that approval waits until the dialog is visible.
These tests do not cover layout, native dialogs or screen readers.

Browser runtime checks use:

```sh
pnpm --dir runtime exec playwright install chromium webkit
pnpm run runtime:test
```

Native harnesses require the prerequisites and explicit targets in their local
READMEs. Inspect their documented effects before running them. Use fresh evidence
directories and disposable test identities. Keep private evidence out of Git.
Native/config-plugin changes need regeneration and compilation on each affected
platform, plus focused boundary tests. Compiles, browser tests and Simulator
results do not close full native device acceptance.

## Production Android release

See [Android release candidates](android-release.md) for the production variant,
permanent signing-key setup, verified APK packaging and draft GitHub workflow.

## Tester APK command

On macOS or Linux, install Android Build Tools 36.0.0 alongside 37.0.0. The
tester command uses 36.0.0 for alignment, signing and verification. Supply an
existing signing keystore outside this checkout:

```sh
export HYPERGOLIC_KEYSTORE_PATH="/absolute/private/path/hypergolic-tester.jks"
pnpm run build:tester --check
pnpm run build:tester
```

Set `HYPERGOLIC_KEY_ALIAS` if the keystore contains multiple keys. Password entry
is interactive. `--check` verifies configuration and tool availability without
building or unlocking the key. `--help` describes the supported options. Do not
run concurrent Android prebuild or Gradle jobs while this command owns the build.

Each successful run creates a new directory under `.tools/tester-apks/` with the
signed ARM64 Release APK, `SHA256SUMS` and a `build.json` receipt. The command
verifies app identity, version, permissions, signature and alignment. It does not
create a signing key, increment versions, install, upload or run the full quality
and acceptance gates.

Keep the app ID and signing key stable for updates; increment
`expo.android.versionCode` before distribution. Cold-launch the exact signed APK
with Metro stopped and verify the intended workflow before sharing. Preserve
identity-bearing installations and their data. Packaging is separate from product
and security acceptance. Run `pnpm run test:tester` for the packaging command's
controlled contract tests.

## Dependency provenance

Keep native patches, immutable upstream pins, packaged license originals and
source/notice guards with their owning implementation. Changing a codec or native
dependency needs actual native regeneration; exporting JavaScript is insufficient.
The [dependency notices](native-dependency-notices.md) and
[patch record](dependency-patches.md) explain current bindings and remaining review.

## Continuous integration

The checked-in workflow runs on pushes, pull requests and manual dispatch. It
checks shared behavior, code quality and dependency advisories in separate jobs, builds both JavaScript
exports, compiles unsigned Android and iPhoneOS Release products, and checks the
runtime plus all seven independently locked labs. Browser and conformance coverage
vary by lab; see their manifests.

The README’s Tests badge combines the shared, runtime and seven lab jobs on
`main`. The score badges read a completed measurement for that commit from
the public Actions checks. The linked run lists each measurement and rerun. A
complete scan can report a score below 100. An incomplete scan shows
`unavailable`. The `quality` job requires both scores to reach 100 with zero
findings. The `advisories` job audits every lockfile and lists what it finds. To run the same scans locally after installing the
root, runtime and quality dependencies, use a fresh evidence file outside the
checkout.

```sh
node scripts/run-quality.mjs "$PWD" "$(mktemp -d)/quality.json"
```

The iOS compile verifies its Xcode and SDK versions before compiling the unsigned
iPhoneOS Release build. `ios-compile.yml` defines the steps. CI runs them on
`macos-26-intel` with Xcode 26.6, because runners with Xcode 27.1 are scarce. On
`main`, `ios-release-toolchain.yml` also runs them on `xcode-27` with Xcode 27.1, and
the Android release workflow requires that run to pass for the exact commit. Check it
after merging native iOS changes. If GitHub drops it before it starts, rerun it. Final iOS
acceptance also requires the signed-device journeys in the [test plan](testing.md).

A separate workflow, `android-emulator.yml`, installs the standalone development
app on a disposable Android 15 emulator and runs one short journey: cold
launch with a new identity, typing in UX Lab, saved napplet data, the signing
review, then a restart that must keep the identity and the data. In the signing
review it opens the details, declines, leaves the app, pauses and approves once.
Last, it opens more napplets than can stay loaded: an idle one must be unloaded
and say so on return, and one with unsaved work must keep it.
It reports only, and `main` does not require it until it has proved stable. The
`android-emulator-journey` artifact holds the screenshots and device log. To run
the same journey on your own disposable emulator, cut the emulator off from the
internet, install the app and run:

```sh
python3 -B tests/native/launch_journey.py --output "$(mktemp -d)"
```

The workflow then installs the app again and runs `tests/native/key_journey.py`: the
first-run choices, an encrypted backup with its password, file, share and copy steps,
the private key panel, recovery from a damaged and a missing vault, a second
identity, and a backup made by nostr-tools. It sets a screen lock and damages the
stored vault, so it needs a disposable emulator that allows `adb root` (a Google APIs
image, not a Google Play one) and a new installation. Backups are checked with
nostr-tools, which shares no code with the app.

The approved test note is a real signed event. The workflow therefore runs the
emulator in a network namespace that has no route out, and the script refuses to
start while the emulator can reach the internet. Airplane mode is not enough: an
emulator stays connected.

`ios-simulator.yml` runs the same signing review, unloading and key steps in the whole
app on an iPhone Simulator, with the simulator identity build described above and
simulated Face ID. It runs when the review, the key screens, card unloading or their
tests (`SigningReviewTests.swift`, `KeyJourneyTests.swift`, `MemoryReleaseTests.swift`)
change, reports only, and
keeps its screenshots in the `ios-signing-review` artifact. The workflow blocks
the Mac's network while the test runs, and deletes the Simulator before the
network returns. The test also refuses to start while the internet is reachable.

An emulator or Simulator pass does not cover protected hardware keys, screen-capture blocking
or anything else that needs a phone.

## Test a pre-release napplet in the installed development shell

Use one Hypergolic installation per device (`org.nostrocket.hypergolic.dev`).
Upgrade it in place with the same signing identity. Use a disposable test account.
For a private Studio build, export the HTML and its unsigned kind 35129 manifest
with a matching `x` hash. From this checkout, prepare a fresh directory and run

```sh
out=$(mktemp -d)
node scripts/prepare-development-snapshot.mjs index.html unsigned.json "$out"
file=$(find "$out" -name '*.napplet.json')
```

The command prints a standard `nevent` and writes one file (at most 1 MiB).
It signs a [kind 5129 snapshot](https://github.com/dskvr/nips/blob/c56ab13d448b9995db58885813e9901569a96218/5D.md#manifest)
with a disposable local key, preserving the HTML bytes and capability requests.
It drops the named coordinate and server hints. Nothing is published.
Each run has a fresh identity and separate storage. Reuse the same file and link
for recovery tests.

Copy the file to the development app. For the Android emulator, use

```sh
dir=/sdcard/Android/data/org.nostrocket.hypergolic.dev/files
adb -s emulator-5554 shell mkdir -p "$dir"
adb -s emulator-5554 push "$file" "$dir/"
adb -s emulator-5554 shell sha256sum "$dir/$(basename "$file")"
shasum -a 256 "$file"
```

For a physical Android device substitute the verified phone serial. For an
iPhone set `DEVICE` to the connected device identifier and run

```sh
xcrun devicectl device copy to --device "$DEVICE" --domain-type appDataContainer \
  --domain-identifier org.nostrocket.hypergolic.dev --source "$file" \
  --destination "Documents/$(basename "$file")"
```

Confirm the copy before pasting the printed link into Settings → Open a napplet.
A missing file allows an ordinary public lookup of that event ID. A malformed
file fails locally. Review the signer, HTML hash and requested permissions.
The file supplies only the event and bytes. Normal verification, consent,
cache and isolation still apply. An opened napplet can use its permitted network
access. This exercises neither public relay and blob delivery nor named updates.
After testing remove only the staged file and any disposable test workspace
entry you created. Cached copies can reopen independently of the file.
