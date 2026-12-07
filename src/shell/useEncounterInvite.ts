import {useCallback, useEffect, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction} from 'react';
import type {NeighborOwner} from '../neighbor/catalog-types';
import {cancelEncounterInvite, createEncounterInvite, encounterStatus, parseEncounterInvite,
  requestEncounterInvite, subscribeEncounter, type EncounterInvite} from '../neighbor/encounter';
import {asFailure, failure, type Failure} from './nearby-model';
import {nearbyInviteCarriers as carriers} from './nearby-invite-carriers';

export type Screen =
  | {kind: 'idle' | 'choose' | 'intro' | 'opening'}
  | {kind: 'sender'; channelKey: string; invite?: EncounterInvite; image?: string; tab: 'qr' | 'tap'; presenting: boolean; session?: string}
  | {kind: 'review'; invite: EncounterInvite; joining: boolean; session?: string};
export function receiverSheetVisible(screen: Screen): boolean {
  return screen.kind === 'intro' || screen.kind === 'opening' || screen.kind === 'review';
}
type Connect = (role: 'sender' | 'receiver', signal: AbortSignal) => Promise<{session: string; expiresAt?: number} | undefined>;
type SetScreen = Dispatch<SetStateAction<Screen>>;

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

/** One step at a time: starting a step, or closing the flow, makes every earlier reply stale. */
function useSteps() {
  const [problem, setProblem] = useState<Failure | null>(null);
  const pending = useRef<AbortController | null>(null);
  const retry = useRef<(() => void) | null>(null);
  const invalidate = useCallback(() => { pending.current?.abort(); retry.current = null; }, []);
  function begin(repeat: () => void) {
    pending.current?.abort();
    const attempt = new AbortController();
    pending.current = attempt;
    retry.current = repeat;
    setProblem(null);
    return attempt.signal;
  }
  function again() {
    const repeat = retry.current;
    setProblem(null);
    repeat?.();
  }
  return {problem, setProblem, invalidate, begin, again};
}
type Steps = ReturnType<typeof useSteps>;

function useSender(owner: NeighborOwner, connect: Connect, steps: Steps, screen: Screen, setScreen: SetScreen) {
  async function issue(channelKey: string) {
    setScreen({kind: 'sender', channelKey, tab: 'qr', presenting: false});
    const attempt = steps.begin(() => { void issue(channelKey); });
    try {
      owner.assertActive();
      cancelEncounterInvite(owner);
      const connection = await connect('sender', attempt);
      if (!connection || attempt.aborted) return;
      owner.assertActive();
      const invite = await createEncounterInvite(owner, channelKey, connection.expiresAt);
      if (attempt.aborted) return;
      const image = await carriers.image(invite.uri);
      if (attempt.aborted) return;
      setScreen({kind: 'sender', channelKey, invite, image, tab: 'qr', presenting: false, session: connection.session});
    } catch (reason) {
      if (!attempt.aborted) steps.setProblem(asFailure(reason, failure('Couldn’t create the invite.', 'retry')));
    }
  }
  async function present() {
    if (screen.kind !== 'sender' || !screen.invite || screen.presenting) return;
    const shown = {...screen, tab: 'tap' as const};
    const uri = screen.invite.uri;
    setScreen({...shown, presenting: true});
    const attempt = steps.begin(() => { void present(); });
    try {
      owner.assertActive();
      await carriers.present(uri);
    } catch (reason) {
      if (!attempt.aborted && !wasCancelled(reason)) steps.setProblem(failure('Couldn’t share by tapping.', 'qr'));
    } finally {
      if (!attempt.aborted) setScreen({...shown, presenting: false});
    }
  }
  function showQr() {
    if (screen.kind !== 'sender') return;
    steps.invalidate();
    void carriers.cancel().catch(() => {});
    steps.setProblem(null);
    setScreen({...screen, tab: 'qr', presenting: false});
  }
  return {issue, present, showQr};
}

function useReceiver(owner: NeighborOwner, connect: Connect, steps: Steps, setScreen: SetScreen) {
  /** A bad code and a failed reader are different problems; a cancelled reader is none. */
  function explainRead(reason: unknown, method: 'scan' | 'tap') {
    setScreen({kind: 'intro'});
    if (wasCancelled(reason)) return;
    if (cameraDenied(reason)) steps.setProblem(failure('Camera access is off.', 'settings'));
    else if (reason instanceof Error && /invit/i.test(reason.message)) steps.setProblem(unreadable(reason));
    else steps.setProblem(failure(method === 'scan' ? 'Couldn’t open the camera.' : 'Couldn’t read the tap.', 'retry'));
  }
  async function read(method: 'scan' | 'tap') {
    const attempt = steps.begin(() => { void read(method); });
    try {
      owner.assertActive();
      setScreen({kind: 'opening'});
      const uri = method === 'scan' ? await carriers.scan() : await carriers.tap();
      if (attempt.aborted) return;
      owner.assertActive();
      setScreen({kind: 'review', invite: parseEncounterInvite(uri), joining: false});
    } catch (reason) {
      if (!attempt.aborted) explainRead(reason, method);
    }
  }
  async function join(invite: EncounterInvite) {
    setScreen({kind: 'review', invite, joining: true});
    const attempt = steps.begin(() => { void join(invite); });
    try {
      owner.assertActive();
      await requestEncounterInvite(owner, invite.uri);
      if (attempt.aborted) return;
      owner.assertActive();
      const connection = await connect('receiver', attempt);
      if (connection && !attempt.aborted) setScreen({kind: 'review', invite, joining: true, session: connection.session});
    } catch (reason) {
      if (attempt.aborted) return;
      setScreen({kind: 'review', invite, joining: false});
      steps.setProblem(reason instanceof Error && /from this phone/i.test(reason.message)
        ? failure('That is this phone’s own code. Scan the other phone.', 'scan')
        : asFailure(reason, failure('Couldn’t reach the inviting phone.', 'retry')));
    }
  }
  return {read, join};
}

/**
 * One invitation, from either side. Every failure stays in this flow with its cause and fix, and is cleared
 * when the person retries or the flow closes.
 */
export function useEncounterInvite(owner: NeighborOwner, connect: Connect) {
  const [screen, setScreen] = useState<Screen>({kind: 'idle'});
  const steps = useSteps();
  const sender = useSender(owner, connect, steps, screen, setScreen);
  const receiver = useReceiver(owner, connect, steps, setScreen);
  const status = useSyncExternalStore(subscribeEncounter, () => encounterStatus(owner.user));
  const {invalidate} = steps;
  useEffect(() => () => {
    invalidate();
    cancelEncounterInvite(owner);
    void carriers.cancel().catch(() => {});
  }, [owner, invalidate]);

  function close() {
    invalidate();
    cancelEncounterInvite(owner);
    void carriers.cancel().catch(() => {});
    steps.setProblem(null);
    setScreen({kind: 'idle'});
  }
  /** The two phones showed different codes. The caller has dropped the connection; offer the way forward. */
  function codesDiffer(next: 'newcode' | 'scan') {
    cancelEncounterInvite(owner);
    setScreen(old => next === 'scan' ? {kind: 'intro'} : old);
    steps.setProblem(failure('The codes didn’t match, so the connection was closed.', next));
  }
  return {
    screen, status, problem: steps.problem, ...sender, ...receiver, close, codesDiffer,
    start: (channelKey?: string) => { steps.setProblem(null); if (channelKey) void sender.issue(channelKey); else setScreen({kind: 'choose'}); },
    intro: () => { steps.setProblem(null); setScreen({kind: 'intro'}); },
    again: steps.again,
    fail: (value: Failure) => steps.setProblem(value),
  };
}
export type InviteFlow = ReturnType<typeof useEncounterInvite>;
