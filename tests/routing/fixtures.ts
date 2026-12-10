import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import { verifyArtifact, verifyManifest } from '../../src/napplets/verified-artifact.ts';
export async function artifact(seed = 9, appId = 'notes', role = 'note', timestamp = 1_800_000_000, conventions = ['napplet:note/open', 'napplet:note/edit']) {
  const secret = new Uint8Array(32); secret[31] = seed;
  const html = new TextEncoder().encode('<!doctype html><html><head></head><body>handler</body></html>');
  const sha = async (bytes: Uint8Array) => Buffer.from(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes))).toString('hex');
  const hash = await sha(html), aggregate = await sha(new TextEncoder().encode(`${hash} /index.html\n`));
  const pubkey = getPublicKey(secret);
  const event = finalizeEvent({ kind: 35129, created_at: timestamp, content: '', tags: [['d', appId], ['path', '/index.html', hash], ['x', aggregate, 'aggregate'], ['requires', 'theme'], ['archetype', role, ...conventions]] }, secret);
  return verifyArtifact(await verifyManifest({ kind: 35129, pubkey, identifier: appId, relayHints: [] }, JSON.parse(JSON.stringify(event))), html);
}

export async function modernHandler(
  advertisements: string[][] = [['z', 'napptest'], ['i', 'napplet:napptest/open', 'msg']],
  domains = ['intent'], seed = 9,
) {
  const secret = new Uint8Array(32); secret[31] = seed;
  const html = new TextEncoder().encode('<!doctype html><html><head></head><body>modern handler</body></html>');
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', html)).toString('hex');
  const pubkey = getPublicKey(secret), identifier = 'modern-handler';
  const event = finalizeEvent({kind: 35129, created_at: 1_800_000_000, content: 'Modern handler',
    tags: [['d', identifier], ['x', hash], ...domains.map(domain => ['R', domain]), ...advertisements]}, secret);
  return verifyArtifact(await verifyManifest({kind: 35129, pubkey, identifier, relayHints: []}, JSON.parse(JSON.stringify(event))), html);
}

export async function rootHandler(seed = 9, timestamp = 1_800_000_000) {
  const secret = new Uint8Array(32); secret[31] = seed;
  const html = new TextEncoder().encode('<!doctype html><html><head></head><body>modern handler</body></html>');
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256',html)).toString('hex');
  const event = finalizeEvent({kind:15129,created_at:timestamp,content:'Root handler',
    tags:[['x',hash],['title','Publisher root'],['z','napptest'],['i','napplet:napptest/open','msg'],['R','intent']]},secret);
  return verifyArtifact(await verifyManifest({kind:15129,pubkey:event.pubkey,identifier:'',relayHints:[]},event),html);
}

export async function snapshotHandler(domains = ['intent'], timestamp = 1_800_000_000) {
  const secret = new Uint8Array(32); secret[31] = 9;
  const html = new TextEncoder().encode('<!doctype html><html><head></head><body>modern handler</body></html>');
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256',html)).toString('hex');
  const signed = finalizeEvent({kind:5129,created_at:timestamp,content:'Snapshot handler',
    tags:[['x',hash],['title','Snapshot handler'],['z','napptest'],['i','napplet:napptest/open','msg'],...domains.map(domain=>['R',domain])]},secret);
  return verifyArtifact(await verifyManifest({kind:5129,eventId:signed.id,pubkey:signed.pubkey},signed),html);
}
