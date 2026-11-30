import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash, randomBytes} from 'node:crypto';
import {finalizeEvent, type NostrEvent} from 'nostr-tools/pure';
import {DiskSQLite, hex, registration} from '../../../tests/storage/harness.ts';
import {createNeighborCatalog} from '../../../src/neighbor/catalog.ts';
import {openCatalogStorage} from '../../../src/neighbor/catalog-storage.ts';

const vectors: {caller:number;address:number;stored:number;left:boolean;resolve:boolean;visible:boolean}[] =
  JSON.parse(readFileSync(0, 'utf8'));
const owner = registration();
const callers = [owner, {...owner,user:hex(7)}, {...owner,publisher:hex(8)}, {...owner,appId:'another-napplet'}];
const random = () => randomBytes(32).toString('hex');
const disk = new DiskSQLite();
try {
  const catalog = createNeighborCatalog(await openCatalogStorage(disk, 'android', random),
    async text => createHash('sha256').update(text).digest('hex'), random);
  try {
    await catalog.setLink(owner,'alpha','proximity',undefined,{session:'connection-1'});
    await catalog.setLink(owner,'beta','proximity',undefined,{session:'connection-2'});
    const [near] = await catalog.list(owner);
    const room = await catalog.create(owner,{name:'Library',autoAccept:true});
    const [alpha,beta] = await catalog.peers(owner,near.id);
    const addresses = [near.address,alpha.address,beta.address,room.address];
    const events: NostrEvent[] = [];
    for (const [index,address] of addresses.entries()) {
      const target = await catalog.resolve(owner,address);
      const event = finalizeEvent({kind:1,created_at:100+index,content:'scope '+index,tags:[]},new Uint8Array(32).fill(1));
      await catalog.content.putEvent(owner,target,JSON.parse(JSON.stringify(event)));
      events.push(event);
    }
    for (const left of [false,true]) {
      if (left) { await catalog.leave(owner,room.id); await catalog.create(owner,{name:'Library',autoAccept:true}); }
      for (const v of vectors.filter(row => row.left === left)) {
        const scope = callers[v.caller], address = addresses[v.address];
        let route;
        try { route = await catalog.resolve(scope,address); }
        catch (error) { assert.match(String(error),/not found/); }
        assert.equal(!!route,v.resolve,JSON.stringify(v));
        const visible = route && (await catalog.content.query(scope,route,[{}])).some(event => event.id === events[v.stored].id);
        assert.equal(!!visible,v.visible,JSON.stringify(v));
      }
    }
    assert.equal(vectors.length,128);
    console.log(vectors.length + ' Lean isolation cases matched the production catalog and signed event store.');
  } finally { await catalog.close(); }
} finally { disk.cleanup(); }
