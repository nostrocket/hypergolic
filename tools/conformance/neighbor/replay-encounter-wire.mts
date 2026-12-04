import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {Worker} from 'node:worker_threads';
import {makeEncounterInvite} from '../../../src/neighbor/encounter-invite.ts';

type Codec = {name:string; command:string[]};
type Snapshot = {wires:string[]; phase?:string; ticketToken?:string; invitations:{name:string; token:string}[];
  rooms:{name:string; carriers:string[]; invited:string[]}[]};
type Case = {issued:boolean; bound:boolean; exact:boolean; fresh:boolean; consent:boolean; redeem:boolean; joined:boolean};
const codecs:Codec[] = JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
const oracle:Case[] = JSON.parse(readFileSync(new URL('encounter.json', import.meta.url), 'utf8'));
const cases = oracle.filter(row => row.issued && row.bound && row.fresh && (row.exact || row.consent));
assert.equal(cases.length, 3);

function phone(identity:string, peer:string, session:string, codec:Codec) {
  const platform = codec.name === 'iOS' ? 'ios' : 'android';
  const worker = new Worker(new URL('encounter-endpoint.mts', import.meta.url), {workerData:{identity, peer, session, platform}});
  return {
    worker,
    async call(action:string, value?:unknown) {
      const reply = once(worker, 'message');
      worker.postMessage([action, value]);
      const [message] = await reply;
      if (message.error) throw Error(action + ': ' + message.error);
      return message.result;
    },
  };
}
function through(codec:Codec, direction:'send'|'receive', frame:string) {
  const [command, ...args] = codec.command;
  const result = spawnSync(command!, [...args, direction], {input:frame, encoding:'utf8', timeout:10_000});
  if (result.status !== 0) throw Error(codec.name + ' rejected ' + direction + ' ' + result.stderr);
  return result.stdout;
}
async function replay(hostCodec:Codec, guestCodec:Codec) {
  const hostId = '1'.repeat(64), guestId = '2'.repeat(64);
  const host = phone(hostId, guestId, 'issuer-session', hostCodec);
  const guest = phone(guestId, hostId, 'reader-session', guestCodec);
  const endpoints = [[host, hostCodec, guest, guestCodec], [guest, guestCodec, host, hostCodec]] as const;
  const seen = new Set<string>();
  async function settle(predicate:(host:Snapshot, guest:Snapshot)=>boolean) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const states:Snapshot[] = [];
      let count = 0;
      for (const [sender, outgoing, receiver, incoming] of endpoints) {
        const state:Snapshot = await sender.call('snapshot');
        states.push(state);
        for (const raw of state.wires) {
          const wire = through(outgoing, 'send', raw);
          const packet = through(incoming, 'receive', wire);
          assert.deepEqual(JSON.parse(packet), ['CONTROL', JSON.parse(raw)]);
          seen.add(JSON.parse(raw).type);
          await receiver.call('packet', packet);
          count++;
        }
      }
      if (!count && predicate(states[0]!, states[1]!)) return;
      await delay(10);
    }
    throw Error('Invitation did not reach the expected state through ' + hostCodec.name + ' and ' + guestCodec.name);
  }
  try {
    // Exercise a claim queued before native connection and subsequent invitations
    // using an already connected peer. Each endpoint retains its own SQLite catalog.
    const ordered = [...cases].sort((a, b) => Number(b.joined) - Number(a.joined));
    for (const [index, row] of ordered.entries()) {
      const name = 'Wire room ' + index;
      const uri = await host.call('issue', name);
      const scanned = row.exact ? uri : makeEncounterInvite(hostId, '3'.repeat(64), name, Date.now()).uri;
      await guest.call('scan', scanned);
      if (index === 0) {
        await host.call('connect');
        await guest.call('connect');
      }
      await settle((issuer, reader) => row.redeem
        ? issuer.phase === 'consumed' && reader.phase === 'received' && reader.invitations.some(ticket => ticket.name === name)
        : issuer.phase === 'showing' && reader.phase === 'rejected' && reader.invitations.length === 0);
      if (!row.redeem) continue;
      const before:Snapshot = await guest.call('snapshot');
      assert.ok(!before.rooms.some(room => room.name === name), 'A ticket is not membership');
      assert.ok(before.ticketToken, 'Only the received encounter can expose its ticket');
      assert.equal(before.invitations.find(ticket => ticket.name === name)?.token, before.ticketToken);
      await guest.call('decide', row.consent);
      await settle((issuer, reader) => {
        const local = issuer.rooms.find(room => room.name === name)!;
        const remote = reader.rooms.find(room => room.name === name);
        return reader.invitations.length === 0 && !local.invited.includes(guestId)
          && local.carriers.includes(guestId) === row.joined && !!remote === row.joined;
      });
    }
    for (const type of ['encounterClaim','encounterResult','channels','invite','decision','receipt']) {
      assert.ok(seen.has(type), 'Missing production control frame ' + type);
    }
    console.log(hostCodec.name + ' issuer / ' + guestCodec.name + ' reader matched 3 Lean invitation cases across native send and receive.');
  } finally {
    for (const [endpoint] of endpoints) {
      try { await endpoint.call('finish'); } finally { await endpoint.worker.terminate(); }
    }
  }
}
for (const [index, codec] of codecs.entries()) await replay(codec, codecs[(index + 1) % codecs.length]!);
