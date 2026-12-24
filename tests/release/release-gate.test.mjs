import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const workflow = name => readFile(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8');

test('a release needs CI and an Xcode 27.1 iPhone build for its exact commit', async () => {
  const release = await workflow('release-android');
  for (const [name, filter] of [['check', 'event=push'], ['ios-release-toolchain', 'branch=main']]) {
    const query = `actions/workflows/${name}.yml/runs?head_sha=$GITHUB_SHA&${filter}&per_page=1`;
    assert(release.includes(query), name);
  }
  assert.equal(release.match(/test "\$conclusion" = success/g).length, 2);
  const shipping = await workflow('ios-release-toolchain');
  assert.match(shipping, /uses: \.\/\.github\/workflows\/ios-compile\.yml\n    with:\n      runner: xcode-27\n      xcode: '27\.1'\n      sdk: '27\.1'\n/);
  assert.doesNotMatch(shipping, /pull_request|continue-on-error|\n    if:/);
});

test('both iPhone builds check the Xcode and SDK they were given', async () => {
  const build = await workflow('ios-compile');
  assert.match(build, /test "\$\(xcodebuild -version \| head -n 1\)" = "Xcode \$XCODE"/);
  assert.match(build, /test "\$\(xcrun --sdk iphoneos --show-sdk-version\)" = "\$IPHONE_SDK"/);
  assert.match(await workflow('check'), /uses: \.\/\.github\/workflows\/ios-compile\.yml\n/);
});
