import assert from 'node:assert/strict';
import test from 'node:test';
import {naddrEncode} from 'nostr-tools/nip19';
import {packagedEntries} from '../../src/napplets/packaged-entries.ts';
import {readPackagedPublication} from '../../src/napplets/packaged-publication.ts';
import {releasePublishedArtifact} from '../../src/napplets/verified-artifact.ts';

test('the initial profile option is the exact signed publication with an ordinary optional intent grant', async () => {
  const id = '260c0022cd659e56261edfed046d1e8755bff8bcb22c7d6189a042fe2e5c3d6e';
  const entry = packagedEntries.find(value => value.eventId === id);
  assert.ok(entry);
  const {pubkey} = entry.signedEvent as {pubkey: string};
  const url = 'nostr:' + naddrEncode({pubkey, kind:35129, identifier:'profile'});
  const saved = await readPackagedPublication(packagedEntries, url, id, () => undefined);
  assert.ok(saved);
  try {
    assert.ok(saved.manifest.optionalDomains.includes('intent'));
    assert.ok(saved.manifest.tags.some(tag => tag[0] === 'i' && tag[1] === 'napplet:profile/open' && tag[2] === 'pubkey'));
    assert.equal(await readPackagedPublication(packagedEntries,url,'0'.repeat(64),()=>undefined), null);
    await assert.rejects(readPackagedPublication([{...entry, readHtml:()=>new Uint8Array()}],url,id,()=>undefined));
  } finally { releasePublishedArtifact(saved); }
});
