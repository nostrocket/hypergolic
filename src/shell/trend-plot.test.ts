import assert from 'node:assert/strict';
import test from 'node:test';
import { elapsedLabel, trendPlot } from './trend-plot.ts';

function sample(seconds: number, cpuPct: number | null, segment = 1) {
  return {at: seconds * 1000, appBytes: 212_500_000, cpuPct, segment};
}

test('memory and CPU scale independently, and vertical bounds cover flat profiles', () => {
  const points = [sample(0, null), sample(5, 0), sample(10, 146.6)];
  const mem = trendPlot(points, 'appBytes')!;
  assert.equal(mem.current, 212.5);
  assert.ok(mem.high > mem.peak && mem.low < mem.current);
  const cpu = trendPlot(points, 'cpuPct')!;
  assert.equal(cpu.low, 0);
  assert.ok(cpu.high >= 146.6);
  assert.equal(cpu.peak, 146.6);
  assert.deepEqual(cpu.vertices.map(v => v.x), [0.5, 1]);
  assert.equal(cpu.vertices[0].y, 1);
});

test('missing data stays missing and elapsed time survives gaps and segment changes', () => {
  assert.equal(trendPlot([], 'appBytes'), null);
  assert.equal(trendPlot([sample(0, null)], 'cpuPct'), null);
  const points = [sample(0, 1), sample(10, 2), sample(22, 3), sample(27, 4, 2),
    sample(32, null, 2), sample(37, 2, 2), sample(70, null, 2)];
  const cpu = trendPlot(points, 'cpuPct')!;
  assert.equal(cpu.current, null);
  assert.equal(cpu.peak, 4);
  assert.equal(cpu.vertices[1].x, 10 / 70);
  assert.equal(cpu.vertices.at(-1)?.x, 37 / 70);
  assert.deepEqual(cpu.vertices.map(p => p.run), [0, 0, 1, 2, 3]);
  assert.equal(elapsedLabel(points), '1m 10s');
});

test('dense refreshes keep a bounded number of real samples with true peak and latest readings', () => {
  const points = Array.from({length: 301}, (_, i) => sample(i, i === 122 ? 80 : 1, i < 60 ? 1 : 2));
  const cpu = trendPlot(points, 'cpuPct')!;
  assert.equal(cpu.vertices.length, 60);
  assert.equal(cpu.current, 1);
  assert.equal(cpu.peak, 80);
  assert.ok(cpu.vertices.some(p => p.at === 122_000));
  assert.equal(cpu.vertices.at(-1)?.at, 300_000);
  assert.equal(new Set(cpu.vertices.map(v => v.run)).size, 2);
  assert.equal(elapsedLabel(points), '5m');
});
