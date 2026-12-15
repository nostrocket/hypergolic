import test from 'node:test';
import assert from 'node:assert/strict';
import {changedUpdateAccess, forInstalledPin, checkLabel} from './update-presentation.ts';

const pin = {id:'pin', publisher:'a', appId:'notes', title:'Notes', version:'1', source:'published', eventId:'first'} as const;
test('a badge applies only to its installed revision, including after a failed refresh', () => {
  const saved = {pin, eventId:'second', checkedAt:10, failed:true};
  assert.equal(forInstalledPin([saved],pin),saved);
  for (const change of [{eventId:'second'}, {id:'replacement'}, {publisher:'other'}, {version:'2'}]) {
    assert.equal(forInstalledPin([saved],{...pin,...change}),undefined);
  }
  assert.equal(forInstalledPin([{pin,eventId:pin.eventId}],pin),undefined);
  assert.match(checkLabel(saved),/Check failed · Last checked/);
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
