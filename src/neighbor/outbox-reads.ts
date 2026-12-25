import type {NostrEvent} from 'nostr-tools/pure';
import {OUTBOX_QUERY_COUNTS, QUERY_LIMITS, queryMatches, selectQueryEvents, type QueryFilter} from '../network/relay-query-contract.ts';
import {capOutboxFilters, outboxRecord, parseOutboxEvent, parseOutboxQuery} from '../outbox/query-contract.ts';
import {parseOutboxSubscribe} from '../outbox/subscription-contract.ts';
import {utf8Bytes} from '../storage/codec.ts';
import {isNeighborhoodAddress} from './address.ts';
import type {NeighborCatalog} from './catalog.ts';
import type {ContentTarget} from './catalog-content.ts';
import {NEARBY, NeighborError, type NeighborScope, type Route} from './catalog-types.ts';

type Remote = (catalog: NeighborCatalog, scope: NeighborScope, peer: Route['peers'][number],
  wire: string, target: 'peer'|'neighborhood', filters: readonly QueryFilter[]) => Promise<readonly NostrEvent[]> | undefined;
type Resolved = {address: string; route: Route};
type Batch = {target: Resolved; event: NostrEvent; source?: {peerKey:string; session:string}};
type Subscription = {targets: Resolved[]; queue: Batch[]; filters: readonly QueryFilter[];
  acknowledged:Set<string>; sources:Map<string,Promise<void>>};
const bridgeLimit = 48_000;
const invalid = (): never => { throw new NeighborError('invalid'); };
function privateRelay(value: unknown) { return isNeighborhoodAddress(value) ? value : invalid(); }
function sameTarget(a: ContentTarget, b: ContentTarget) { return a.channelKey === b.channelKey && a.peerKey === b.peerKey; }
function canRead(route: Route, peer: Route['peers'][number]) { return peer.offer?.relayRead ?? (route.wireKey === NEARBY); }
function targets(catalog: NeighborCatalog, scope: NeighborScope, addresses: readonly string[]) {
  if (!addresses.length || addresses.length > 16) invalid();
  return Promise.all(addresses.map(async address => ({address, route: await catalog.resolve(scope, address)})));
}
function visible(row: Batch, routes: Resolved[]) {
  const route = routes.find(r => r.address === row.target.address)?.route;
  return !!route && sameTarget(route, row.target.route) && !route.muted.includes(row.event.pubkey) &&
    (!row.source || route.peers.some(peer => peer.peerKey === row.source!.peerKey &&
      peer.session === row.source!.session && canRead(route, peer)));
}
function bounded(events: readonly NostrEvent[]) {
  let bytes = 0;
  const kept: NostrEvent[] = [];
  for (const event of events) {
    const size = utf8Bytes(JSON.stringify(event)) + 24;
    if (size + bytes > bridgeLimit) break;
    kept.push(event); bytes += size;
  }
  return kept;
}
function* chunks(filters: readonly QueryFilter[]) {
  for (let start = 0; start < filters.length; start += QUERY_LIMITS.filters)
    yield filters.slice(start, start + QUERY_LIMITS.filters);
}

// A subscription replay and a simultaneous history query can request the same peer
// data. Share only the in-flight transfer within this document, never the delivery
// checks. Each consumer can expire or be revoked without cancelling another.
type Reader = () => boolean;
function liveReaders(readers: Set<Reader>) {
  for (const check of readers) {
    try { if (check()) continue; } catch { /* The request or subscription ended. */ }
    readers.delete(check);
  }
  return readers.size > 0;
}
function shareHistory(remote: Remote) {
  const pending = new Map<string, {catalog: NeighborCatalog; readers: Set<Reader>; task: Promise<readonly NostrEvent[]>}>();
  return (catalog:NeighborCatalog, scope:NeighborScope, source:Route['peers'][number], route:Route,
    filters:readonly QueryFilter[], deadline=Infinity) => {
    scope.assertActive();
    const key = JSON.stringify([scope.user,scope.publisher,scope.appId,route.channelKey,route.wireKey,route.peerKey,
      source.peerKey,source.session,filters]);
    const active = () => { scope.assertActive(); return Date.now() < deadline; };
    const previous = pending.get(key);
    if (previous?.catalog === catalog && liveReaders(previous.readers)) {
      previous.readers.add(active);
      return previous.task;
    }
    const readers = new Set([active]);
    const shared = {...scope, assertActive() {
      if (!liveReaders(readers)) throw new NeighborError('denied');
    }};
    const result = remote(catalog,shared,source,route.wireKey,route.peerKey ? 'peer' : 'neighborhood',filters);
    if (!result) return;
    const task = result.finally(() => {
      if (pending.get(key)?.readers === readers) pending.delete(key);
    });
    pending.set(key,{catalog,readers,task});
    return task;
  };
}

export class NeighborOutboxReads {
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly remote: ReturnType<typeof shareHistory>;
  private pending = 0;
  private disposed = false;
  constructor(remote: Remote) { this.remote = shareHistory(remote); }

  observe(target: ContentTarget, event: NostrEvent) {
    for (const row of this.subscriptions.values()) {
      const match = row.targets.find(item => sameTarget(target, item.route));
      if (!match || !row.filters.some(filter => queryMatches(event, filter, 'live')) ||
        row.acknowledged.has(event.id) || row.queue.some(item => item.event.id === event.id)) continue;
      if (row.queue.length >= 64) row.queue.shift();
      row.queue.push({target:match, event});
    }
  }
  close() { this.disposed = true; this.subscriptions.clear(); }

  async dispatch(catalog: NeighborCatalog, owner: NeighborScope, request: Record<string,unknown>, assertActive: () => void): Promise<Record<string,unknown>> {
    const active = () => { assertActive(); if (this.disposed) throw new NeighborError('denied'); };
    const scope = {...owner, assertActive:active};
    active();
    if (request.type === 'neighbor.outboxRead') {
      if (this.pending >= QUERY_LIMITS.concurrent) throw new NeighborError('denied');
      this.pending++;
      try { return await this.read(catalog, scope, request.payload); } finally { this.pending--; }
    }
    if (typeof request.token !== 'string' || !request.token.length || request.token.length > 128) invalid();
    const token = request.token as string;
    if (request.type === 'neighbor.outboxClose') return this.stop(token);
    if (request.type === 'neighbor.outboxStart') {
      const subscription=parseOutboxSubscribe(request.payload,privateRelay);
      return this.subscribe(catalog,owner,token,subscription.filters,subscription.options.relays,subscription.options.limit,active);
    }
    if (request.type !== 'neighbor.outboxPoll') return invalid();
    try {return await this.poll(catalog,owner,token,active);}
    catch (error) {
      if (error instanceof NeighborError && error.code==='not found') {this.stop(token);return {error:'revoked'};}
      throw error;
    }
  }

  stop(token:string) { this.subscriptions.delete(token); return {}; }

  private acknowledge(sub:Subscription,events:readonly NostrEvent[]) {
    for (const event of events) {
      sub.acknowledged.add(event.id);
      if (sub.acknowledged.size>512) sub.acknowledged.delete(sub.acknowledged.values().next().value!);
    }
  }

  // The link may appear after the napplet starts. Pull each newly offered source once
  // and recheck membership, offer and mute before handing any reply to that document.
  private refresh(catalog:NeighborCatalog,owner:NeighborScope,token:string,sub:Subscription,current:Resolved[]) {
    const keep=new Set<string>();
    const active=()=>{
      owner.assertActive();
      if (this.subscriptions.get(token)!==sub || this.disposed) throw new NeighborError('denied');
    };
    const scope={...owner,assertActive:active};
    if (!sub.filters.some(filter=>filter.limit!==0)) return [];
    for (const target of current) for (const source of target.route.peers.filter(peer=>canRead(target.route,peer))) {
      const key=JSON.stringify([target.address,source.peerKey,source.session]);
      keep.add(key);
      if (sub.sources.has(key) || sub.sources.size>=16) continue;
      const task=this.remote(catalog,scope,source,target.route,sub.filters);
      if (!task) continue;
      const pending=task.then(async events=>{
        active();
        const latest=await targets(catalog,scope,[target.address]);
        active();
        if (sub.sources.get(key)!==pending) return;
        for (const event of events) {
          const row={target,source,event};
          if (!visible(row,latest) || sub.acknowledged.has(event.id) || sub.queue.some(item=>item.event.id===event.id)) continue;
          if (sub.queue.length>=64) break;
          sub.queue.push(row);
        }
      }).catch(()=>{ /* A closed or unreachable source contributes no events. */ });
      sub.sources.set(key,pending);
    }
    for (const key of sub.sources.keys()) if (!keep.has(key)) sub.sources.delete(key);
    return [...sub.sources.values()];
  }

  async poll(catalog:NeighborCatalog,owner:NeighborScope,token:string,active:()=>void) {
    const sub=this.subscriptions.get(token);
    if (!sub) throw new NeighborError('not found');
    const current=await targets(catalog,{...owner,assertActive:active},sub.targets.map(row=>row.address));
    active();
    if (this.subscriptions.get(token)!==sub) throw new NeighborError('not found');
    this.refresh(catalog,owner,token,sub,current);
    sub.queue=sub.queue.filter(row=>visible(row,current) && !sub.acknowledged.has(row.event.id) && utf8Bytes(JSON.stringify(row.event))+24<=bridgeLimit);
    const events=bounded(sub.queue.map(row=>row.event));
    sub.queue.splice(0,events.length);
    this.acknowledge(sub,events);
    return {events};
  }

  private async read(catalog: NeighborCatalog, scope: NeighborScope, payload: unknown) {
    const row = outboxRecord(payload);
    const request = row.type === 'outbox.getEvent' ? parseOutboxEvent(row,privateRelay) : parseOutboxQuery(row,undefined,true,privateRelay);
    const get = request.type === 'outbox.getEvent';
    const filters = get ? [{ids:[request.eventId],limit:1}] : capOutboxFilters(request.filters,OUTBOX_QUERY_COUNTS.events);
    if (filters.some(filter => 'search' in filter)) throw new NeighborError('unsupported');
    const limit = get ? 1 : Math.min(OUTBOX_QUERY_COUNTS.events,request.options.limit);
    const routes = await targets(catalog,scope,request.options.relays);
    try {
      scope.assertActive();
      const deadline = Date.now() + request.options.timeoutMs;
      let incomplete = false;
      const rows: Batch[] = [];
      for (const target of routes) {
        for (const query of chunks(filters)) {
          scope.assertActive();
          const local = await catalog.content.query(scope,target.route,query);
          for (const event of local) rows.push({target,event});
          for (const source of target.route.peers.filter(peer => canRead(target.route,peer))) {
            scope.assertActive();
            const left = deadline - Date.now();
            if (left <= 0) { incomplete = true; break; }
            const pending = this.remote(catalog,scope,source,target.route,query,deadline);
            if (!pending) continue;
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              const events = await Promise.race([pending,new Promise<null>(resolve => { timer = setTimeout(() => resolve(null),left); })]);
              if (events) for (const event of events) rows.push({target,source,event});
              else incomplete = true;
            } catch { incomplete = true; }
            finally { clearTimeout(timer); }
          }
        }
      }
      const latest = await targets(catalog,scope,request.options.relays);
      scope.assertActive();
      const unique = new Map<string,NostrEvent>();
      for (const row of rows) if (visible(row,latest)) unique.set(row.event.id,row.event);
      const selected = selectQueryEvents([...unique.values()],filters).slice(0,limit);
      const events = bounded(selected.map(row => row.event));
      if (events.length < selected.length) incomplete = true;
      const partial = incomplete ? {incomplete:true} : {};
      if (get) return {...(events[0] ? {result:{event:events[0]}} : {error:'not found'}),...partial};
      return {events:events.map(event => ({event})),...partial};
    } catch (error) {
      if (error instanceof NeighborError && error.code==='not found') return {error:'revoked'};
      throw error;
    }
  }

  async subscribe(catalog:NeighborCatalog,owner:NeighborScope,token:string,filters:readonly QueryFilter[],
    addresses:readonly string[],limit:number,active:()=>void) {
    if (this.subscriptions.has(token) || this.subscriptions.size>=3 || this.disposed) throw new NeighborError('denied');
    const sub:Subscription={targets:[],queue:[],filters,acknowledged:new Set(),sources:new Map()};
    this.subscriptions.set(token,sub);
    const check=()=>{active();if(this.subscriptions.get(token)!==sub)throw new NeighborError('denied');};
    const scope={...owner,assertActive:check};
    try {
      sub.targets=await targets(catalog,scope,addresses);
      const rows:Batch[]=[];
      for (const target of sub.targets) {
        const events=await catalog.content.query(scope,target.route,filters);
        for (const event of events) rows.push({target,event});
      }
      check();
      const pulls=this.refresh(catalog,owner,token,sub,sub.targets);
      if (pulls.length) {
        let timer:ReturnType<typeof setTimeout>|undefined;
        try {
          await Promise.race([Promise.all(pulls),new Promise<void>(resolve=>{timer=setTimeout(resolve,1600);})]);
        } finally {clearTimeout(timer);}
      }
      const latest=await targets(catalog,scope,addresses);
      check();
      const replay=[...rows,...sub.queue.filter(row=>row.source)].filter(row=>visible(row,latest));
      const unique=new Map(replay.map(row=>[row.event.id,row.event]));
      const selected=selectQueryEvents([...unique.values()],filters).slice(0,limit);
      const events=bounded(selected.map(row=>row.event));
      this.acknowledge(sub,events);
      sub.queue=sub.queue.filter(row=>!row.source && !sub.acknowledged.has(row.event.id));
      return {events};
    } catch(error) {
      if (this.subscriptions.get(token)===sub) this.subscriptions.delete(token);
      if (sub.targets.length && error instanceof NeighborError && error.code==='not found') return {error:'revoked',events:[]};
      throw error;
    }
  }
}
