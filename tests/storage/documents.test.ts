import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DiskSQLite, registration} from './harness.ts';
import {openShellDatabase} from '../../src/storage/database.ts';

test('documents survive reopen and reject concurrent stale writes while isolating accounts and napplets', async () => {
  const disk = new DiskSQLite();
  const owner = registration();
  let db = await openShellDatabase(disk,'android');
  const file = '/Documents/Example.txt';
  const request = (type: string, fields: Record<string,unknown> = {}) => db.document!(owner,{type:'fs.' + type,...fields});
  const write = (data:string, options:object) => request('write',{path:file,data:btoa(data),options});
  try {
    assert.deepEqual(await write('hello',{ifAbsent:true}),{result:{bytesWritten:5,size:5}});
    const {metadata} = await request('stat',{path:file});
    const ifRevision = (metadata as {revision:string}).revision;
    const results = await Promise.all([write('welcome',{ifRevision}),write('stale',{ifRevision})]);
    assert.deepEqual(results[1],{error:'conflict'});
    const {entries} = await request('list',{path:'/Documents'});
    assert.equal((entries as unknown[]).length,1);
    assert.deepEqual(await request('read',{path:file,options:{offset:1,length:3}}),{result:{data:btoa('elc'),offset:1,bytesRead:3,eof:false,size:7}});
    for (const path of ['/Documents/../bad','/Documents//bad','/Documents/a\\b']) {
      assert.deepEqual(await request('write',{path,data:''}),{error:'invalid-path'});
    }
    assert.deepEqual(await request('write',{path:file,data:'YR=='}),{error:'invalid-data'});
    for (const other of [registration({appId:'other'}),registration({user:'aa'.repeat(32)}),registration({publisher:'bb'.repeat(32)})]) {
      assert.deepEqual(await db.document!(other,{type:'fs.stat',path:file}),{error:'not-found'});
    }
    await db.close();
    db = await openShellDatabase(disk,'ios');
    assert.deepEqual(await request('read',{path:file}),{result:{data:btoa('welcome'),offset:0,bytesRead:7,eof:true,size:7}});
  } finally {
    await db.close();
    disk.cleanup();
  }
});

test('reviewed trees move and remove atomically across restart and preserve flat grants', async t => {
  const disk = new DiskSQLite();
  let db = await openShellDatabase(disk,'android');
  t.after(async () => { await db.close(); disk.cleanup(); });
  const flat = registration();
  const owner = {...flat,fsProfile:'documents-tree-v1' as const};
  const op = (type:string, fields:Record<string,unknown>) => db.document!(owner,{type:'fs.'+type,...fields});
  const nested = '/Documents/🎧a%/b_';
  const file = nested + '/text';
  assert.deepEqual((await op('stat',{path:'/'})).metadata,{path:'/',kind:'directory',permissions:['list','watch']});
  assert.deepEqual(await op('mkdir',{path:nested}),{error:'not-found'});
  assert.deepEqual(await op('mkdir',{path:nested,options:{recursive:true}}),{});
  assert.deepEqual(await db.document!(flat,{type:'fs.stat',path:nested}),{error:'not-found'});
  assert.deepEqual(await db.document!(flat,{type:'fs.list',path:'/Documents'}),{entries:[]});
  assert.deepEqual(await db.document!(flat,{type:'fs.remove',path:'/Documents/🎧a%',recursive:true}),{error:'unsupported'});
  await op('write',{path:file,data:btoa('retained')});
  assert.deepEqual(await op('remove',{path:nested}),{error:'conflict'});
  await op('mkdir',{path:'/Documents/ax'});
  await op('mkdir',{path:'/Documents/café'});
  assert.deepEqual(await op('mkdir',{path:'/Documents/cafe\u0301'}),{error:'conflict'});
  assert.deepEqual(await op('move',{fromPath:nested,toPath:'/Documents/cafe\u0301'}),{error:'conflict'});
  assert.deepEqual(await op('move',{fromPath:'/Documents/🎧a%',toPath:'/Documents/ax'}),{error:'conflict'});
  assert.deepEqual(await op('move',{fromPath:'/Documents/🎧a%',toPath:nested+'/new'}),{error:'conflict'});
  assert.deepEqual(await op('move',{fromPath:'/Documents/🎧a%',toPath:'/Documents/moved'}),{});
  await db.close(); db = await openShellDatabase(disk,'ios');
  const relocated = '/Documents/moved/b_/text';
  const metadata = (await op('stat',{path:relocated})).metadata as {revision:string};
  assert.equal((await op('read',{path:relocated})).result instanceof Object,true);
  assert.deepEqual(await op('remove',{path:'/Documents/moved',recursive:true}),{});
  assert.deepEqual(await op('stat',{path:relocated}),{error:'not-found'});
  assert.ok((await op('stat',{path:'/Documents/ax'})).metadata);
  await op('mkdir',{path:nested,options:{recursive:true}});
  await op('write',{path:file,data:btoa('new')});
  assert.deepEqual(await op('write',{path:file,data:'',options:{ifRevision:metadata.revision}}),{error:'conflict'});
});
