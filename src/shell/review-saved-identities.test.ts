import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {createLocalKeyNames} from '../identity/local-key-names.ts';
import {compactPublisher, formatNpub} from '../security/public-identity.ts';
import type {VaultSnapshot} from '../security/identity-vault-model.ts';
import {device, hex, open} from '../../tests/review-screens/harness.mts';

const [selected, named, published, unknown] = [hex(1), hex(2), hex(3), hex(4)];
const vault: VaultSnapshot = {vaultId: 'vault', revision: 1, selectedPubkey: selected, pendingDeletion: null,
  identities: [selected, named, published, unknown].map(pubkey => ({pubkey, addedAt: 1, origin: 'imported', status: 'active'}))};
const Action = ({title, onPress}: {title: string; onPress(): void}) => createElement('Pressable', {onPress}, createElement('RCTText', null, title));

async function savedIdentities(t: {after(work: () => void | Promise<void>): void}, changes: Partial<VaultSnapshot> = {}) {
  const records = new Map<string, string>();
  const keyNames = createLocalKeyNames({async getAllKeysAsync() { return [...records.keys()]; }, async getItemAsync(key) { return records.get(key) ?? null; },
    async setItemAsync(key, value) { records.set(key, value); }, async removeItemAsync(key) { return records.delete(key); }});
  await keyNames.save({...vault, selectedPubkey: named}, 'Work', () => {});
  const chosen: string[] = [], deleted: string[] = [];
  const screen = await open(t, 'SavedIdentities', {
    session: {epoch: 0, vault: {...vault, ...changes}}, keyNames, Action,
    transition: {prepareSelect(pubkey: string) { chosen.push(pubkey); }},
    person: {npub: formatNpub(selected), displayName: 'Mira', avatar: {uri: 'data:image/png;base64,AA=='}, avatarKey: 'one'},
    readSavedProfile: async (pubkey: string) => pubkey === published ? {displayName: 'Field\u202e notes', picture: 'https://pictures.example/a'} : null,
    onDelete(pubkey: string) { deleted.push(pubkey); },
  });
  return {screen, keyNames, chosen, deleted};
}

test('each saved identity shows its name beside a short key, and says the whole key aloud', async t => {
  const {screen} = await savedIdentities(t);
  for (const [name, pubkey] of [['Work', named], ['Field notes', published]] as const) {
    assert.ok(screen.text().includes(`${name}\n${compactPublisher(pubkey)}\nUse this identity`), screen.text());
    assert.ok(screen.names().includes(`Use this identity, ${name}, ${formatNpub(pubkey)}`), screen.names().join('\n'));
  }
  assert.ok(screen.text().includes(`Active identity\nMira\n${formatNpub(selected)}`), 'the active key can still be copied whole');
  assert.ok(screen.names().includes(`Use this identity, ${formatNpub(unknown)}`), 'an unnamed identity is known by its key alone');
});

test('only the selected identity loads a picture', async t => {
  await savedIdentities(t);
  assert.equal(JSON.stringify(device.children, ['type', 'children']).split('"Image"').length - 1, 1);
});

test('a renamed identity updates the list, and choosing or deleting uses the right key', async t => {
  const {screen, keyNames, chosen, deleted} = await savedIdentities(t, {identities: vault.identities.slice(0, 2)});
  await screen.act(() => keyNames.save({...vault, selectedPubkey: named}, 'Office', () => {}));
  await screen.press(`Use this identity, Office, ${formatNpub(named)}`);
  await screen.press('Delete identity');
  assert.deepEqual([chosen, deleted], [[named], [named]]);
});

test('an identity being deleted cannot be chosen', async t => {
  const {screen, chosen} = await savedIdentities(t, {pendingDeletion: named,
    identities: vault.identities.slice(0, 2).map(identity => identity.pubkey === named ? {...identity, status: 'deleting'} : identity)});
  await screen.press(`Deletion pending, Work, ${formatNpub(named)}`);
  assert.deepEqual(chosen, []);
  assert.ok(screen.names().includes('Finish deletion'));
});
