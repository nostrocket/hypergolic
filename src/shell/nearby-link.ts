import {Linking, PermissionsAndroid, Platform} from 'react-native';
import type {NearbyAttempt} from './nearby-attempt';
import {encounterLifetime} from '../neighbor/encounter-invite';
import {beginNeighborPair} from '../neighbor/broker';
import {neighborLink} from '../neighbor/native';
import type {IdentityTransition} from '../security/identity-transition';
import {classifyLinkDetail, failure, NearbyError, type Fix, type LinkMode} from './nearby-model';

async function allowBluetooth() {
  if (Platform.OS !== 'android') return true;
  const {BLUETOOTH_ADVERTISE, BLUETOOTH_CONNECT, BLUETOOTH_SCAN} = PermissionsAndroid.PERMISSIONS;
  const results = await PermissionsAndroid.requestMultiple([BLUETOOTH_ADVERTISE, BLUETOOTH_CONNECT, BLUETOOTH_SCAN]);
  return Object.values(results).every(result => result === PermissionsAndroid.RESULTS.GRANTED);
}

let discovery: {session: string; expiresAt: number} | undefined;

/** Opens (or reuses) the local Bluetooth link. Rejects with a NearbyError that carries its own fix. */
export async function openConnection(transition: IdentityTransition, mode: LinkMode = 'bluetooth', signal?: AbortSignal, attempt?: NearbyAttempt) {
  if (signal?.aborted) return;
  const proximity = neighborLink.proximity();
  if (proximity === 'older-android') throw new NearbyError(failure('Nearby needs Android 12 or later.', 'retry'));
  if (proximity === 'no-radio') throw new NearbyError(failure('This phone has no Bluetooth Low Energy radio.', 'retry'));
  if (proximity !== 'available') throw new NearbyError(failure('Nearby is not available on this phone.', 'retry'));
  const account = transition.sessionAuthority();
  account.assertActive();
  const existing = await neighborLink.status();
  if (signal?.aborted) return;
  account.assertActive();
  if (existing.phase !== 'idle') {
    if (attempt) return existing; // Show the existing connection without claiming it.
    if (existing.transport === mode || (mode === 'bluetooth' && existing.transport === 'fips' && existing.phase === 'connected')) return existing;
    throw new NearbyError(failure('Another connection is open. Stop it, then try again.', 'retry'));
  }
  const allowed = await allowBluetooth();
  if (signal?.aborted) return;
  if (!allowed) throw new NearbyError(failure('Nearby devices access is off.', 'settings'));
  // The permission prompt can outlive the initiating document or another search.
  if (attempt) {
    const latest = await neighborLink.status();
    if (signal?.aborted || !attempt.isCurrent()) return;
    if (latest.phase !== 'idle') return latest;
  }
  account.assertActive();
  beginNeighborPair(transition);
  const expiresAt = Date.now() + encounterLifetime;
  try { await neighborLink[mode](account.user); }
  catch { throw new NearbyError(classifyLinkDetail((await neighborLink.status().catch(() => null))?.detail ?? '') ?? failure('Couldn’t start Bluetooth.', 'bluetooth')); }
  const started = await neighborLink.status();
  if (started.phase !== 'idle' && started.session && started.transport === mode) attempt?.claim(started.session);
  if (signal?.aborted) return;
  account.assertActive();
  if (started.phase === 'idle' || !started.session) {
    throw new NearbyError(classifyLinkDetail(started.detail) ?? failure('Bluetooth pairing stopped. Try again.', 'retry'));
  }
  if (mode === 'bluetooth') discovery = {session: started.session, expiresAt};
  return started;
}

export async function openInviteConnection(transition: IdentityTransition, role: 'sender' | 'receiver', signal: AbortSignal) {
  const state = await openConnection(transition, 'bluetooth', signal);
  if (!state || signal.aborted) return;
  if (role === 'receiver' || state.phase === 'connected') return {session: state.session};
  if (discovery?.session !== state.session) {
    throw new NearbyError(failure('A Bluetooth search is already open. Stop it in Nearby, then make a code.', 'retry'));
  }
  if (discovery.expiresAt <= Date.now()) throw new NearbyError(failure('Bluetooth pairing expired. Make a new code.', 'newcode'));
  return {session: state.session, expiresAt: discovery.expiresAt};
}

/** Runs the system-level fixes. Retry and QR fixes belong to the flow that raised them. */
export function runSystemFix(fix: Fix) {
  if (fix === 'bluetooth' && Platform.OS === 'android') {
    void Linking.sendIntent('android.settings.BLUETOOTH_SETTINGS').catch(() => Linking.openSettings());
  } else if (fix === 'bluetooth' || fix === 'settings') void Linking.openSettings();
}
