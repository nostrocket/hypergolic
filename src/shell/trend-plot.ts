import type { TrendPoint } from '../runtime/diagnostic-trends.ts';

export type Metric = 'appBytes' | 'cpuPct';
type Reading = { at: number; value: number; run: number };

// Two normal 5-second sample intervals with a little scheduling jitter.
const gapMs = 11_000;
const bucketCount = 60;

function scaled(value: number | null, metric: Metric) {
  if (value === null || !Number.isFinite(value) || value < 0) return null;
  return metric === 'appBytes' ? value / 1_000_000 : value;
}

function bounds(metric: Metric, minimum: number, peak: number) {
  if (metric === 'cpuPct') return {low: 0, high: Math.max(1, Math.ceil(peak))};
  const padding = Math.max(1, (peak - minimum) / 10);
  return {low: Math.max(0, Math.floor(minimum - padding)), high: Math.ceil(peak + padding)};
}

/** Preserve actual sample times, peaks and discontinuities even when the view is dense. */
export function trendPlot(points: readonly TrendPoint[], metric: Metric) {
  const start = points[0]?.at ?? 0;
  const last = points.at(-1);
  const duration = (last?.at ?? start) - start;
  const samples = new Map<number, Reading>();
  let minimum = Infinity, peak = -Infinity, run = 0;
  for (const [index, point] of points.entries()) {
    const value = scaled(point[metric], metric);
    if (value === null) { run++; continue; }
    const prior = points[index - 1];
    if (prior && (prior.segment !== point.segment || point.at - prior.at > gapMs)) run++;
    minimum = Math.min(minimum, value);
    peak = Math.max(peak, value);
    const bucket = points.length <= bucketCount ? point.at
      : Math.min(bucketCount - 1, Math.floor((point.at - start) * bucketCount / Math.max(1, duration)));
    const existing = samples.get(bucket);
    if (!existing || value >= existing.value || point === last) samples.set(bucket, {at: point.at, value, run});
  }
  if (!samples.size) return null;
  const {low, high} = bounds(metric, minimum, peak);
  const vertices = Array.from(samples.values(), ({at, value, run}) => ({
    at, run, x: duration > 0 ? (at - start) / duration : 1, y: (high - value) / (high - low),
  }));
  return {low, high, vertices, peak, current: scaled(last?.[metric] ?? null, metric)};
}

export function elapsedLabel(points: readonly TrendPoint[]) {
  if (points.length < 2) return 'First sample';
  const seconds = Math.round((points[points.length - 1].at - points[0].at) / 1000);
  const mins = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return [mins && `${mins}m`, rest && `${rest}s`].filter(Boolean).join(' ') || 'Less than 1s';
}
