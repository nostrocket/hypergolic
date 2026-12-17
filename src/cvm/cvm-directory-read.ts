import {CvmError, parseCvmOperation} from './cvm-contract.ts';
import {ANNOUNCEMENTS, directoryReply, type DirectoryOperation} from './cvm-directory.ts';
import type {RelayQueryService} from '../network/native-relay-query.ts';
import {normalizeRelayUrl} from '../network/relay-settings.ts';
import {QUERY_LIMITS, type QueryFilter} from '../network/relay-query-contract.ts';

const announcementKinds = new Set<number>(ANNOUNCEMENTS);
const readMethods = new Set(['cvm.discover','cvm.registry.list','cvm.registry.describe','cvm.registry.has']);

/** Read-only, endpoint-owned directory. The transport verifies signed events before returning them. */
export async function readCvmDirectory(queries: RelayQueryService, operation: unknown, signal: AbortSignal, assertActive: () => void): Promise<Record<string,unknown>> {
  const parsed = parseCvmOperation(operation);
  if (parsed.type === 'cvm.request' || parsed.type === 'cvm.close' || !readMethods.has(parsed.type)) throw new CvmError('invalid request');
  const request: DirectoryOperation = parsed;
  const kinds = new Set(request.type === 'cvm.discover' ? request.query?.kinds ?? ANNOUNCEMENTS : [11317]);
  for (const kind of kinds) if (!announcementKinds.has(kind)) throw new CvmError('unsupported kind');
  const active = () => {
    if (signal.aborted) throw new CvmError('session closed');
    assertActive();
  };
  active();
  if (!kinds.size) return directoryReply(request,[],[]);
  const allowed = new Set(queries.destinations?.().map(normalizeRelayUrl));
  const hints = request.query?.relays?.map(normalizeRelayUrl);
  const peers = hints?.filter(url => allowed.has(url));
  if (hints?.length && (!peers?.length || !queries.queryDetailed)) throw new CvmError('policy denied');
  const deadline = Date.now() + QUERY_LIMITS.timeoutMs;
  async function read(filter:QueryFilter, enrichment=false) {
    active();
    try {
      const timeoutMs = deadline - Date.now();
      if (timeoutMs <= 0) throw new CvmError('relay timeout');
      const rows = queries.queryDetailed ? (await queries.queryDetailed([filter],signal,active,{
        publicOnly:true, timeoutMs, ...(enrichment ? {enrichment:true} : {}), ...(peers?.length ? {onlyRelays:peers} : {})})).events : await queries.query([filter],signal,active,true);
      active();
      return rows.map(row=>row.event);
    } catch {
      active();
      throw new CvmError('relay timeout');
    }
  }
  const filter = {kinds: [...kinds], limit: QUERY_LIMITS.events};
  const announcements = await read(filter);
  const authors = new Set<string>();
  for (const event of announcements) if (kinds.has(event.kind)) authors.add(event.pubkey);
  let routing: Awaited<ReturnType<typeof read>> = [];
  if (authors.size && allowed.size) {
    try { routing = await read({kinds:[10002],authors:[...authors],limit:QUERY_LIMITS.events},true); }
    catch { active(); /* Operational hints are optional. */ }
  }
  return directoryReply(request,[...announcements,...routing],[...allowed]);
}
