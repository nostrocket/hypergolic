import assert from 'node:assert/strict';
import test from 'node:test';
import {createCapabilityBroker} from '../../src/runtime/capability-broker.ts';
import {CAPABILITY_DOMAINS} from '../../src/runtime/capability-definition.ts';
import {capabilityReceiver} from '../../src/runtime/capability-receiver.ts';
import {capabilityEntry, capabilityText} from '../../src/runtime/capability-registry.ts';
import {createRuntimeOwner} from '../../src/runtime/runtime-owner.ts';
import {supportForDomain} from '../../src/runtime/support-report.ts';
import {accessIconPath} from '../../src/shell/access-icon.ts';
import {launchAccessCopy} from '../../src/shell/launch-access-copy.ts';

test('every capability is registered once with its handler, wording and icon', () => {
  for (const domain of CAPABILITY_DOMAINS) {
    const entry = capabilityEntry(domain);
    assert(entry, domain);
    assert(entry.reply || entry.lanes.length, `Nothing handles ${domain}`);
    assert.deepEqual(launchAccessCopy(domain, false), {name: entry.name, description: entry.access});
    assert.equal(supportForDomain(domain).detail, entry.support);
    assert.equal(accessIconPath(domain), entry.icon);
  }
});

test('names from a napplet cannot reach an inherited property or an ungrantable entry', () => {
  for (const name of ['__proto__', 'constructor', 'toString', '', 'unknown']) {
    assert.equal(capabilityEntry(name), undefined);
    assert.equal(capabilityText(name), undefined);
  }
  for (const name of ['shell', 'dm']) {
    assert.equal(capabilityEntry(name), undefined);
    assert(capabilityText(name));
  }
});

test('services are passed by name, not as further positional parameters', () => {
  assert.equal(createRuntimeOwner.length, 3);
  assert.equal(capabilityReceiver.length, 4);
  assert.equal(createCapabilityBroker.length, 3);
});
