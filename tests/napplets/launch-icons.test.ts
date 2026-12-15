import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test, {type TestContext} from 'node:test';
import {deferred, DiskSQLite, hex} from '../storage/harness.ts';
import {bindLaunchIconOwner} from '../../src/napplets/launch-icon-owner.ts';
import type {TransitionSnapshot} from '../../src/security/identity-transition.ts';
import {createLaunchReviewMedia} from '../../src/napplets/launch-review-media.ts';
import {createLaunchIconDisk, LAUNCH_ICON_DATABASE, ICON_IDLE_MS, MAX_ICON_BYTES} from '../../src/napplets/launch-icon-disk.ts';
import type {PublishedLaunchIcon} from '../../src/napplets/verified-launch-metadata.ts';
import type {PublishedArtifactSource} from '../../src/napplets/loader.ts';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNM0AAAAASUVORK5CYII=','base64');
const fixture=(n:number, size=png.length+1) => {
  const bytes=Buffer.alloc(size,n);
  png.copy(bytes);
  return {bytes, icon:{mime:'image/png',hash:createHash('sha256').update(bytes).digest('hex'),serverHints:['https://fixture.example.org/']}};
};
const {icon,bytes}=fixture(1);
const disk=(t:TestContext)=>{const db=new DiskSQLite(); t.after(()=>db.cleanup());return db;};
const signal=()=>new AbortController().signal;
const owner=(icons:PublishedLaunchIcon[],user=hex(1),epoch=1)=>({user,epoch,icons});
const media=(db:DiskSQLite|undefined,readHtml:PublishedArtifactSource['readHtml'])=>createLaunchReviewMedia(
  {async readProfile(){return null;}},async()=>assert.fail(),{readHtml},db);

for(const size of [1,8,9,16,64]) test('warm and offline pinned icons avoid network reads at '+size+' pins',async t=>{
  const db=disk(t);
  const files=Array.from({length:size},(_,i)=>fixture(i)), icons=files.map(file=>file.icon);
  let reads=0,running=0,peak=0;
  const open=()=>{
    const reader=media(db,async hash=>{
      reads++;running++;peak=Math.max(running,peak);
      await new Promise(resolve=>setImmediate(resolve));
      running--;
      return files.find(file=>file.icon.hash===hash)!.bytes;
    });
    reader.setIconOwner!(owner(icons));
    return reader;
  };
  const first=open();
  const uris=await Promise.all(icons.map(key=>first.readIcon(key,signal(),'visible')));
  assert.equal(reads,size);
  assert.equal(peak,Math.min(2,size));
  assert.deepEqual(icons.map(key=>first.cachedIconUri!(key)),uris);
  await Promise.all(icons.map(key=>first.readIcon(key,signal(),'visible')));
  assert.equal(reads,size);
  await first.closeIcons!();
  const second=open();
  assert.deepEqual(await Promise.all(icons.map(key=>second.readIcon(key,signal(),'local'))),uris);
  assert.equal(reads,size);
  assert.deepEqual(second.cachedIcon!(icons[0]!),new Uint8Array(files[0]!.bytes));
  await second.closeIcons!();
});

test('coalesced artwork has independent cancellation and the last view releases the transport',async()=>{
  const gate=deferred(), seen:AbortSignal[]=[];
  const reader=media(undefined,async(_hash,_hints,_limit,s)=>{seen.push(s);await gate.promise;return bytes;});
  const controllers=Array.from({length:4},()=>new AbortController());
  const calls=controllers.map(c=>reader.readIcon(icon,c.signal));
  controllers[0]!.abort();
  await assert.rejects(calls[0]!);
  assert.equal(seen.length,1);
  assert.equal(seen[0]!.aborted,false);
  gate.resolve();
  assert.equal(new Set(await Promise.all(calls.slice(1))).size,1);
  const next=new AbortController(), other=fixture(2).icon;
  const dropped=reader.readIcon(other,next.signal);
  next.abort();
  assert.equal(seen[1]!.aborted,true);
  await assert.rejects(dropped);
  assert.equal(reader.cachedIconUri!(other),undefined);
});

test('same-tick reattachment after unmount or local miss never joins an abandoned request',async t=>{
  const db=disk(t),reader=media(db,async()=>bytes);
  reader.setIconOwner!(owner([icon]));
  const local=assert.rejects(reader.readIcon(icon,signal(),'local'));
  const controller=new AbortController();
  const stale=assert.rejects(reader.readIcon(icon,controller.signal,'visible'));
  controller.abort();
  const visible=reader.readIcon(icon,signal(),'visible');
  await Promise.all([local,stale]);
  assert.equal(await visible,'data:image/png;base64,'+bytes.toString('base64'));
  await reader.closeIcons!();
});

test('approval promotes verified bytes, unapproved replacement stays out and unpin prunes only the removed file',async t=>{
  const db=disk(t),candidate=fixture(2);
  const first=media(db,async hash=>hash===icon.hash?bytes:candidate.bytes);
  first.setIconOwner!(owner([]));
  await first.readIcon(icon,signal());
  first.setIconOwner!(owner([icon]));
  await first.readIcon(candidate.icon,signal());
  await first.closeIcons!();
  const raw=db.raw(LAUNCH_ICON_DATABASE);
  assert.deepEqual(raw.prepare('SELECT content FROM artwork').all().map(row=>row.content),['image/png:'+icon.hash]);
  const updated=media(db,async()=>candidate.bytes);
  updated.setIconOwner!(owner([icon]));
  await updated.readIcon(candidate.icon,signal());
  updated.setIconOwner!(owner([candidate.icon]));
  await updated.closeIcons!();
  assert.deepEqual(raw.prepare('SELECT content FROM artwork').all().map(row=>row.content),['image/png:'+candidate.icon.hash]);
  const final=media(db,async()=>assert.fail());
  final.setIconOwner!(owner([]));
  await final.closeIcons!();
  assert.deepEqual(raw.prepare('SELECT content FROM artwork').all(),[]);
});

test('account, unpin and revision transitions revoke late completions even when the transport ignores cancellation',async t=>{
  const db=disk(t), started=deferred(), old=deferred();
  let reads=0;
  const reader=media(db,async()=>{
    if (++reads===1) {started.resolve();await old.promise;}
    return bytes;
  });
  reader.setIconOwner!(owner([icon]));
  const pending=assert.rejects(reader.readIcon(icon,signal(),'visible'));
  await started.promise;
  reader.setIconOwner!(owner([icon],hex(2),2));
  await pending;
  await assert.rejects(reader.readIcon(icon,signal(),'local'));
  await reader.readIcon(icon,signal(),'visible');
  assert.equal(reads,2);
  reader.setIconOwner!(owner([icon],hex(1),3));
  old.resolve();
  assert.equal(reader.cachedIconUri!(icon),undefined);
  await assert.rejects(reader.readIcon(icon,signal(),'local'));
  const unpin=assert.rejects(reader.readIcon(icon,signal(),'visible'));
  reader.setIconOwner!(owner([],hex(1),3));
  await unpin;
  assert.equal(reader.cachedIconUri!(icon),undefined);
  await reader.closeIcons!();
});

test('a corrupt or expired entry is discarded locally and corrected only by a visible verified read',async t=>{
  const db=disk(t),first=media(db,async()=>bytes);
  first.setIconOwner!(owner([icon]));
  await first.readIcon(icon,signal(),'visible');
  await first.closeIcons!();
  const raw=db.raw(LAUNCH_ICON_DATABASE);
  for (const damage of [()=>raw.prepare('UPDATE artwork SET body=?').run(fixture(2).bytes),
      ()=>raw.prepare('UPDATE artwork SET touched=?').run(Date.now()-ICON_IDLE_MS-1)]) {
    damage();
    let reads=0;
    const reader=media(db,async()=>{reads++;return bytes;});
    reader.setIconOwner!(owner([icon]));
    await assert.rejects(reader.readIcon(icon,signal(),'local'));
    assert.equal(reads,0);
    assert.deepEqual(raw.prepare('SELECT content FROM artwork').all(),[]);
    await reader.readIcon(icon,signal(),'visible');
    assert.equal(reads,1);
    await reader.closeIcons!();
  }
});

test('bad content hashes, unsupported bounds and invalid dimensions cannot become trusted icons',async()=>{
  for(const body of [fixture(3).bytes, Buffer.alloc(MAX_ICON_BYTES+1), Buffer.from(bytes)]) {
    let hash=icon.hash;
    if(body.equals(bytes)) {
      body.writeUInt32BE(4097,16);
      hash=createHash('sha256').update(body).digest('hex');
    }
    const reader=media(undefined,async()=>body);
    await assert.rejects(reader.readIcon({...icon,hash},signal()));
    assert.equal(reader.cachedIconUri!(icon),undefined);
  }
});

test('disk eviction is scoped to artwork and bounds both per-account and aggregate bytes',async t=>{
  const db=disk(t),store=createLaunchIconDisk(db),current=()=>true;
  for (const id of [1,2,3]) {
    for(let n=0;n<23;n++) {
      const file=fixture(n,MAX_ICON_BYTES);
      await store.put(hex(id),file.icon,file.bytes,current);
    }
  }
  const rows=db.raw(LAUNCH_ICON_DATABASE).prepare('SELECT owner,sum(length(body)) AS size FROM artwork GROUP BY owner').all();
  assert.equal(rows.length,2);
  assert.ok(rows.every(row=>Number(row.size)<=16*1024*1024));
  assert.ok(rows.reduce((sum,row)=>sum+Number(row.size),0)<=32*1024*1024);
  assert.equal(rows.find(row=>row.owner===hex(3))?.size,21*MAX_ICON_BYTES);
  await store.close();
});

test('storage unavailability degrades to verified memory only',async t=>{
  const db=disk(t);
  db.faults.push({prefix:'OPEN',mode:'before'});
  const reader=media(db,async()=>bytes);
  reader.setIconOwner!(owner([icon]));
  await assert.rejects(reader.readIcon(icon,signal(),'local'));
  const uri=await reader.readIcon(icon,signal(),'visible');
  assert.equal(reader.cachedIconUri!(icon),uri);
  await reader.closeIcons!();
});

test('launch review still starts while a full grid is loading',async()=>{
  const gate=deferred(), seen:string[]=[];
  const files=Array.from({length:4},(_,i)=>fixture(i)), icons=files.map(file=>file.icon);
  const reader=media(undefined,async hash=>{
    seen.push(hash);
    await gate.promise;
    return files.find(file=>file.icon.hash===hash)!.bytes;
  });
  reader.setIconOwner!(owner(icons));
  const calls=icons.map((item,i)=>reader.readIcon(item,signal(),i===3?'review':'visible'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(seen,[icons[0]!.hash,icons[1]!.hash,icons[3]!.hash]);
  gate.resolve();
  await Promise.all(calls);
  assert.equal(seen.at(-1),icons[2]!.hash);
});

test('workspace and identity changes immediately revoke pending and resident Home artwork',async()=>{
  let phase:TransitionSnapshot['phase']='ready';
  let pinned=true;
  const listeners=new Set<() => void>();
  const subscribe=(callback:()=>void)=>{listeners.add(callback);return ()=>{listeners.delete(callback);};};
  const workspace={
    subscribe,
    getSnapshot:()=>({workspace:{pins:pinned?[{source:'published',icon}]:[]}}),
  };
  const identity={
    subscribe,
    getSnapshot:()=>({phase,session:{vault:{selectedPubkey:hex(1),identities:[{pubkey:hex(1),status:'active'}]},epoch:1,workspace}} as unknown as TransitionSnapshot),
  };
  const notify=()=>[...listeners].forEach(callback=>callback());
  const reader=media(undefined,async()=>bytes);
  const release=bindLaunchIconOwner(identity,reader);
  const uri=await reader.readIcon(icon,signal(),'visible');
  assert.equal(reader.cachedIconUri!(icon),uri);
  pinned=false;
  notify();
  assert.equal(reader.cachedIconUri!(icon),undefined);
  await assert.rejects(reader.readIcon(icon,signal(),'visible'));
  pinned=true;
  phase='confirming';
  notify();
  const stale=assert.rejects(reader.readIcon(icon,signal(),'visible'));
  phase='switching';
  notify();
  await stale;
  assert.equal(reader.cachedIconUri!(icon),undefined);
  release();
  assert.equal(listeners.size,0);
  await assert.rejects(reader.readIcon(icon,signal()));
});

test('encoded memory capacity evicts large verified originals before the 64-item count limit',async()=>{
  const files=Array.from({length:4},(_,i)=>fixture(i,MAX_ICON_BYTES));
  const reader=media(undefined,async hash=>files.find(file=>file.icon.hash===hash)!.bytes);
  for(const file of files) await reader.readIcon(file.icon,signal());
  assert.deepEqual(files.map(file=>Boolean(reader.cachedIconUri!(file.icon))),[false,true,true,true]);
});

test('removing an inactive account clears only its saved icons even when the active pins are unchanged', async t => {
  const db = disk(t);
  const reader = media(db,async()=>bytes);
  for (const id of [1,2,3]) {
    reader.setIconOwner!({...owner([icon],hex(id),id),accounts:[hex(1),hex(2),hex(3)]});
    await reader.readIcon(icon,signal(),'visible');
    // Wait on the same serial SQLite queue before leaving the account.
    const missing = fixture(8).icon;
    reader.setIconOwner!({...owner([icon,missing],hex(id),id),accounts:[hex(1),hex(2),hex(3)]});
    await assert.rejects(reader.readIcon(missing,signal(),'local'));
  }
  reader.setIconOwner!({...owner([icon,fixture(8).icon],hex(3),3),accounts:[hex(1),hex(3)]});
  await reader.closeIcons!();
  const rows = db.raw(LAUNCH_ICON_DATABASE).prepare('SELECT owner FROM artwork ORDER BY owner').all();
  assert.deepEqual(rows.map(row => row.owner), [hex(1),hex(3)]);
});
