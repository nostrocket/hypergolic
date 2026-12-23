import { useEffect, useState, useSyncExternalStore, type ComponentType } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { LocalKeyNames } from '../identity/local-key-names';
import type { ReadSavedProfile } from '../identity/identity-service';
import type { IdentitySession, IdentityTransition } from '../security/identity-transition';
import { compactPublisher, formatNpub } from '../security/public-identity';
import { profileName } from './profile-review-person';
import { ShellAvatar, type ShellIdentity } from './ShellAvatar';
import { ShellPressable as Pressable } from './ShellPressable';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';

type Vault = IdentitySession['vault'];
type SavedProfileNames = Readonly<Record<string, string>>;
const noSubscription = () => () => undefined;

/** Names this device already holds. Asking a relay for every saved identity at once would show it they share an owner. */
function useSavedProfileNames(vault: Vault, read: ReadSavedProfile | undefined): SavedProfileNames {
  const [names, setNames] = useState<SavedProfileNames>({});
  useEffect(() => {
    if (!read) return;
    const controller = new AbortController(), {signal} = controller;
    const active = () => { if (signal.aborted) throw Error('Saved identities closed'); };
    for (const {pubkey} of vault.identities) {
      void read(pubkey, signal, active).then(profile => {
        const name = profile && profileName(profile);
        if (name && !signal.aborted) setNames(previous => ({...previous, [pubkey]: name}));
      }).catch(() => { /* The short public key still identifies the row. */ });
    }
    return () => controller.abort();
  }, [vault, read]);
  return names;
}

export function SavedIdentities({session, transition, person, keyNames, readSavedProfile, onDelete, Action}: {
  session: IdentitySession; transition: Pick<IdentityTransition, 'prepareSelect'>;
  /** The selected identity as the header shows it. Only its picture is held in memory. */
  person: ShellIdentity | undefined;
  keyNames: LocalKeyNames | undefined; readSavedProfile: ReadSavedProfile | undefined;
  onDelete: ((pubkey: string) => void) | undefined;
  Action: ComponentType<{title: string; testID: string; onPress: () => void}>;
}) {
  const {styles} = useShellStyles(createStyles);
  const {vault} = session;
  const [selectionError, setSelectionError] = useState('');
  const savedNames = useSavedProfileNames(vault, readSavedProfile);
  useSyncExternalStore(keyNames?.subscribe ?? noSubscription, () => keyNames && vault.identities.map(({pubkey}) => keyNames.name(vault, pubkey) ?? '').join('\n'));
  const nameOf = (pubkey: string) => keyNames?.name(vault, pubkey)
    || (pubkey === vault.selectedPubkey && person?.displayName) || savedNames[pubkey];
  const select = (pubkey: string) => {
    try { transition.prepareSelect(pubkey); setSelectionError(''); }
    catch { setSelectionError('The account could not be selected. Finish any pending signing request and try again.'); }
  };
  const selected = vault.identities.find(identity => identity.pubkey === vault.selectedPubkey);
  const describe = (pubkey: string) => [nameOf(pubkey), formatNpub(pubkey)].filter(Boolean).join(', ');
  return <>
    <Text accessibilityRole="header" style={styles.title}>Saved identities</Text>
    {selectionError !== '' && <Text accessibilityLiveRegion="polite" style={styles.detail}>{selectionError}</Text>}
    {selected && <View accessible accessibilityRole="button" accessibilityState={{selected: true, disabled: true}}
      accessibilityLabel={`Active identity, ${describe(selected.pubkey)}`} testID={`identity-select-${selected.pubkey}`}
      style={[styles.identity, styles.selected]}>
      <Text style={styles.active}>Active identity</Text>
      <Person npub={formatNpub(selected.pubkey)} name={nameOf(selected.pubkey)} picture={person} selectable />
    </View>}
    {vault.identities.map(({pubkey, status}) => pubkey === vault.selectedPubkey ? null : <View key={pubkey} style={styles.identity}>
      <Pressable accessibilityRole="button" disabled={status !== 'active'} accessibilityState={{disabled: status !== 'active'}}
        accessibilityLabel={`${status === 'deleting' ? 'Deletion pending' : 'Use this identity'}, ${describe(pubkey)}`}
        testID={`identity-select-${pubkey}`} style={styles.select} onPress={() => select(pubkey)}>
        <Person npub={formatNpub(pubkey)} name={nameOf(pubkey)} short={compactPublisher(pubkey)} />
        <Text style={styles.detail}>{status === 'deleting' ? 'Deletion pending' : 'Use this identity'}</Text>
      </Pressable>
      {onDelete && (vault.pendingDeletion === null || vault.pendingDeletion === pubkey) &&
        <Action title={status === 'deleting' ? 'Finish deletion' : 'Delete identity'} testID={`identity-delete-${pubkey}`}
          onPress={() => onDelete(pubkey)} />}
    </View>)}
  </>;
}

/** The active row shortens its key by layout, so selecting it still copies the whole key. */
function Person({npub, name, short, picture, selectable = false}: {
  npub: string; name: string | undefined; short?: string; picture?: ShellIdentity | undefined; selectable?: boolean;
}) {
  const {styles} = useShellStyles(createStyles);
  const avatar = picture?.npub === npub ? {npub, avatar: picture.avatar, avatarKey: picture.avatarKey} : {npub};
  return <View style={styles.person}>
    <ShellAvatar key={picture?.avatarKey ?? npub} identity={avatar} size={44} />
    <View style={styles.label}>
      {name && <Text numberOfLines={1} style={styles.name}>{name}</Text>}
      <Text selectable={selectable} numberOfLines={1} ellipsizeMode="middle" style={[styles.npub, !name && styles.unnamed]}>{short ?? npub}</Text>
    </View>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  title: {fontFamily: fonts.display, fontSize: 28, color: colors.text},
  detail: {fontFamily: fonts.body, color: colors.muted, fontSize: 16, lineHeight: 24},
  identity: {padding: 16, gap: 10, borderWidth: 1, borderColor: colors.subtle, borderRadius: 16, backgroundColor: colors.surface},
  selected: {borderColor: colors.accent},
  active: {fontFamily: fonts.strong, color: colors.accent, fontSize: 15},
  select: {minHeight: 56, gap: 10},
  person: {flexDirection: 'row', alignItems: 'center', gap: 12},
  label: {flex: 1, gap: 2},
  name: {fontFamily: fonts.strong, fontSize: 18, color: colors.text},
  npub: {fontFamily: fonts.mono, fontSize: 13, lineHeight: 19, color: colors.muted},
  unnamed: {color: colors.text},
});
