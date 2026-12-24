import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { selectProofs } from '../../scripts/run-native-proofs.mjs';
import { planChecks } from '../../scripts/verify.mjs';

const registry = JSON.parse(readFileSync('tests/native/proofs.json', 'utf8'));
const workflow = ['check', 'ios-compile'].map(name => readFileSync(`.github/workflows/${name}.yml`, 'utf8')).join('\n');
const emulator = readFileSync('.github/workflows/android-emulator.yml', 'utf8');
const nativeTool = /\b(?:javac|swiftc|kotlinc|xcodebuild|gradlew|clang|cmake|adb|simctl)\b/;
const manual = registry.manual.flatMap(group => group.scripts);
const listed = [...Object.keys(registry.ci), ...registry.workflow, ...manual];

test('every native proof is either run in CI or listed as manual with a reason', () => {
  const scripts = globSync('**/*.{py,mjs,cjs,rb,sh}', { cwd: 'tests/native' })
    .filter(file => nativeTool.test(readFileSync(`tests/native/${file}`, 'utf8')));
  assert.deepEqual(scripts.filter(file => !listed.includes(file)), [], 'Add these scripts to tests/native/proofs.json');
  assert.deepEqual(listed.filter(file => !scripts.includes(file)), [], 'Remove these entries from tests/native/proofs.json');
  assert.equal(new Set(listed).size, listed.length, 'A proof is listed twice');
  assert.ok(registry.manual.every(group => group.reason.trim() && group.scripts.length));
});

test('CI runs each proof it is said to run', () => {
  // CI reaches the Linux proofs through pnpm run verify.
  assert.match(workflow, /pnpm run verify\n/);
  assert.ok(planChecks({}).some(check => check.command.join(' ') === 'node scripts/run-native-proofs.mjs linux'));
  assert.match(workflow, /run-native-proofs\.mjs macos\b/);
  for (const [script, hosts] of Object.entries(registry.ci)) {
    assert.ok(Object.keys(hosts).length && Object.keys(hosts).every(host => ['linux', 'macos'].includes(host)), script);
  }
  assert.deepEqual(registry.workflow.filter(file => !`${workflow}\n${emulator}`.includes(`tests/native/${file}`)), []);
});

test('a proof that compiles both languages runs each half on its own host', () => {
  assert.deepEqual(selectProofs({ ci: { 'both.py': { linux: ['a'], macos: ['b'] }, 'java.py': { linux: [] } } }, 'macos'),
    [{ script: 'both.py', args: ['b'] }]);
  for (const [script, hosts] of Object.entries(registry.ci)) {
    const source = readFileSync(`tests/native/${script}`, 'utf8');
    if (source.includes('javac') && source.includes('swiftc')) assert.deepEqual(Object.keys(hosts).sort(), ['linux', 'macos'], script);
  }
});
