import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { developmentPlan } from '../../scripts/development.mjs';

const read = file => readFile(new URL(`../../${file}`, import.meta.url), 'utf8');
const { scripts } = JSON.parse(await read('package.json'));
const planFor = script => {
  const prefix = 'node scripts/development.mjs ';
  assert(scripts[script].startsWith(prefix), `${script} must select its variant through development.mjs`);
  return developmentPlan(scripts[script].slice(prefix.length).split(' '));
};

test('everyday commands build the development app and only named scripts build production', () => {
  for (const script of ['start', 'android', 'ios', 'prebuild:android', 'prebuild:ios']) {
    assert.equal(planFor(script).variant, 'development', script);
  }
  for (const platform of ['android', 'ios']) {
    const plan = planFor(`prebuild:${platform}:production`);
    assert.equal(plan.variant, 'production');
    assert.deepEqual(plan.expo.slice(0, 3), ['prebuild', '--platform', platform]);
    assert(!plan.expo.includes('--production'), 'Expo must not receive our own flag');
  }
  assert.throws(() => developmentPlan(['publish']), /Unknown/);
});

test('release packaging and the native CI builds use the production project', async () => {
  assert.match(await read('scripts/android-release.mjs'), /'prebuild:android:production'/);
  assert.match(await read('scripts/build-tester.mjs'), /'prebuild:android'\]/);
  const workflow = await read('.github/workflows/check.yml') + await read('.github/workflows/ios-compile.yml');
  assert.deepEqual(workflow.match(/pnpm run prebuild:\S+/g), ['pnpm run prebuild:android:production', 'pnpm run prebuild:ios:production']);
});
