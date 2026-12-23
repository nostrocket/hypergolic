import test from 'node:test';
import assert from 'node:assert/strict';
import {PublishedLoadError} from '../napplets/loader.ts';
import {PublishedTransferError} from '../napplets/native-transfer.ts';
import {ShellStorageError} from '../storage/ports.ts';
import {ReviewBusyError} from './review-slot.ts';
import {changedUpdateAccess, forInstalledPin, checkLabel, updateActivity, updateDetails, updateFailure} from './update-presentation.ts';

const pin = {id:'pin', publisher:'a', appId:'notes', title:'Notes', version:'1', source:'published', eventId:'first'} as const;
test('a badge applies only to its installed revision, including after a failed refresh', () => {
  const saved = {pin, eventId:'second', checkedAt:10, failed:true};
  assert.equal(forInstalledPin([saved],pin),saved);
  for (const change of [{eventId:'second'}, {id:'replacement'}, {publisher:'other'}, {version:'2'}]) {
    assert.equal(forInstalledPin([saved],{...pin,...change}),undefined);
  }
  assert.equal(forInstalledPin([{pin,eventId:pin.eventId}],pin),undefined);
  assert.equal(checkLabel(saved), 'Check failed · Last successful check ' + new Date(10).toLocaleString());
  assert.equal(checkLabel({...saved,failed:false}), 'Last successful check ' + new Date(10).toLocaleString());
  assert.match(checkLabel({pin,failed:true}),/Couldn’t check/);
  assert.equal(checkLabel({pin}),'Not checked yet');
});

test('an access change shows promotions, demotions, removals and unknown previous grants distinctly',()=>{
  const next = {domains:['identity'],optionalDomains:['relay']};
  assert.match(changedUpdateAccess(next)[0]!, /unavailable/);
  assert.deepEqual(changedUpdateAccess({...next,previousDomains:['relay','theme'],previousOptionalDomains:['identity']}),
    ['Now required · identity','Now optional · relay','Removed · theme']);
  assert.deepEqual(changedUpdateAccess({...next, previousDomains:next.domains,previousOptionalDomains:next.optionalDomains}),
    ['No changes to requested access.']);
});

test('saved data that changed during a review can be reviewed again', () => {
  const failure = updateFailure(new ShellStorageError('TARGET_RETAINED'), 'install');
  assert.equal(failure.retry, true);
  assert.match(failure.text, /choose which copy/);
});

test('Home explains each failure without echoing relay messages or offering to replay approvals', () => {
  const lookup = updateFailure(new PublishedLoadError('PUBLISHED_LOOKUP_UNAVAILABLE'), 'lookup');
  assert.equal(lookup.retry, true);
  assert.match(lookup.text, /Lookup relays/);
  assert.equal(updateActivity.waiting, 'Waiting for connection…');
  for (const [code, message] of [
    ['PUBLISHED_NOT_FOUND', /didn’t have/],
    ['PUBLISHED_REVISION_CONFLICT', /conflict/],
    ['PUBLISHED_LOAD_FAILED', /verify the signed/],
    ['PUBLISHED_UNSUPPORTED_MANIFEST', /unsupported/],
    ['PUBLISHED_NO_DOWNLOAD_SERVER', /no download server/],
    ['PUBLISHED_HASH_MISMATCH', /hash/],
    ['PUBLISHED_INVALID_HTML', /HTML format/],
  ] as const) {
    const issue = updateFailure(new PublishedLoadError(code), 'download');
    assert.match(issue.text, message);
    assert.equal(issue.retry, false);
  }
  assert.equal(updateFailure(new PublishedLoadError('PUBLISHED_DOWNLOAD_UNAVAILABLE'), 'download').retry, true);
  assert.match(updateFailure(new ReviewBusyError(), 'review').text, /other review/);
  assert.match(updateFailure(new ShellStorageError('REVOKED'), 'lookup').text, /no longer current/);
  assert.match(updateFailure(new PublishedTransferError(), 'staging').text, /verified.*prepared/);
  assert.match(updateFailure(new ShellStorageError('STORAGE_INDETERMINATE'), 'install').text, /confirm installation/);
  assert.match(updateFailure(new Error(), 'launch').text, /installed but couldn’t open/);
  const privateError = new Error('wss://example.invalid/private');
  const report = {queueMs:30, elapsedMs:250, connectedMs:32, firstEventMs:49, eoseMs:61, firstResultMs:65, attempts:2, retries:1, peers:3, pathChanges:1, url:privateError.message};
  const issue = updateFailure(privateError, 'review',report);
  const details = updateDetails(issue);
  assert.doesNotMatch(issue.text + details,/example|private/);
  assert.match(details,/First connection · 32 ms.*First event · 49 ms.*End of stored events · 61 ms/s);
  assert.match(details,/Review.*250 ms.*Queue · 30 ms.*First result · 65 ms.*Retries · 1.*Network changes · 1/s);
});

test('Settings explains a rollback or a missing release without treating either as a declined review', () => {
  const rollback = updateFailure(new PublishedLoadError('PUBLISHED_REVISION_CONFLICT'), 'lookup');
  assert.equal(rollback.text, 'The signed releases conflict or changed during review. Check for updates again later.');
  const missing = updateFailure(new PublishedLoadError('PUBLISHED_NOT_FOUND'), 'lookup');
  assert.match(missing.text, /Check your relay settings/);
  assert.doesNotMatch(missing.text, /cancel|postpone|remove|unpin/i);
});
