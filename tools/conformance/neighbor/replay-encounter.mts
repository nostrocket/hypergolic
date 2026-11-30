import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DiskSQLite, hex, registration} from '../../../tests/storage/harness.ts';
import {createNeighborCatalog} from '../../../src/neighbor/catalog.ts';
import {openCatalogStorage} from '../../../src/neighbor/catalog-storage.ts';
import {makeEncounterInvite, parseEncounterInvite} from '../../../src/neighbor/encounter-invite.ts';
import {EncounterSession} from '../../../src/neighbor/encounter-session.ts';

interface Case {issued:boolean; bound:boolean; exact:boolean; fresh:boolean; consent:boolean; redeem:boolean; joined:boolean}
const cases:Case[] = JSON.parse(readFileSync(0,'utf8'));
const disk = new DiskSQLite(), local = registration(), remote = {...local,user:hex(2)};
const random = () => randomBytes(32).toString('hex');
const hash = async (text:string) => createHash('sha256').update(text).digest('hex');
const issuer = hex(10), reader = hex(20), other = hex(30), session = 'mutually-approved-ble';
let now = 1_800_000_000_000;
const host = new EncounterSession(() => now), guest = new EncounterSession(() => now);
try {
  const catalog = createNeighborCatalog(await openCatalogStorage(disk,'android',random),hash,random);
  try {
    await catalog.setLink(local,reader,'proximity',undefined,{session});
    await catalog.setLink(remote,issuer,'proximity',undefined,{session});
    for (const [i,c] of cases.entries()) {
      const name = 'Room ' + i;
      await catalog.createManaged(local,name,false);
      const room = (await catalog.management(local)).rooms.find(room => room.name === name)!;
      const code = makeEncounterInvite(issuer,random(),name,now);
      host.start(local,code,{role:'sender',channelKey:room.channelKey});
      if (!c.issued) host.cancel(local.user);
      const copy = c.exact ? code : makeEncounterInvite(issuer,random(),name,now);
      guest.start(remote,parseEncounterInvite(copy.uri,now),{role:'receiver',request:random()});
      const command = guest.claim(remote.user,c.bound ? issuer : other,session);
      assert.equal(!!command,c.bound,JSON.stringify(c));
      if (!c.fresh) now = code.expiresAt;
      const send = () => host.redeem(local,command?.invite,(owner,channelKey) =>
        catalog.inviteManaged(owner,channelKey,reader,session));
      assert.equal(await send(),c.redeem,JSON.stringify(c));
      assert.equal(await send(),false,'A consumed code must not issue a second ticket');
      const out = await catalog.pendingForPeer(local,reader,session);
      assert.equal(out.invitations.length,c.redeem ? 1 : 0);
      if (out.invitations.length) {
        const ticket = out.invitations[0]!;
        await catalog.receiveInvite(remote,issuer,session,ticket);
        assert.ok(!(await catalog.management(remote)).rooms.some(room => room.name === name));
        if (c.consent) await catalog.acceptInvite(remote,issuer,ticket.token);
        else await catalog.declineInvite(remote,issuer,ticket.token);
        const [decision] = (await catalog.pendingForPeer(remote,issuer,session)).replies;
        await catalog.receiveAcceptance(local,reader,session,decision.token,decision.accepted);
        await catalog.acknowledgeReply(remote,issuer,session,decision.token);
      }
      assert.equal((await catalog.management(remote)).rooms.some(room => room.name === name),c.joined,JSON.stringify(c));
      assert.equal((await catalog.management(local)).rooms.find(room=>room.name===name)!.carriers.includes(reader),c.joined);
      host.cancel(local.user);
      guest.cancel(remote.user);
    }
    assert.equal(cases.length,32);
    console.log(cases.length + ' Lean invitation cases matched the production claim, SQLite ticket and explicit room consent.');
  } finally {await catalog.close();}
} finally {host.cancel(local.user);guest.cancel(remote.user);disk.cleanup();}
