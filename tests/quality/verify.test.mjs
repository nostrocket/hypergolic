import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { EXCLUDED, NATIVE_PROOF_SCRIPTS, planChecks, setupProblems, skipReason, summarize } from '../../scripts/verify.mjs';

const read = file => readFile(new URL(`../../${file}`, import.meta.url), 'utf8');
const { scripts } = JSON.parse(await read('package.json'));

test('verify runs every test script except the ones it names', () => {
  const names = planChecks(scripts).map(check => check.name);
  for (const name of Object.keys(scripts).filter(item => item.startsWith('test:'))) {
    assert.equal(names.includes(name), !NATIVE_PROOF_SCRIPTS.includes(name) && !Object.hasOwn(EXCLUDED, name), name);
  }
  assert(planChecks({ ...scripts, 'test:added-later': 'node --test' }).some(check => check.name === 'test:added-later'));
  for (const name of [...NATIVE_PROOF_SCRIPTS, ...Object.keys(EXCLUDED)]) assert(scripts[name], `${name} no longer exists`);
});

test('scripts left to the native proofs are proofs that run on Linux', async () => {
  const { ci } = JSON.parse(await read('tests/native/proofs.json'));
  for (const name of NATIVE_PROOF_SCRIPTS) {
    const proof = scripts[name].replace('python3 tests/native/', '').split(' ')[0];
    assert(ci[proof]?.linux, `${name} is not covered by the native proofs`);
  }
});

test('CI calls verify instead of keeping its own list of suites', async () => {
  const workflow = await read('.github/workflows/check.yml');
  const job = workflow.split(/^  (?=[\w-]+:[ \t]*$)/m).find(section => section.startsWith('shared-behavior:'));
  assert.match(job, /run: pnpm run verify\n/);
  assert.doesNotMatch(job, /pnpm run test:/);
});

test('a wrong Node version or a missing install names the fix', () => {
  const ready = { version: '24.20.0', wanted: '24.20.0', exists: () => true };
  assert.deepEqual(setupProblems(ready), []);
  assert.match(setupProblems({ ...ready, version: '22.1.0' })[0], /needs Node 24\.20\.0, but this is Node 22\.1\.0/);
  assert.deepEqual(setupProblems({ ...ready, exists: directory => directory !== 'runtime/node_modules' }),
    ['runtime/node_modules is missing. Run: pnpm run runtime:install']);
});

test('a check that cannot run is reported as not run, never as passed', () => {
  const check = { name: 'native-proofs', platform: 'linux', needs: ['javac'] };
  assert.equal(skipReason(check, { platform: 'linux', hasTool: () => true }), undefined);
  assert.match(skipReason(check, { platform: 'darwin', hasTool: () => true }), /linux only/);
  const reason = skipReason(check, { platform: 'linux', hasTool: () => false });
  assert.equal(summarize([{ name: 'typecheck', passed: true }, { name: 'test:shell', passed: false }], [{ name: check.name, reason }]),
    'Passed (1): typecheck\nFailed (1): test:shell\nNot run (1):\n- native-proofs: javac not found\n');
});
