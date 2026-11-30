#!/bin/sh
set -eu
root=$(cd "$PODS_TARGET_SRCROOT/../../.." && pwd)
manifest="$root/native/fips/Cargo.toml"
export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PODS_BUILD_DIR/hypergolic-fips-target}"
export CARGO_INCREMENTAL=0
export IPHONEOS_DEPLOYMENT_TARGET=18.4
python3 "$root/native/fips/prepare.py"
targets=""
features=
if [ "${HYPERGOLIC_MYCO_PROBE:-0}" = 1 ]; then features=--features=myco-interop-probe; fi
set --
for arch in $ARCHS; do
  case "$PLATFORM_NAME/$arch" in
    iphoneos/arm64) target=aarch64-apple-ios ;;
    iphonesimulator/arm64) target=aarch64-apple-ios-sim ;;
    iphonesimulator/x86_64) target=x86_64-apple-ios ;;
    *) echo "Unsupported FIPS Apple build target $PLATFORM_NAME/$arch" >&2; exit 1 ;;
  esac
  python3 "$root/native/fips/toolchain.py" cargo build $features --locked --release --target "$target" --lib --manifest-path "$manifest"
  targets="$targets $target"
  set -- "$@" "$CARGO_TARGET_DIR/$target/release/libhypergolic_fips.a"
done
mkdir -p "$BUILT_PRODUCTS_DIR"
xcrun lipo -create "$@" -output "$BUILT_PRODUCTS_DIR/libhypergolic_fips.a"

# The resource bundle target is an input to this phase and is copied into the app by CocoaPods.
python3 "$root/native/fips/notices.py" "$BUILT_PRODUCTS_DIR/HypergolicFipsNotices.bundle" $targets
