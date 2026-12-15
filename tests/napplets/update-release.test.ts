import assert from 'node:assert/strict';
import test from 'node:test';
import {releaseDetails} from '../../src/napplets/update-release.ts';
import {releaseLabels} from '../../src/shell/update-presentation.ts';

const publication = (content: string, tags: string[][] = []) => ({content, tags, created_at: 1797321600});

test('signed Podcast descriptions provide release versions without masquerading as release notes', () => {
  const currentRelease = releaseDetails(publication('Discover podcasts on Nostr. Version 0.1.0-alpha.1.'));
  const proposedRelease = releaseDetails(publication('Discover podcasts on Nostr. Version 0.2.0.'));
  assert.deepEqual(releaseLabels({currentRelease, proposedRelease,previousEventId:'a',nextEventId:'b'}), ['0.1.0-alpha.1','0.2.0']);
  assert.equal(proposedRelease.notes, undefined);
});

test('publisher notes are bounded, plain display hints and ambiguous version declarations are ignored', () => {
  const tags = [['version','v2.0.0+build.3'],['release-notes','Queue\u202erepaired\nUpdated player']];
  assert.deepEqual(releaseDetails(publication('General description.', tags)), {
    version:'2.0.0+build.3', notes:'Queue repaired\nUpdated player', publishedAt:1797321600,
  });
  assert.equal(releaseDetails(publication("What's new: Faster startup.")).notes,'Faster startup.');
  assert.equal(releaseDetails(publication('Version 2.1.0.', [...tags,['version','1.2.0']])).version,undefined);
  assert.equal(releaseDetails(publication('Version 1.0.0.\nVersion 2.0.0.')).version,undefined);
  assert.equal(releaseDetails(publication('Changelog: ' + 'a'.repeat(5000))).notes?.length,1201);
  assert.equal(releaseDetails(publication('Use version 8.0.0 for Android')).version,undefined);
});

test('missing and repeated labels retain distinct release references without displaying full hashes', () => {
  for (const content of ['','Version 1.0.0.']) {
    const release = releaseDetails(publication(content));
    const [previous, next] = releaseLabels({currentRelease:release,proposedRelease:release,
      previousEventId:'a'.repeat(64),nextEventId:'b'.repeat(64)});
    assert.notEqual(previous,next);
    assert.ok(previous.length < 64 && next.length < 64);
  }
});
