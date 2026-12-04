import {Linking, PermissionsAndroid, Platform} from 'react-native';
import {beginNeighborPair} from '../neighbor/broker';
import {neighborLink} from '../neighbor/native';
import type {IdentityTransition} from '../security/identity-transition';
import {classifyLinkDetail, failure, type Failure, type Fix, type LinkMode} from './nearby-model';

/** A connection failure that already names its cause and the way to fix it. */
export class NearbyError extends Error {
  readonly failure: Failure;
  constructor(value: Failure) { super(value.message); this.failure = value; }
}

async function allowBluetooth() {
  if (Platform.OS !== 'android') return true;
  const {BLUETOOTH_ADVERTISE, BLUETOOTH_CONNECT, BLUETOOTH_SCAN} = PermissionsAndroid.PERMISSIONS;
  const results = await PermissionsAndroid.requestMultiple([BLUETOOTH_ADVERTISE, BLUETOOTH_CONNECT, BLUETOOTH_SCAN]);
  return Object.values(results).every(result => result === PermissionsAndroid.RESULTS.GRANTED);
}

/** Opens (or reuses) the local Bluetooth link. Rejects with a NearbyError that carries its own fix. */
export async function openConnection(transition: IdentityTransition, mode: LinkMode = 'bluetooth') {
  const proximity = neighborLink.proximity();
  if (proximity === 'older-android') throw new NearbyError(failure('Nearby needs Android 12 or later.', 'retry'));
  if (proximity === 'no-radio') throw new NearbyError(failure('This phone has no Bluetooth Low Energy radio.', 'retry'));
  if (proximity !== 'available') throw new NearbyError(failure('Nearby is not available on this phone.', 'retry'));
  const account = transition.sessionAuthority();
  account.assertActive();
  const existing = await neighborLink.status();
  account.assertActive();
  if (existing.phase !== 'idle') {
    if (existing.transport === mode || (mode === 'bluetooth' && existing.transport === 'fips' && existing.phase === 'connected')) return;
    throw new NearbyError(failure('Another connection is open. Stop it, then try again.', 'retry'));
  }
  if (!await allowBluetooth()) throw new NearbyError(failure('Nearby devices access is off.', 'settings'));
  account.assertActive();
  beginNeighborPair(transition);
  try { await neighborLink[mode](account.user); }
  catch { throw new NearbyError(classifyLinkDetail((await neighborLink.status().catch(() => null))?.detail ?? '') ?? failure('Couldn’t start Bluetooth.', 'bluetooth')); }
}

export function asFailure(reason: unknown, fallback: Failure): Failure {
  return reason instanceof NearbyError ? reason.failure : fallback;
}

/** Runs the system-level fixes. Retry and QR fixes belong to the flow that raised them. */
export function runSystemFix(fix: Fix) {
  if (fix === 'bluetooth' && Platform.OS === 'android') {
    void Linking.sendIntent('android.settings.BLUETOOTH_SETTINGS').catch(() => Linking.openSettings());
  } else if (fix === 'bluetooth' || fix === 'settings') void Linking.openSettings();
}
