import assert from 'node:assert/strict';
import test from 'node:test';
import {createTrendHistory} from '../../src/runtime/diagnostic-trends.ts';

const read = (at: number, cpu: number | null, elapsedMs: number | null = at) =>
  ({sampledAt: at, cpuMs: cpu, elapsedMs, appBytes: 100_000_000 + at});

test('CPU uses monotonic time across all cores, not wall time or lifetime average', () => {
  const trend = createTrendHistory();
  const first = trend.add(read(0, 5_000));
  assert.equal(first[0]?.cpuPct, null);
  assert.equal(trend.add(read(4_400, 12_500, 5_000)).at(-1)?.cpuPct, 150);
  assert.equal(trend.add(read(10_000, 12_500, 10_000)).at(-1)?.cpuPct, 0);
  assert.equal(first.length, 1);
});

test('resuming, failed reads and time jumps break continuity', () => {
  const t = createTrendHistory();
  const first = t.add(read(0, 4))[0]!;
  t.pause();
  const second = t.add(read(5000, 9)).at(-1)!;
  assert.notEqual(second.segment, first.segment);
  assert.equal(second.cpuPct, null);
  const gap = t.add(read(20_000, 17)).at(-1)!;
  assert.notEqual(gap.segment, second.segment);
  assert.equal(gap.cpuPct, null);
  assert.equal(t.add(read(1000, 7)).length, 1);
  assert.equal(t.add(read(7000, 3)).at(-1)?.cpuPct, null);
  assert.equal(t.add(read(12_000, null)).at(-1)?.cpuPct, null);
  assert.equal(t.add(read(17_000, 30)).at(-1)?.cpuPct, null);
  assert.equal(t.add(read(22_000, 35, null)).at(-1)?.cpuPct, null);
});

test('rapid refreshes, long sessions and missing memory stay bounded', () => {
  const t = createTrendHistory();
  for (let at = 0; at < 100_000; at += 200) t.add(read(at, 400));
  const all = t.add(read(100_000, 400));
  assert.equal(all.length, 61);
  assert.equal(all.at(-1)?.cpuPct, 0);
  const fresh = t.add({...read(410_000, 1000), appBytes: null});
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0]?.appBytes, null);
  assert.equal(fresh[0]?.cpuPct, null);
});
