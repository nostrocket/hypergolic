import {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {NeighborOwner} from '../neighbor/catalog-types';
import {cancelEncounterInvite, createEncounterInvite, encounterStatus, parseEncounterInvite,
  requestEncounterInvite, subscribeEncounter, type EncounterInvite} from '../neighbor/encounter';
import {nearbyInviteCarriers as carriers} from './nearby-invite-carriers';

type Screen =
  | {kind: 'home' | 'rooms' | 'working' | 'waiting'}
  | {kind: 'show'; invite: EncounterInvite; image: string; presenting: boolean}
  | {kind: 'review'; invite: EncounterInvite};

type Failure = 'scan' | 'tap' | 'issue' | 'connect' | 'present';
const messages: Record<Failure, string> = {
  scan: 'Could not scan the code. Allow camera access or use manual Bluetooth pairing.',
  tap: 'Could not read the NFC invitation. Try tapping again or scan the QR code.',
  issue: 'Could not create the invitation. Check Bluetooth and try again.',
  connect: 'Could not reach the inviting phone. Check Bluetooth on both phones and try again.',
  present: 'Could not present the NFC invitation. The QR code is still available.',
};
function wasCancelled(reason: unknown) {
  if (!(reason instanceof Error)) return false;
  return /cancel|dismiss/i.test(reason.message) || ('code' in reason && /cancel/i.test(String(reason.code)));
}

export function useEncounterInvite(owner: NeighborOwner, connect: () => Promise<void>) {
  const [screen, setScreen] = useState<Screen>({kind: 'home'});
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const status = useSyncExternalStore(subscribeEncounter, () => encounterStatus(owner.user));
  useEffect(() => () => {
    sequence.current++;
    cancelEncounterInvite(owner);
    void carriers.cancel().catch(() => {});
  }, [owner]);

  function reset() {
    sequence.current++;
    cancelEncounterInvite(owner);
    void carriers.cancel().catch(() => {});
    setError('');
    setScreen({kind: 'home'});
  }
  function chooseRoom() {
    setError('');
    setScreen({kind: 'rooms'});
  }
  async function run(failure: Failure, work: (active: () => boolean) => Promise<void>) {
    const token = ++sequence.current;
    const active = () => token === sequence.current;
    setError('');
    try {
      owner.assertActive();
      await work(active);
    } catch (reason) {
      if (!active()) return;
      if (failure !== 'present') reset();
      if (!wasCancelled(reason)) setError(messages[failure]);
    }
  }
  function show(channel: string) {
    return run('issue', async active => {
      setScreen({kind: 'working'});
      const invite = await createEncounterInvite(owner, channel);
      if (!active()) return;
      const image = await carriers.image(invite.uri);
      if (!active()) return;
      await connect();
      if (active()) setScreen({kind: 'show', invite, image, presenting: false});
    });
  }
  function read(method: 'scan' | 'tap') {
    return run(method, async active => {
      setScreen({kind: 'working'});
      const uri = method === 'scan' ? await carriers.scan() : await carriers.tap();
      if (!active()) return;
      owner.assertActive();
      try {
        setScreen({kind: 'review', invite: parseEncounterInvite(uri)});
      } catch {
        setScreen({kind: 'home'});
        setError('This is not a valid, current Nearby invitation. Ask for a new code.');
      }
    });
  }
  function proceed(invite: EncounterInvite) {
    return run('connect', async active => {
      setScreen({kind: 'working'});
      await requestEncounterInvite(owner, invite.uri);
      if (!active()) return;
      owner.assertActive();
      await connect();
      if (active()) setScreen({kind: 'waiting'});
    });
  }
  function present() {
    if (screen.kind !== 'show' || screen.presenting) return;
    const shown = screen;
    return run('present', async active => {
      setScreen({...shown, presenting: true});
      try {
        await carriers.present(shown.invite.uri);
      } finally {
        if (active()) setScreen(shown);
      }
    });
  }
  return {screen, error, status, reset, chooseRoom, show, read, proceed, present};
}
