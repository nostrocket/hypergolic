import type {NappletDescriptor} from '../shell/workspace.ts';
import {pinKey} from '../shell/pins.ts';
import {resolvePublishedManifest, selectPublishedManifest, type ReplaceableLookup} from './loader.ts';
import {isPublishedEventId} from './published-identity.ts';
import {openPublishedArtifactCache} from './published-artifact-cache.ts';
import {pinnedLink, type PublishedSessionDependencies} from './published-session.ts';
import {referenceForPublishedPin} from './resolve-link.ts';
import {installedKey, type HistoryEntry} from './update-history.ts';

export type UpdatePorts = Pick<PublishedSessionDependencies, 'identity'|'sqlite'|'backgroundSource'|'source'|'lookupRelays'>;
export type UpdateAccount = ReturnType<UpdatePorts['identity']['sessionAuthority']>;

function coordinate(pin: NappletDescriptor): ReplaceableLookup {
  const reference = referenceForPublishedPin(pin.publisher,pin.appId,pin.eventId!);
  if (reference.kind === 5129) throw new Error('Immutable revision');
  const {relayHints: _hints, ...lookup} = reference;
  return lookup;
}

export function eligiblePins(pins: readonly NappletDescriptor[]) {
  const seen = new Set<string>();
  return pins.filter(pin => {
    if (pin.source !== 'published' || !isPublishedEventId(pin.version) || seen.has(pinKey(pin))) return false;
    try { coordinate(pin); } catch { return false; }
    seen.add(pinKey(pin));
    return true;
  });
}

async function installedManifest(ports: UpdatePorts, account: UpdateAccount, pin: NappletDescriptor,
  signal: AbortSignal, assertActive: () => void) {
  const owner = {user: account.user, publisher:pin.publisher, appId:pin.appId, assertActive};
  const cache = await openPublishedArtifactCache(ports.sqlite, {
    owner, epoch: account.epoch, currentEpoch: () => ports.identity.getSnapshot().session.epoch,
  });
  try { return await cache.manifest(pin.eventId!, {signal}); }
  finally { await cache.close(); }
}

export function retryUpdate(pin: NappletDescriptor, prior: HistoryEntry | undefined, now:number): HistoryEntry {
  const failures = Math.min((prior?.failures ?? 0) + 1, 8);
  const delay = Math.min(5 * 60_000 * 2 ** (failures - 1), 6 * 60 * 60_000);
  return {...prior, key:installedKey(pin), failures, retryAt:now + delay};
}

/** Keep metadata reads on Lookup even if a manual Discover launch also has Network authority. */
export async function checkBatch(ports: UpdatePorts, account: UpdateAccount, pins: readonly NappletDescriptor[],
  prior: ReadonlyMap<string,HistoryEntry>, signal: AbortSignal, active: () => void, now: () => number) {
  const source = ports.backgroundSource ?? ports.source;
  const lookupRelays = [...ports.lookupRelays()];
  const assertActive = () => {
    active();
    if (signal.aborted || JSON.stringify(ports.lookupRelays()) !== JSON.stringify(lookupRelays)) throw new Error('Lookup changed');
  };
  const options = {source,lookupRelays,signal,assertActive};
  assertActive();
  const candidates = source.queryBatch && lookupRelays.length
    ? await source.queryBatch(pins.map(coordinate), lookupRelays, signal) : undefined;
  // One background relay slot is shared by exact-pin fallbacks. Avoid concurrent cache migrations too.
  const check = async (pin: NappletDescriptor): Promise<HistoryEntry> => {
    assertActive();
    const key = installedKey(pin);
    const known = prior.get(key);
    try {
      const next = candidates ? await selectPublishedManifest(referenceForPublishedPin(pin.publisher,pin.appId,pin.eventId!), candidates, options)
        : await resolvePublishedManifest(pinnedLink(pin), options);
      const installed = next.id === pin.eventId ? next :
        await installedManifest(ports,account,pin,signal,assertActive) ??
        await resolvePublishedManifest(pinnedLink(pin), {...options,pinnedEventId:pin.eventId!});
      assertActive();
      if (installed.aggregateHash !== pin.version || (next.id !== installed.id && next.created_at <= installed.created_at) ||
          (known?.eventId && known.eventId !== next.id && next.created_at <= known.createdAt!)) {
        throw new Error('Stale or ambiguous revision');
      }
      return {key, checkedAt:now(), ...(next.id !== pin.eventId && {eventId:next.id,createdAt:next.created_at})};
    } catch {
      assertActive();
      return retryUpdate(pin,known,now());
    }
  };
  const pending = [...pins];
  const rows: HistoryEntry[] = [];
  while (pending.length) rows.push(await check(pending.shift()!));
  return rows;
}
