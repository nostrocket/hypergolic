import type { NativeRegistration } from '../runtime/capability-protocol.ts';

type FeedNotice = Readonly<{
  sessionId: string;
  epoch: number;
  restart?: () => void;
  dismiss: () => void;
}>;

/** One notice per active subscription at most. Neither the feed nor its route enters the UI. */
export class FeedNotices {
  private rows: readonly FeedNotice[] = [];
  private listeners = new Set<() => void>();
  getSnapshot = () => this.rows;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(rows: readonly FeedNotice[]) {
    this.rows = rows;
    for (const listener of this.listeners) try { listener(); } catch { /* UI is advisory. */ }
  }
  show({sessionId, epoch}: NativeRegistration, dismiss: () => void, restart?: () => void) {
    const row: FeedNotice = {
      sessionId, epoch,
      dismiss: () => { if (this.rows.includes(row)) dismiss(); },
      ...(restart && {restart: () => { if (this.rows.includes(row)) restart(); }}),
    };
    this.publish(restart ? [row, ...this.rows] : [...this.rows, row]);
    return () => {
      if (this.rows.includes(row)) this.publish(this.rows.filter(candidate => candidate !== row));
    };
  }
}
