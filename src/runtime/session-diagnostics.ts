import {samePublishedPin, type NappletDescriptor} from '../shell/workspace.ts';
import {createNappletDiagnostics, type NappletDiagnostics} from './napplet-diagnostics.ts';

export function createSessionDiagnostics() {
  type Entry = {session: NappletDescriptor; user: string; epoch: number; trace: NappletDiagnostics};
  const entries = new Map<string, Entry>();
  type Account = Pick<Entry, 'user' | 'epoch'>;
  function trace(session: NappletDescriptor, account: Account) {
    const entry = entries.get(session.id);
    return entry && entry.user === account.user && entry.epoch === account.epoch && samePublishedPin(entry.session, session)
      ? entry.trace : undefined;
  }
  return {
    trace,
    start(session: NappletDescriptor, account: Account) {
      let selected = trace(session, account);
      if (!selected) {
        const oldest = entries.keys().next().value;
        if (entries.size >= 64 && oldest !== undefined) entries.delete(oldest);
        selected = createNappletDiagnostics();
        entries.set(session.id, {session, user: account.user, epoch: account.epoch, trace: selected});
      }
      return selected;
    },
    forget: (id: string) => entries.delete(id),
    clear: () => entries.clear(),
  };
}
