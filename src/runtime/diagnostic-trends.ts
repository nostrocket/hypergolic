export const SAMPLE_INTERVAL_MS = 5_000;
const WINDOW_MS = 5 * 60_000;
const MAX_POINTS = WINDOW_MS / SAMPLE_INTERVAL_MS + 1;

export type TrendPoint = Readonly<{at: number; appBytes: number | null; cpuPct: number | null; segment: number}>;
type Reading = {sampledAt: number; appBytes: number | null; elapsedMs: number | null; cpuMs: number | null};

function valid(n: number | null): n is number {
  return n !== null && Number.isFinite(n) && n >= 0;
}

/** CPU is the time consumed by all shell threads, expressed as a percentage
 * of one core. Never use wall time as the CPU denominator or cap at 100%. */
function cpuPercent(prev: Reading, next: Reading) {
  if (!valid(prev.cpuMs) || !valid(next.cpuMs) || next.cpuMs < prev.cpuMs) return null;
  if (!valid(prev.elapsedMs) || !valid(next.elapsedMs)) return null;
  const elapsed = next.elapsedMs - prev.elapsedMs;
  return elapsed >= 1000 && elapsed <= SAMPLE_INTERVAL_MS * 2 ? 100 * (next.cpuMs - prev.cpuMs) / elapsed : null;
}

export function createTrendHistory() {
  let previous: Reading | null = null;
  let segment = 0;
  let points: TrendPoint[] = [];
  function pause() { previous = null; segment++; }
  function add(sample: Reading): readonly TrendPoint[] {
    const at = sample.sampledAt;
    if (previous && at - previous.sampledAt > SAMPLE_INTERVAL_MS * 2) pause();
    if (at <= (points.at(-1)?.at ?? -1)) { points = []; pause(); }
    // A quick manual refresh may update the text without flooding the graph.
    if (previous && at - previous.sampledAt < 1000) return points;
    const cpuPct = previous ? cpuPercent(previous, sample) : null;
    const appBytes = valid(sample.appBytes) ? sample.appBytes : null;
    points = [...points.filter(p => at - p.at <= WINDOW_MS), {at, appBytes, cpuPct, segment}].slice(-MAX_POINTS);
    previous = {sampledAt: at, appBytes, cpuMs: sample.cpuMs, elapsedMs: sample.elapsedMs};
    return points;
  }
  return {add, pause};
}
