import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';

const root = createRequire(new URL('../../package.json', import.meta.url));
const expo = createRequire(root.resolve('expo/package.json'));
const cli = createRequire(expo.resolve('@expo/cli/package.json'));
const quality = createRequire(new URL('../../tools/quality/package.json', import.meta.url));
const scanner = createRequire(quality.resolve('aislop'));

for (const [name, consumer] of [
  ['Expo', createRequire(cli.resolve('@expo/spawn-async'))],
  ['AISlop', createRequire(scanner.resolve('@modelcontextprotocol/sdk/client/stdio.js'))],
]) {
  test(name + ' resolves a batch argument encoder that rejects line breaks', () => {
    const escape = consumer('cross-spawn/lib/util/escape');
    assert.equal(escape.batchArgument('two words'), '"two words"');
    for (const lineBreak of ['\r', '\n']) {
      assert.throws(() => escape.batchArgument('first' + lineBreak + 'second'), TypeError);
    }
  });

  test(name + ' passes individual arguments to a child process', () => {
    const spawn = consumer('cross-spawn');
    const args = ['room name', '', 'two "words"'];
    const child = spawn.sync(process.execPath, ['-p', 'JSON.stringify(process.argv.slice(1))', ...args],
      {encoding: 'utf8'});
    assert.ifError(child.error);
    assert.equal(child.status, 0);
    assert.deepEqual(JSON.parse(child.stdout), args);
  });
}
