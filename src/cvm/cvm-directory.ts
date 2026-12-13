import type {NostrEvent} from 'nostr-tools/pure';
import {CvmError, type CvmServer} from './cvm-contract.ts';
import {commonTool} from './cvm-directory-schema.ts';
import {normalizeRelayUrl} from '../network/relay-settings.ts';

export const ANNOUNCEMENTS = [11316,11317,11318,11319,11320] as const;
const listFields = new Map([[11317,'tools'],[11318,'resources'],[11319,'resourceTemplates'],[11320,'prompts']]);
type Tool = NonNullable<ReturnType<typeof commonTool>>;
export type DirectoryQuery = {kinds?: number[]; search?: string; family?: string; schemaHash?: string; category?: string; limit?: number; relays?: string[]};
export type DirectoryOperation = {type: string; id: string; query?: DirectoryQuery; selector?: DirectoryQuery; options?: {server?: CvmServer}};
type Server = CvmServer & {name?: string; description?: string; capabilities?: string[]; paymentRequired?: boolean};

function latest(events: readonly NostrEvent[]) {
  const byCoordinate = new Map<string,NostrEvent>();
  for (const event of events) {
    const key = event.kind + '/' + event.pubkey, prior = byCoordinate.get(key);
    if (!prior || event.created_at > prior.created_at || (event.created_at === prior.created_at && event.id < prior.id)) byCoordinate.set(key, event);
  }
  return [...byCoordinate.values()].sort((a,b) => a.pubkey.localeCompare(b.pubkey) || a.kind-b.kind);
}
const string = (value: unknown) => typeof value === 'string' && value.trim() ? value.slice(0,1024) : undefined;
function operationalRelays(events: readonly NostrEvent[], allowed: readonly string[]) {
  const result = new Map<string,string[]>();
  const approved = new Set(allowed);
  for (const event of latest(events.filter(e => e.kind === 10002))) {
    const directions = new Map<string, Set<string>>();
    for (const [key,raw,marker] of event.tags) {
      if (key !== 'r' || !raw || (marker && marker !== 'read' && marker !== 'write')) continue;
      try {
        const url = normalizeRelayUrl(raw);
        if (!approved.has(url)) continue;
        const usable = directions.get(url) ?? new Set<string>();
        if (!marker || marker === 'read') usable.add('read');
        if (!marker || marker === 'write') usable.add('write');
        directions.set(url,usable);
      } catch { /* Ignore an invalid advertised relay. */ }
    }
    // The native free transport publishes and receives on one reviewed connection.
    const bidirectional: string[] = [];
    for (const [url, direction] of directions) {
      if (direction.size === 2) bidirectional.push(url);
      if (bidirectional.length === 4) break;
    }
    result.set(event.pubkey, bidirectional);
  }
  return result;
}
function pricing(tags: string[][], known: Set<string>) {
  const free = new Set<string>();
  for (const [key,cap,price,unit] of tags) {
    if (key !== 'cap' || !cap || !unit || !/^(tool|resource|prompt):.+/.test(cap) || !/^\d+(?:-\d+)?$/.test(price ?? '')) continue;
    const [lo,hi=lo] = price.split('-').map(Number);
    if (!Number.isSafeInteger(hi) || hi<lo) continue;
    if (hi>0) return true;
    free.add(cap);
  }
  return known.size && [...known].every(k=>free.has(k)) ? false : undefined;
}
function content(event: NostrEvent): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(event.content);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Replaceable events with invalid content supersede old content. */ }
}
export function directoryReply(operation: DirectoryOperation, events: readonly NostrEvent[], allowed: readonly string[]): Record<string,unknown> {
  const query = operation.query ?? operation.selector ?? {};
  const result = {type: operation.type + '.result', id: operation.id};
  const relays = operationalRelays(events,allowed);
  const servers = new Map<string,Server>();
  const prices = new Map<string,{tags: string[][]; known: Set<string>}>();
  const entries = new Map<string,{tool:Tool; providers:CvmServer[]; categories:Set<string>}>();
  const names = new Set<number>(query.kinds ?? ANNOUNCEMENTS);
  for (const event of latest(events)) {
    if (!names.has(event.kind)) continue;
    const data = content(event);
    if (!data) continue;
    const routes = relays.get(event.pubkey);
    const ref = {pubkey:event.pubkey,...(routes?.length ? {relays:routes} : {})};
    const server = servers.get(event.pubkey) ?? {...ref};
    const caps = new Set(server.capabilities), field = listFields.get(event.kind);
    const price = prices.get(event.pubkey) ?? {tags:[],known:new Set<string>()};
    if (field) {
      const items = data[field];
      if (!Array.isArray(items)) continue;
      caps.add(field === 'resourceTemplates' ? 'resources' : field);
      for (const item of items.slice(0,128)) {
        const itemId = string(field === 'resources' ? item?.uri : field === 'resourceTemplates' ? item?.uriTemplate : item?.name);
        if (itemId) price.known.add((field === 'prompts' ? 'prompt' : field === 'tools' ? 'tool' : 'resource') + ':' + itemId);
        if (field !== 'tools') continue;
        const tool = commonTool(item);
        if (!tool) continue;
        const entry = entries.get(tool.schemaHash) ?? {tool,providers:[],categories:new Set<string>()};
        if (!entry.providers.some(p=>p.pubkey === ref.pubkey)) entry.providers.push(ref);
        for (const [key,category] of event.tags) if (key === 't' && category) entry.categories.add(category);
        entries.set(tool.schemaHash,entry);
      }
    } else if (event.kind === 11316) {
      const info = data.serverInfo as {name?:unknown}|undefined;
      const name = string(event.tags.find(([key])=>key === 'name')?.[1]) ?? string(info?.name);
      const about = string(event.tags.find(([key])=>key === 'about')?.[1]);
      if (name) server.name = name;
      if (about) server.description = about;
      if (data.capabilities && typeof data.capabilities === 'object' && !Array.isArray(data.capabilities))
        for (const key of Object.keys(data.capabilities).slice(0,32)) if (/^[A-Za-z][\w./-]{0,63}$/.test(key)) caps.add(key);
    } else continue;
    if (caps.size) server.capabilities = [...caps].sort();
    price.tags.push(...event.tags);
    prices.set(ref.pubkey,price);
    servers.set(ref.pubkey,server);
  }
  const matches = (text:string) => !query.search || text.toLowerCase().includes(query.search.toLowerCase());
  if (operation.type === 'cvm.discover') {
    for (const [key,server] of servers) {
      const price = prices.get(key)!;
      const paid = pricing(price.tags,price.known);
      if (paid !== undefined) server.paymentRequired = paid;
    }
    return {...result,servers:[...servers.values()].filter(s=>matches([s.name,s.description,s.pubkey,...(s.capabilities??[])].join(' '))).slice(0,query.limit ?? 32)};
  }
  // Each portable hash forms a singleton family. Include a digest in its local label so same-name variants never collide.
  const candidates = [...entries.values()].flatMap(({tool, providers, categories}) => {
    const family = tool.name.slice(0,96) + '/' + tool.schemaHash.slice(0,24);
    const identityMatches = query.schemaHash ? tool.schemaHash === query.schemaHash : !query.family || family === query.family;
    if (!identityMatches || query.category && !categories.has(query.category) ||
        !matches([family, tool.name, tool.description].join(' '))) return [];
    return [{tool, providers, family}];
  }).sort((a,b) => a.family.localeCompare(b.family));
  const pin = operation.options?.server?.pubkey;
  const results = candidates.flatMap(({tool, providers, family}) => {
    const eligible = pin ? providers.filter(provider => provider.pubkey === pin) : providers;
    return eligible.length ? [{family, schemaHashes:[tool.schemaHash], tools:[tool], providers:eligible}] : [];
  });
  if (operation.type === 'cvm.registry.list') return {...result,entries:results.slice(0,query.limit ?? 32)};
  if (operation.type === 'cvm.registry.has') return {...result,providers:results[0]?.providers ?? []};
  if (!results.length) throw new CvmError(pin && candidates.length ? 'provider unavailable' : query.schemaHash ? 'schema mismatch' : 'family not found');
  return {...result,entry:results[0]};
}
