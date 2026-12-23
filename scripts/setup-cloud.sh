#!/usr/bin/env bash
# Prepares a Debian or Ubuntu cloud container for this repository: the pinned Node,
# JDK 17, the three dependency installs and the Android SDK. It writes the paths to
# ~/.hypergolic-env, so load that file before using the tools:
#   . ~/.hypergolic-env
# Options: --no-android skips the SDK, which needs about 4 GB of disk.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tools="$HOME/.cache/hypergolic-tools"
android=true
if [[ "${1:-}" == --no-android ]]; then android=false; fi
[[ "$(uname -s)" == Linux ]] || { echo 'This script is for Linux cloud containers. See docs/development.md.' >&2; exit 1; }

# Each version below is pinned with the publisher's checksum.
node_version="$(cat "$root/.nvmrc")"
case "$(uname -m)" in
  x86_64) node_platform=linux-x64; node_sha=2f2c0da162318f0de47665410c7c8c2ed3d36c8f3105de4bbc61176c70a7cbf2 ;;
  aarch64) node_platform=linux-arm64; node_sha=5f4ddab610c1ab2016b3c227cebdbf6d9495161487e4739c7b90090595f465f7 ;;
  *) echo "Unsupported processor: $(uname -m)" >&2; exit 1 ;;
esac
sdk_tools=commandlinetools-linux-17093898_latest.zip
sdk_tools_sha=c71a5ad028f8cd0ed744b0876beb0007f93d082a7ba3e215685bb2b6420da9d3

fetch() {
  curl --fail --silent --show-error --location --retry 3 --output "$2" "$1"
  echo "$3  $2" | sha256sum --check --quiet
}

mkdir -p "$tools"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

node_home="$tools/node-v$node_version-$node_platform"
if [[ ! -x "$node_home/bin/node" ]]; then
  echo "Installing Node $node_version"
  fetch "https://nodejs.org/dist/v$node_version/node-v$node_version-$node_platform.tar.xz" "$scratch/node.tar.xz" "$node_sha"
  tar -xJf "$scratch/node.tar.xz" -C "$tools"
fi

java_home="$(compgen -G '/usr/lib/jvm/java-17-openjdk-*' | head -n 1 || true)"
if [[ ! -x "$java_home/bin/javac" ]] || ! command -v clang > /dev/null || ! compgen -G '/usr/lib/llvm-*/lib/clang/*/lib/linux/libclang_rt.asan*' > /dev/null; then
  echo 'Installing JDK 17 and Clang'
  run_root=()
  if [[ "$(id -u)" != 0 ]]; then run_root=(sudo); fi
  "${run_root[@]}" apt-get update -qq
  runtime="$(clang -dumpversion 2> /dev/null | cut -d. -f1 || true)"
  "${run_root[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
    openjdk-17-jdk-headless clang unzip "libclang-rt-${runtime:-18}-dev" > /dev/null
  java_home="$(compgen -G '/usr/lib/jvm/java-17-openjdk-*' | head -n 1)"
fi

sdk="$tools/android-sdk"
cat > "$HOME/.hypergolic-env" <<ENV
export JAVA_HOME=$java_home
export ANDROID_HOME=$sdk
export ANDROID_SDK_ROOT=$sdk
export PATH=$node_home/bin:$java_home/bin:$sdk/platform-tools:\$PATH
ENV
# shellcheck source=/dev/null
. "$HOME/.hypergolic-env"

cd "$root"
if ! command -v pnpm > /dev/null; then corepack enable --install-directory "$node_home/bin" pnpm; fi
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# Nothing can answer a prompt here.
export CI=true
echo 'Installing the root, runtime and quality dependencies'
pnpm install --frozen-lockfile
pnpm run runtime:install
pnpm run quality:install

if $android; then
  manager="$sdk/cmdline-tools/latest/bin/sdkmanager"
  if [[ ! -x "$manager" ]]; then
    fetch "https://dl.google.com/android/repository/$sdk_tools" "$scratch/sdk-tools.zip" "$sdk_tools_sha"
    unzip -q "$scratch/sdk-tools.zip" -d "$scratch"
    mkdir -p "$sdk/cmdline-tools"
    mv "$scratch/cmdline-tools" "$sdk/cmdline-tools/latest"
  fi
  echo 'Installing the Android SDK packages from docs/development.md'
  (yes || true) | "$manager" --licenses > /dev/null
  "$manager" --install platform-tools 'platforms;android-37.0' 'build-tools;37.0.0' 'build-tools;36.0.0' \
    'ndk;27.1.12297006' 'cmake;3.22.1' > /dev/null
  # Maven Central refuses many shared cloud addresses, so Gradle uses Google's copy of it.
  mkdir -p "$HOME/.gradle/init.d"
  cp "$root/scripts/maven-mirror.init.gradle" "$HOME/.gradle/init.d/hypergolic-maven-mirror.init.gradle"
fi

echo 'Setup finished. Run: . ~/.hypergolic-env && pnpm run verify'
