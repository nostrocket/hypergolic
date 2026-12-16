/** One numeric row per admitted Relay or Outbox subscription. Never retain the
 * owner, listeners, destinations, events, requests or native handles here. */
const current = new Set<StreamCounters>();

export class StreamCounters {
  connections = 0;
  reconnects = 0;
  response: {at: number; ms: number} | null = null;

  admit() { current.add(this); }
  finish() { current.delete(this); }
}

/** A link can survive multiple transports. Count a connection only on its
 * first valid event or EOSE, as in relay.status. An opening attempt can fail
 * before that point without ever having established a connection. */
export class LinkTiming {
  private stream: StreamCounters;
  private started = 0;
  private established = false;
  received = false;

  constructor(stream: StreamCounters) { this.stream = stream; }

  open(now: number) { this.started = now; }

  answer(now: number) {
    if (this.received) return;
    this.received = true;
    this.stream.connections++;
    if (this.established) this.stream.reconnects++;
    this.established = true;
    this.stream.response = {at: now, ms: Math.max(0, Math.round(now - this.started))};
  }

  stop() {
    if (this.received) this.stream.connections--;
    this.received = false;
  }
}

/** Logical subscriptions survive suspension. One-shot reads and writes are
 * outside this snapshot. The last first-response sample expires with its row. */
export function readRelayDiagnostics() {
  let connections = 0, reconnects = 0;
  let latest: StreamCounters['response'] = null;
  for (const stream of current) {
    connections += stream.connections;
    reconnects += stream.reconnects;
    if (stream.response && (!latest || stream.response.at >= latest.at)) latest = stream.response;
  }
  return {connections, subscriptions: current.size, reconnects, responseMs: latest?.ms ?? null};
}
