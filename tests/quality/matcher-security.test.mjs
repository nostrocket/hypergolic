import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const root = createRequire(import.meta.url);
const expo = createRequire(root.resolve('expo/package.json'));
const cli = createRequire(expo.resolve('@expo/cli/package.json'));
const fingerprint = createRequire(cli.resolve('@expo/fingerprint/package.json'));
const doctor = createRequire(root.resolve('react-doctor'));
const hooks = createRequire(doctor.resolve('eslint-plugin-react-hooks'));
const eslint = createRequire(hooks.resolve('eslint'));
const configArray = createRequire(eslint.resolve('@eslint/config-array'));

function parentGlobstars(count) {
  return Array(count).fill('**/../a/b').join('/');
}

const growthPattern = parentGlobstars(8);
const maximum = 64;

for (const [name, consumer] of Object.entries({ fingerprint, eslint, configArray })) {
  test(`${name} minimatch bounds pattern growth and preserves ordinary parent matches`, () => {
    const { Minimatch } = consumer('minimatch');
    assert.throws(
      () => new Minimatch(growthPattern, { optimizationLevel: 2, braceExpandMax: maximum }),
      { name: 'RangeError', message: /too many patterns/ },
    );

    const ordinary = new Minimatch('**/../a/b/**/../c/d', { optimizationLevel: 2 });
    assert.equal(ordinary.match('../a/b/../c/d'), true);
    assert.equal(ordinary.match('x/a/b/y/c/d'), true);
  });
}

test('minimatch keeps matching paths within the default optimization budget', () => {
  const { Minimatch } = fingerprint('minimatch');
  const matcher = new Minimatch(parentGlobstars(10), { optimizationLevel: 2 });

  assert.equal(matcher.match(Array(10).fill('../a/b').join('/')), true);
  assert.equal(matcher.match('x/a/b/y/c/d'), false);
});
