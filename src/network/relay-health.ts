type Observation = {at: number; elapsed: number; failures: number; useful: boolean};

/** Local to one public lookup source. No saved history, new destinations or excluded peers. */
export function createRelayHealth(now = () => performance.now()) {
  const recent = new Map<string, Observation>();
  const ageLimit = 60_000;
  function previous(relay: string) {
    const value = recent.get(relay);
    return value && now() - value.at < ageLimit ? value : undefined;
  }
  function score(relay: string) {
    const value = previous(relay);
    if (!value) return 0;
    if (value.failures) {
      const cooldown = Math.min(30_000, 1_000 * 2 ** value.failures);
      return now() - value.at < cooldown ? 2 : 0;
    }
    // Give verified carriers a head start. Empty peers remain eligible on every read.
    return (value.useful ? -1 : 0) + Math.min(0.9, value.elapsed / 10_000);
  }
  return {
    order(relays: readonly string[]) {
      const ranks = new Map(relays.map(relay => [relay, score(relay)]));
      return [...relays].sort((a,b) => ranks.get(a)! - ranks.get(b)!);
    },
    note(relay: string, elapsed: number, result: 'useful' | 'empty' | 'failed') {
      const failures = result === 'failed' ? Math.min(5, (previous(relay)?.failures ?? 0) + 1) : 0;
      recent.delete(relay);
      recent.set(relay, {at: now(), elapsed, failures, useful: result === 'useful'});
      if (recent.size > 32) recent.delete(recent.keys().next().value!);
    },
    reset: () => recent.clear(),
  };
}
