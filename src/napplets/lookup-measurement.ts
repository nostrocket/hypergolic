export type LookupMetrics = {
  queueMs:number; elapsedMs:number; firstResultMs?:number;
  connectedMs?:number; firstEventMs?:number; eoseMs?:number;
  pathChanges:number; retries:number; attempts:number; peers:number;
};
export type LookupAttempt = {
  metrics: LookupMetrics;
  start: number;
  limit: number;
  transient: boolean;
  terminal: boolean;
};

// An attempt owns a distinct AbortSignal. Nothing identifying goes into the report.
const attempts = new WeakMap<AbortSignal, LookupAttempt>();
export function measureLookup(signal: AbortSignal, metrics: LookupMetrics, start: number, limit: number) {
  const attempt = {metrics, start, limit, transient: false, terminal: false};
  attempts.set(signal, attempt);
  return attempt;
}
export const lookupAttempt = (signal: AbortSignal) => attempts.get(signal);
