import {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {NeighborOwner} from '../neighbor/catalog-types';
import {cancelEncounterInvite, createEncounterInvite, encounterStatus, parseEncounterInvite,
  requestEncounterInvite, subscribeEncounter, type EncounterInvite} from '../neighbor/encounter';
import {neighborLink} from '../neighbor/native';
import {asFailure} from './nearby-link';
import {failure, type Failure} from './nearby-model';
import {nearbyInviteCarriers as carriers} from './nearby-invite-carriers';

export type Screen =
  | {kind: 'idle' | 'choose' | 'intro' | 'opening'}
  | {kind: 'sender'; channelKey: string; invite?: EncounterInvite; image?: string; tab: 'qr' | 'tap'; presenting: boolean}
  | {kind: 'review'; invite: EncounterInvite; joining: boolean};

function wasCancelled(reason: unknown) {
  if (!(reason instanceof Error)) return false;
  return /cancel|dismiss/i.test(reason.message) || ('code' in reason && /cancel/i.test(String(reason.code)));
}
function cameraDenied(reason: unknown) {
  if (!(reason instanceof Error)) return false;
  return /permission|denied/i.test(reason.message) || ('code' in reason && /permission|denied/i.test(String(reason.code)));
}
function unreadable(reason: unknown) {
  const expired = reason instanceof Error && /expired/i.test(reason.message);
  return expired ? failure('This invite has expired. Ask them for a new code.', 'scan')
    : failure('That isn’t a current Nearby code. Ask them for a new one.', 'scan');
}

/**
 * One invitation, from either side. Every failure stays in this flow with its cause and fix, and is cleared
 * when the person retries or the flow closes.
 */
export function useEncounterInvite(owner: NeighborOwner, connect: () => Promise<void>) {
  const [screen, setScreen] = useState<Screen>({kind: 'idle'});
  const [problem, setProblem] = useState<Failure | null>(null);
  const sequence = useRef(0);
  const retry = useRef<(() => void) | null>(null);
  const status = useSyncExternalStore(subscribeEncounter, () => encounterStatus(owner.user));
  useEffect(() => () => {
    sequence.current++;
    cancelEncounterInvite(owner);
    void carriers.cancel().catch(() => {});
  }, [owner]);

  function close() {
    sequence.current++;
    cancelEncounterInvite(owner);
    void carriers.cancel().catch(() => {});
    retry.current = null;
    setProblem(null);
    setScreen({kind: 'idle'});
  }
  async function run(work: (active: () => boolean) => Promise<void>, onError: (reason: unknown) => void) {
    const token = ++sequence.current;
    const active = () => token === sequence.current;
    setProblem(null);
    try {
      owner.assertActive();
      await work(active);
    } catch (reason) {
      if (active()) onError(reason);
    }
  }

  function issue(channelKey: string) {
    retry.current = () => { void issue(channelKey); };
    setScreen({kind: 'sender', channelKey, tab: 'qr', presenting: false});
    return run(async active => {
      const invite = await createEncounterInvite(owner, channelKey);
      if (!active()) return;
      const image = await carriers.image(invite.uri);
      if (!active()) return;
      await connect();
      if (active()) setScreen({kind: 'sender', channelKey, invite, image, tab: 'qr', presenting: false});
    }, reason => setProblem(asFailure(reason, failure('Couldn’t create the invite.', 'retry'))));
  }
  function present() {
    if (screen.kind !== 'sender' || !screen.invite || screen.presenting) return;
    const shown = {...screen, tab: 'tap' as const};
    const uri = screen.invite.uri;
    retry.current = () => { void present(); };
    setScreen({...shown, presenting: true});
    return run(async active => {
      try { await carriers.present(uri); }
      finally { if (active()) setScreen({...shown, presenting: false}); }
    }, () => setProblem(failure('Couldn’t share by tapping.', 'qr')));
  }
  function showQr() {
    if (screen.kind !== 'sender') return;
    sequence.current++;
    void carriers.cancel().catch(() => {});
    setProblem(null);
    setScreen({...screen, tab: 'qr', presenting: false});
  }
  function read(method: 'scan' | 'tap') {
    retry.current = () => { void read(method); };
    return run(async active => {
      setScreen({kind: 'opening'});
      const uri = method === 'scan' ? await carriers.scan() : await carriers.tap();
      if (!active()) return;
      owner.assertActive();
      try { setScreen({kind: 'review', invite: parseEncounterInvite(uri), joining: false}); }
      catch (reason) { setScreen({kind: 'intro'}); setProblem(unreadable(reason)); }
    }, reason => {
      setScreen({kind: 'intro'});
      if (wasCancelled(reason)) return;
      setProblem(cameraDenied(reason) ? failure('Camera access is off.', 'settings')
        : failure(method === 'scan' ? 'Couldn’t open the camera.' : 'Couldn’t read the tap.', 'retry'));
    });
  }
  function join(invite: EncounterInvite) {
    retry.current = () => { void join(invite); };
    setScreen({kind: 'review', invite, joining: true});
    return run(async active => {
      await requestEncounterInvite(owner, invite.uri);
      if (!active()) return;
      owner.assertActive();
      await connect();
    }, reason => {
      setScreen({kind: 'review', invite, joining: false});
      setProblem(reason instanceof Error && /from this phone/i.test(reason.message)
        ? failure('That is this phone’s own code. Scan the other phone.', 'scan')
        : asFailure(reason, failure('Couldn’t reach the inviting phone.', 'retry')));
    });
  }
  /** The two phones showed different codes: drop the connection, then offer the way forward. */
  function codesDiffer(session: string, next: 'newcode' | 'scan') {
    void neighborLink.closeSession(session).catch(() => {});
    cancelEncounterInvite(owner);
    setScreen(next === 'scan' ? {kind: 'intro'} : screen);
    setProblem(failure('The codes didn’t match, so the connection was closed.', next));
  }
  return {
    screen, problem, status,
    start: (channelKey?: string) => { setProblem(null); if (channelKey) void issue(channelKey); else setScreen({kind: 'choose'}); },
    issue, present, showQr, close, codesDiffer, join,
    intro: () => { setProblem(null); setScreen({kind: 'intro'}); },
    read, again: () => { const run = retry.current; setProblem(null); run?.(); },
    fail: (value: Failure) => setProblem(value),
  };
}
export type InviteFlow = ReturnType<typeof useEncounterInvite>;
