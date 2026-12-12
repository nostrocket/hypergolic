import {browserOutcome} from './browser-cases.mjs';
import {bootstrapBrowserCases, bootstrapFixture} from './bootstrap.mjs';
import reviewedDrafts from '../../tests/reference-shell/fixtures/drafts.json' with {type: 'json'};
import pinnedSpecs from './specs.json' with {type: 'json'};
import {referenceCases} from './reference-cases.mjs';
import blobs from '../../tests/reference-shell/fixtures/blobs.json' with {type: 'json'};
import assert from 'node:assert/strict';
import test from 'node:test';
import { assess, gate } from './report.mjs';
import { compareSpecs, driftReport } from './drift.mjs';

const one = '1'.repeat(40), two = '2'.repeat(40);
const spec = {repo:'owner/repo', path:'spec.md', ref:'draft', revision:one};
const catalog = {draft:spec};
const rule = {id:'sample', spec:'draft', section:'identity', title:'Example'};
test('a baseline excuses only a measured failure on that rule', async () => {
  const run = (value, issue) => assess([{...rule, issue}], {sample:async () => value}, catalog);
  assert.equal(gate(await run(true)), true);
  assert.equal(gate(await run(false)), false);
  assert.equal(gate(await run(false, 2)), true);
  assert.equal(gate(await run(false, 2), true), false);
  assert.equal(gate(await run(true, 2)), false);
  assert.equal(gate(await run(undefined, 2)), false);
  const broken = await assess([{...rule, issue:2}], {sample:() => { throw Error('fixture unavailable'); }}, catalog);
  assert.equal(gate(broken), false);
  await assert.rejects(assess([rule], {}, catalog));
  await assert.rejects(assess([rule, rule], {sample:() => true}, catalog));
  await assert.rejects(assess([], {}, catalog));
});
test('drift compares document bytes, detects removal and fails on incomplete upstream reads', async () => {
  const request = current => async url => {
    if (url.includes('/commits/')) return {sha:two};
    return url.endsWith(one) ? {sha:one} : current;
  };
  assert.deepEqual(await compareSpecs(catalog, request({sha:one})), []);
  const [changed] = await compareSpecs(catalog, request({sha:two}));
  assert.equal(changed.head, two);
  const summary = driftReport([{...changed, name:'NAP-CONFIG'}]);
  assert.match(summary, /config-default, config-user-choice/);
  assert.match(summary, /#diff-[0-9a-f]{64}/);
  const [deleted] = await compareSpecs(catalog, request(null));
  assert.equal(deleted.removed, true);
  await assert.rejects(compareSpecs(catalog, request({})));
  await assert.rejects(compareSpecs(catalog, async () => { throw Error('unavailable'); }));
});

test('each additional reference fixture has exactly one registered gate', () => {
  assert.deepEqual(referenceCases.map(([name]) => name).sort(), Object.keys(blobs).sort());
});

test('a changed shell draft pin requires reviewing its reference trace decisions', () => {
  for (const [name, {shell}] of Object.entries(reviewedDrafts)) {
    assert.equal(pinnedSpecs[name].revision, shell, 'Review reference coverage for ' + name);
  }
});

test('a Neighbor browser observation requires one executed passing test in the requested engine', () => {
  const title='observed', test={projectName:'chromium',expectedStatus:'passed',status:'expected',results:[{status:'passed'}]};
  const report=tests=>({suites:[{file:'neighbor-management.spec.ts',specs:[{title,tests}]}]});
  assert.equal(browserOutcome(report([test]),'chromium',[title],'neighbor-management.spec.ts'),true);
  assert.equal(browserOutcome(report([{...test,status:'unexpected',results:[{status:'failed'}]}]),'chromium',[title],'neighbor-management.spec.ts'),false);
  assert.throws(()=>browserOutcome(report([test]),'webkit',[title],'neighbor-management.spec.ts'));
  assert.throws(()=>browserOutcome(report([test,test]),'chromium',[title],'neighbor-management.spec.ts'));
  assert.throws(()=>browserOutcome(report([{...test,results:[{status:'skipped'}]}]),'chromium',[title],'neighbor-management.spec.ts'));
  assert.throws(()=>browserOutcome({...report([test]),errors:[{message:'browser unavailable'}]},'chromium',[title],'neighbor-management.spec.ts'));
});

test('published bootstrap evidence requires every grant case in the requested engine', () => {
  const titles = bootstrapBrowserCases[0][3];
  const fixtureReport = (selected, projectName, status) => ({suites:[{file:bootstrapFixture,
    specs:selected.map(title => ({title,tests:[{projectName,expectedStatus:'passed',
      status:status === 'passed' ? 'expected' : 'unexpected',results:[{status}]}]}))}]});
  for (const engine of ['chromium', 'webkit']) {
    assert.equal(browserOutcome(fixtureReport(titles,engine,'passed'),engine,titles,bootstrapFixture),true);
    assert.equal(browserOutcome(fixtureReport(titles,engine,'failed'),engine,titles,bootstrapFixture),false);
    assert.throws(() => browserOutcome(fixtureReport(titles.slice(1),engine,'passed'),engine,titles,bootstrapFixture), /Missing executed/);
  }
});
