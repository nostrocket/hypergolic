import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {dirname, join} from 'node:path';
import {base64urlnopad} from '@scure/base';
import {encounterLifetime, makeEncounterInvite, parseEncounterInvite} from '../../src/neighbor/encounter-invite.ts';
import {EncounterSession} from '../../src/neighbor/encounter-session.ts';

const owner = {user:'a'.repeat(64), assertActive() {}};
const issuer = '1'.repeat(64), secret = '2'.repeat(64);
const now = 1_800_000_000_000;
const original = makeEncounterInvite(issuer,secret,'朋友 · Sitges 🌊',now);

test('QR/NFC use the same bounded canonical URI with the exact Unicode room and native issuer', () => {
  assert.deepEqual(parseEncounterInvite(original.uri,now),original);
  assert.ok(original.uri.length <= 1024);
  const unicode = makeEncounterInvite(issuer,secret,'山'.repeat(128),now);
  assert.deepEqual(parseEncounterInvite(unicode.uri,now),unicode);
  const prefix = original.uri.slice(0,original.uri.lastIndexOf('.') + 1);
  for (const bad of [original.uri + '=',original.uri+'\n',original.uri.replace(/#/, '?'),prefix+'!',
    prefix+base64urlnopad.encode(Uint8Array.of(0xfe)),original.uri.repeat(8),original.uri.replace(issuer,'f'.repeat(63)),
    prefix+base64urlnopad.encode(new TextEncoder().encode('\u202e Spoof')), 'https://invalid.example/test', undefined]) {
    assert.throws(()=>parseEncounterInvite(bad,now));
  }
  assert.throws(()=>makeEncounterInvite(issuer,secret,'\ud800',now));
  assert.throws(()=>parseEncounterInvite(original.uri,original.expiresAt));
  assert.equal(original.expiresAt - now, encounterLifetime);
  const remint = makeEncounterInvite(issuer,secret,'New',now+90_000,original.expiresAt);
  assert.equal(remint.expiresAt,original.expiresAt);
  assert.throws(()=>makeEncounterInvite(issuer,secret,'New',original.expiresAt,original.expiresAt),/expired/);
  assert.equal(encounterLifetime, 180_000);
  const legacyExpiry = Math.floor(now / 1000) + 900;
  const legacy = original.uri.replace('.' + original.expiresAt / 1000 + '.', '.' + legacyExpiry + '.');
  assert.equal(parseEncounterInvite(legacy,now).expiresAt, legacyExpiry * 1000);
  assert.throws(()=>parseEncounterInvite(legacy,now-61_000));
});

test('only a response for the claimed session, issuer, owner and request resolves the review', t => {
  const state = new EncounterSession(()=>now);
  t.after(()=>state.cancel(owner.user));
  state.start(owner,original,{role:'receiver',request:'request',ticketToken: secret});
  const observers:string[] = [];
  const stop = state.subscribe(()=>{ observers.push(state.status(owner.user)!.phase); });
  t.after(stop);
  assert.equal(state.claim(owner.user,issuer,'session')?.invite,original.uri);
  assert.equal(state.claim(owner.user,issuer,'session'),undefined);
  state.finishClaim(owner.user,issuer,'another session','request','received');
  state.finishClaim(owner.user,issuer,'session','another request','received');
  state.finishClaim(owner.user,'other','session','request','received');
  state.finishClaim('other user',issuer,'session','request','received');
  assert.equal(state.status(owner.user)?.phase,'requested');
  assert.equal(state.status(owner.user)?.ticketToken,undefined);
  state.finishClaim(owner.user,issuer,'session','request','received');
  assert.deepEqual(observers,['requested','received']);
  assert.equal(state.status(owner.user)?.ticketToken,secret);
  assert.equal(state.status('other user'),null);
  stop();
});

test('a late transport failure cannot reject a new scan on the same connection', t => {
  const state = new EncounterSession(()=>now);
  t.after(()=>state.cancel(owner.user));
  for (const request of ['first', 'next']) {
    state.start(owner, original, {role:'receiver', request});
    assert.ok(state.claim(owner.user, issuer, 'session'));
  }
  state.finishClaim(owner.user, issuer, 'session', 'first', 'unconfirmed');
  assert.equal(state.status(owner.user)?.phase, 'requested');
  state.finishClaim(owner.user, issuer, 'session', 'next', 'unconfirmed');
  assert.equal(state.status(owner.user)?.phase, 'unconfirmed');
  assert.equal(state.claim(owner.user, issuer, 'session'), undefined);
});

test('concurrent claims are reserved once and cancellation revokes an outstanding transaction lease', async t => {
  const state = new EncounterSession(()=>now);
  t.after(()=>state.cancel(owner.user));
  state.start(owner,original,{role:'sender',channelKey:'room'});
  let release!:()=>void;
  const pending = state.redeem(owner, original.uri, async (lease,room) => {
    assert.equal(room,'room');
    await new Promise<void>(resolve=>{release=resolve;});
    lease.assertActive();
  });
  assert.equal(await state.redeem(owner,original.uri,async()=>assert.fail('Duplicate redemption')),false);
  state.cancel(owner.user);
  release();
  assert.equal(await pending,false);
  assert.equal(state.status(owner.user),null);
});

test('a redeemed invitation reports which phone received it', async t => {
  const state = new EncounterSession(()=>now);
  t.after(()=>state.cancel(owner.user));
  state.start(owner,original,{role:'sender',channelKey:'room'});
  assert.equal(state.status(owner.user)?.peerKey,undefined);
  assert.equal(await state.redeem(owner,original.uri,async()=>{},'f'.repeat(64)),true);
  assert.deepEqual(state.status(owner.user),{role:'sender',phase:'consumed',peerKey:'f'.repeat(64)});
});

test('authority rotation, reissue, and restart invalidate the old bearer', async t => {
  let active = true;
  const scoped = {user:owner.user,assertActive(){assert.ok(active);}};
  const state = new EncounterSession(()=>now);
  t.after(()=>state.cancel(owner.user));
  const issue = async()=>assert.fail('Invalid invitation issued a ticket');
  state.start(scoped,original,{role:'sender',channelKey:'original'});
  active = false;
  assert.equal(await state.redeem(owner,original.uri,issue),false);
  active = true;
  const replacement = makeEncounterInvite(issuer,'3'.repeat(64),'New',now);
  state.start(scoped,replacement,{role:'sender',channelKey:'new'});
  assert.equal(await state.redeem(owner,original.uri,issue),false);
  assert.equal(await new EncounterSession(()=>now).redeem(owner,replacement.uri,issue),false);
  assert.equal(await state.redeem({...owner,user:issuer},replacement.uri,issue),false);
});

test('an interrupted or switched receiver never resends a bearer to another session', t => {
  const state = new EncounterSession(()=>now);
  t.after(()=>state.cancel(owner.user));
  state.start(owner,original,{role:'receiver',request:'request'});
  assert.ok(state.claim(owner.user,issuer,'first'));
  state.disconnected(owner.user,'different session');
  assert.equal(state.status(owner.user)?.phase,'requested');
  state.disconnected(owner.user,'first');
  assert.equal(state.status(owner.user)?.phase,'unconfirmed');
  assert.equal(state.claim(owner.user,issuer,'second'),undefined);
  state.start(owner,original,{role:'receiver',request:'new'});
  assert.equal(state.matchesPeer(owner.user,secret),false);
  assert.equal(state.status(owner.user)?.phase,'mismatch');
  assert.equal(state.claim(owner.user,secret,'third'),undefined);
  assert.equal(state.matchesPeer(owner.user,secret),false);
  state.cancel(owner.user);
  assert.equal(state.matchesPeer(owner.user,secret),true);
});

test('Nearby invite presentation, Bluetooth cancellation and save retries preserve the active flow', t => {
  assert.ok(t.filePath);
  const worker = join(dirname(t.filePath), 'neighbor-invite-presentation-worker.mts');
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', worker], {encoding:'utf8', timeout:20_000});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
